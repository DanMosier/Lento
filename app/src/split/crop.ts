/**
 * Cutting a page partway down, for a piece that starts or ends in the middle of a page. The page isn't redrawn or
 * turned into a picture: its visible area (MediaBox and CropBox) is made smaller, so the music stays sharp and the
 * converter reads exactly what you see. The PC's splitter does the same (pdf_splitter.py, _crop_pdf_page_vertical).
 *
 * Works on the PDFs pdf.js writes when it copies pages (pdf.ts `extract`): each page is a plain object there, so it's
 * changed by adding a new version of it at the end of the file (an "incremental update", as PDF editors save).
 */

export interface PageCrop {
  num: number; // the page's object number in the PDF
  view: number[]; // its visible area [x0, y0, x1, y1] as pdf.js reports it (page.view)
  rotate: number; // 0, 90, 180 or 270
  top: number; // keep from this far down the page as you see it (0 = the top)...
  bottom: number; // ...to this far down (1 = the bottom)
}

const latin1 = (bytes: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
};

const toBytes = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

const num = (n: number) => String(Math.round(n * 1000) / 1000);

/** The page's new box, in the PDF's own units, for the part of the page you see between `top` and `bottom`. */
export function croppedBox(c: PageCrop): number[] {
  const [x0, y0, x1, y1] = c.view;
  const top = Math.max(0, Math.min(1, c.top));
  const bottom = Math.max(top + 0.01, Math.min(1, c.bottom));
  const w = x1 - x0;
  const h = y1 - y0;
  switch (((c.rotate % 360) + 360) % 360) {
    case 90: // turned clockwise: the page's left edge is at the top
      return [x0 + top * w, y0, x0 + bottom * w, y1];
    case 180:
      return [x0, y0 + top * h, x1, y0 + bottom * h];
    case 270:
      return [x1 - bottom * w, y0, x1 - top * w, y1];
    default:
      return [x0, y1 - bottom * h, x1, y1 - top * h];
  }
}

/** Skips a PDF value at `i` (a string, array, dictionary, name...) and returns where it ends. */
function skipValue(s: string, i: number): number {
  while (/\s/.test(s[i])) i++;
  const ch = s[i];
  if (ch === "(") {
    let depth = 0;
    for (; i < s.length; i++) {
      if (s[i] === "\\") i++;
      else if (s[i] === "(") depth++;
      else if (s[i] === ")" && --depth === 0) return i + 1;
    }
    return i;
  }
  if (ch === "<" && s[i + 1] !== "<") return s.indexOf(">", i) + 1;
  if (ch === "[" || (ch === "<" && s[i + 1] === "<")) {
    const close = ch === "[" ? "]" : ">>";
    i += ch === "[" ? 1 : 2;
    for (;;) {
      while (/\s/.test(s[i])) i++;
      if (s.startsWith(close, i)) return i + close.length;
      if (i >= s.length) return i;
      i = skipValue(s, i);
    }
  }
  const from = i++;
  while (i < s.length && !/[\s/[\]()<>]/.test(s[i])) i++;
  if (/^\d+$/.test(s.slice(from, i))) {
    const ref = /^\s+\d+\s+R(?![^\s/[\]()<>])/.exec(s.slice(i, i + 24)); // "12 0 R" is one value
    if (ref) i += ref[0].length;
  }
  return i;
}

/** The raw text of `/Key value` in a dictionary, or null. */
function entry(dict: string, key: string): string | null {
  const re = new RegExp(`/${key}(?=[\\s/[(<])`, "g");
  const m = re.exec(dict);
  if (!m) return null;
  const start = m.index + m[0].length;
  return dict.slice(start, skipValue(dict, start)).trim();
}

/** Returns a copy of the PDF with these pages cut to the parts kept. */
export function cropPages(bytes: Uint8Array, crops: PageCrop[]): Uint8Array {
  if (!crops.length) return bytes;
  const src = latin1(bytes);
  const prev = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(src)?.[1]);
  if (!Number.isFinite(prev)) throw new Error("couldn't find the end of the PDF to cut a page");
  // the last cross-reference section tells the total object count and the document's root
  const trailer = src.startsWith("xref", prev) ? src.slice(src.indexOf("trailer", prev) + 7) : src.slice(src.indexOf("<<", prev));
  const tdict = trailer.slice(0, skipValue(trailer, trailer.indexOf("<<")));
  const size = Number(entry(tdict, "Size"));
  const root = entry(tdict, "Root");
  if (!size || !root) throw new Error("couldn't read the PDF's layout to cut a page");

  let out = src.endsWith("\n") ? src : `${src}\n`;
  const offsets = new Map<number, number>();
  for (const c of crops) {
    let objAt = -1; // the last version of the object
    for (const m of out.matchAll(new RegExp(`(?:^|[\\r\\n])${c.num} 0 obj\\b`, "g"))) objAt = m.index;
    if (objAt < 0) throw new Error(`couldn't find page object ${c.num} to cut it`);
    const dictAt = out.indexOf("<<", objAt);
    let dict = out.slice(dictAt, skipValue(out, dictAt));
    for (const key of ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"]) {
      const v = entry(dict, key);
      if (v != null) dict = dict.replace(new RegExp(`/${key}\\s*${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "");
    }
    const box = croppedBox(c).map(num).join(" ");
    dict = `<< /MediaBox [${box}] /CropBox [${box}]${dict.slice(2)}`;
    offsets.set(c.num, out.length);
    out += `${c.num} 0 obj\n${dict}\nendobj\n`;
  }

  // a new cross-reference stream for the changed pages, pointing back to the old one
  const xrefNum = size;
  offsets.set(xrefNum, out.length);
  const nums = [...offsets.keys()].sort((a, b) => a - b);
  let data = "";
  for (const n of nums) {
    const o = offsets.get(n)!;
    data += String.fromCharCode(1, (o >>> 24) & 255, (o >>> 16) & 255, (o >>> 8) & 255, o & 255, 0, 0);
  }
  const keep = ["Info", "ID", "Encrypt"].map((k) => [k, entry(tdict, k)]).filter(([, v]) => v != null);
  out +=
    `${xrefNum} 0 obj\n<< /Type /XRef /Size ${xrefNum + 1} /Root ${root}${keep.map(([k, v]) => ` /${k} ${v}`).join("")}` +
    ` /Prev ${prev} /Index [${nums.map((n) => `${n} 1`).join(" ")}] /W [1 4 2] /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n` +
    `startxref\n${offsets.get(xrefNum)}\n%%EOF\n`;
  return toBytes(out);
}
