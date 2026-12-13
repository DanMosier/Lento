import { deflateSync } from "node:zlib";

/**
 * A small PDF whose page contents are compressed with the filter given as a list (`/Filter [/FlateDecode]`), as
 * many scanned books are. pdf.js 5's page copier failed on exactly this and answered null, which the splitter then
 * tripped over ("Cannot read properties of null (reading 'slice')").
 */
export function filterListPdf(pages: number): Uint8Array {
  const objs: (string | Buffer)[] = [];
  const kids = Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(" ");
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`);
  for (let i = 0; i < pages; i++) {
    const text = deflateSync(Buffer.from(`BT /F1 24 Tf 72 700 Td (Page ${i + 1}) Tj ET\n` + "0 0 m 1 1 l S\n".repeat(40)));
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R >>`);
    objs.push(Buffer.concat([Buffer.from(`<< /Length ${text.length} /Filter [/FlateDecode] >>\nstream\n`), text, Buffer.from("\nendstream")]));
  }
  const chunks: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  const offsets: number[] = [];
  let at = chunks[0].length;
  objs.forEach((o, i) => {
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(o as never), Buffer.from("\nendobj\n")]);
    offsets.push(at);
    at += b.length;
    chunks.push(b);
  });
  const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)].join("");
  chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(chunks));
}
