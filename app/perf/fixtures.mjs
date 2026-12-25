/** Makes the big test score and a matching 3-minute recording, so the perf run needs no checked-in media. */

const STEPS = [36, 38, 40, 41, 43, 45, 47, 48, 50, 52, 53, 55, 57, 59, 60, 62]; // C2..D4, cello range
const NAMES = ["C", "C", "D", "D", "E", "F", "F", "G", "G", "A", "A", "B"];
const ALTER = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];

function pitchXml(midi) {
  const pc = midi % 12;
  const oct = Math.floor(midi / 12) - 1;
  return `<pitch><step>${NAMES[pc]}</step>${ALTER[pc] ? `<alter>1</alter>` : ""}<octave>${oct}</octave></pitch>`;
}

export function midiAt(i) {
  const up = i % 30 < 15;
  return STEPS[up ? i % 15 : 15 - (i % 15)];
}

/** A cello part in 4/4 at `bpm`, quarter notes, with `measures` measures. */
export function scoreXml(measures, bpm = 120, title = "Perf test") {
  let notes = 0;
  let body = "";
  for (let m = 1; m <= measures; m++) {
    body += `<measure number="${m}">`;
    if (m === 1)
      body += `<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes><direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type><sound tempo="${bpm}"/></direction>`;
    for (let b = 0; b < 4; b++) body += `<note>${pitchXml(midiAt(notes++))}<duration>1</duration><type>quarter</type></note>`;
    body += `</measure>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0"><work><work-title>${title}</work-title></work><part-list><score-part id="P1"><part-name>Violoncello</part-name></score-part></part-list><part id="P1">${body}</part></score-partwise>`;
}

/** The score above with `n` parts (the extra ones a copy of the first: violin, viola, piano, ...). */
export function ensembleXml(measures, n = 4, bpm = 120, title = "Ensemble") {
  const one = scoreXml(measures, bpm, title);
  const part = one.slice(one.indexOf('<part id="P1">'), one.indexOf("</score-partwise>"));
  const names = ["Violoncello", "Violin", "Viola", "Piano", "Flute", "Oboe"];
  let list = "";
  let parts = "";
  for (let i = 1; i <= n; i++) {
    list += `<score-part id="P${i}"><part-name>${names[(i - 1) % names.length]}</part-name></score-part>`;
    parts += part.replace('<part id="P1">', `<part id="P${i}">`);
  }
  return one.slice(0, one.indexOf("<part-list>")) + `<part-list>${list}</part-list>${parts}</score-partwise>`;
}

/** A bowed-string-like take of the score above: 16-bit mono WAV. */
export function takeWav(measures, bpm = 120, rate = 22050) {
  const beat = 60 / bpm;
  const n = measures * 4;
  const total = Math.ceil((n * beat + 1) * rate);
  const pcm = new Int16Array(total);
  for (let i = 0; i < n; i++) {
    const f = 440 * 2 ** ((midiAt(i) - 69) / 12);
    const start = Math.round((0.5 + i * beat) * rate);
    const len = Math.round(beat * 0.92 * rate);
    for (let k = 0; k < len; k++) {
      const t = k / rate;
      const env = Math.min(1, k / (0.03 * rate)) * Math.min(1, (len - k) / (0.02 * rate));
      let v = 0;
      for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * f * h * t) / h;
      pcm[start + k] = Math.round(env * v * 6000);
    }
  }
  const buf = Buffer.alloc(44 + pcm.byteLength);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + pcm.byteLength, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(pcm.byteLength, 40);
  Buffer.from(pcm.buffer).copy(buf, 44);
  return buf;
}

/**
 * A PDF of `pages` pages that look a little like sheet music (a title on some, then staves of lines and note heads),
 * drawn as vectors, for the PDF splitter. Built by hand so the tests need no PDF library or checked-in score.
 * `titled` lists the pages that start a piece; each gets a bookmark, as an anthology's table of contents would.
 */
export function sheetPdf(pages, titled = [], mid = []) {
  // `titled`: pages a piece starts on (with a bookmark each). `mid`: [page, line] pairs where another piece starts
  // partway down a page, before that line of music (no bookmark: only the page shows it). A piece's first line is
  // indented, it has a title above, and the line before it ends with a final barline, as engravers do.
  const objs = []; // object number - 1 -> body
  const add = (body) => objs.push(body) && objs.length;
  const catalog = add(""); // filled in below
  const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  // where every line of music goes, page by page: [y, starts a piece]
  const layout = [];
  for (let p = 1; p <= pages; p++) {
    const lines = [];
    let y = titled.includes(p) ? 680 : 760;
    for (let line = 0; ; line++) {
      const starts = mid.some(([mp, ml]) => mp === p && ml === line);
      if (starts) y -= 70; // room for the title
      if (y < 60) break;
      lines.push([y, starts || (line === 0 && titled.includes(p))]);
      y -= 72;
    }
    layout.push(lines);
  }
  let piece = 0;
  for (let p = 1; p <= pages; p++) {
    let s = "";
    const lines = layout[p - 1];
    if (titled.includes(p)) s += `BT /F1 22 Tf 180 740 Td (Piece ${titled.indexOf(p) + 1}) Tj ET\n`;
    lines.forEach(([y0, starts], i) => {
      if (starts) piece++;
      if (starts && !(i === 0 && titled.includes(p))) s += `BT /F1 22 Tf 180 ${y0 + 34} Td (Mid piece ${piece}) Tj ET\n`;
      const x0 = starts ? 90 : 40;
      for (let l = 0; l < 5; l++) s += `${x0} ${y0 - l * 6} m 572 ${y0 - l * 6} l S\n`;
      for (let n = 0; n < 16 - (starts ? 2 : 0); n++) s += `${x0 + 20 + n * 32} ${y0 - 12 + ((n * 7 + p) % 9) * 3} 5 4 re f\n`;
      const next = lines[i + 1] ?? (p < pages ? layout[p][0] : null);
      if (next?.[1] || !next) s += `567 ${y0 - 24} m 567 ${y0} l S\n569 ${y0 - 24} 3 24 re f\n`; // final barline
    });
    s += `BT /F1 9 Tf 300 30 Td (${p}) Tj ET\n`;
    const content = add(`<< /Length ${s.length} >>\nstream\n${s}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  let outlines = "";
  if (titled.length) {
    const outlineObj = add("");
    const first = objs.length + 1;
    titled.forEach((page, i) => {
      const prev = i ? ` /Prev ${first + i - 1} 0 R` : "";
      const next = i < titled.length - 1 ? ` /Next ${first + i + 1} 0 R` : "";
      add(`<< /Title (Piece ${i + 1}) /Parent ${outlineObj} 0 R /Dest [${kids[page - 1]} 0 R /Fit]${prev}${next} >>`);
    });
    objs[outlineObj - 1] = `<< /Type /Outlines /First ${first} 0 R /Last ${first + titled.length - 1} 0 R /Count ${titled.length} >>`;
    outlines = ` /Outlines ${outlineObj} 0 R`;
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R${outlines} >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${pages} >>`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/**
 * Practice logs like the ones the app writes, `perDay` pieces on each of `days` days up to `last` (YYYY-MM-DD), getting
 * better over time: [{ name, text }]. Measure 7 always goes wrong.
 */
export function practiceLogs(days, perDay, last) {
  const PIECES = ["The Swan", "Cello Suite No. 1: Prelude", "Etude No. 2", "Allegro Appassionato", "Elegie", "Salut d'amour", "Long Tones in A Major"];
  const out = [];
  for (let d = days - 1; d >= 0; d--) {
    const day = new Date(Date.parse(`${last}T00:00:00Z`) - d * 86_400_000).toISOString().slice(0, 10);
    if (days > 7 && d % 6 === 5) continue; // a day off
    for (let k = 0; k < perDay; k++) {
      const n = (d + k) % PIECES.length;
      const secs = 300 + ((d * 7 + k * 13) % 11) * 90;
      const good = Math.min(40, Math.round(38 - (14 * d) / days) + (d % 3));
      const bad = [7, 7, 3 + (d % 4), 12, 20 + (d % 5)].map((bar, i) => `- Measure ${bar}, beat ${i + 1}, ${["C#4", "E3", "F#3", "A3", "D4"][i]}: ${["28 cents sharp", "31 cents flat and 120 ms late", "in tune, 140 ms early", "missed", "played Eb4"][i]}`);
      out.push({
        name: `Practice log ${day}.md`,
        text: [
          `# Practice log: ${PIECES[n]}`, "", `- Date: ${day} (times in America/Los_Angeles)`, `- Total practice time: ${Math.round(secs / 60)} min in 1 session`, `- Piece: piece_${n}`, `- Score: piece_${n}__score.musicxml`, "",
          `<!-- lento-session ${day}T1${k % 10}:00:00.000Z-${k}${d} seconds=${secs} -->`, `## 6:05 PM to 6:32 PM: ${Math.round(secs / 60)} min`, "",
          `- Time on this piece: ${Math.round(secs / 60)} min, of which ${Math.round(secs / 90)} min playing along, recording or listening`, "- Screen: Practice", "",
          "### 6:20 PM, Recording checked: Measures 1 to 32", "", `- Correct: ${Math.round(good * 2.5)}% (${good} of 40 notes in tune or slightly off, and on time)`, `- In tune: ${Math.round((good - 6) * 2.5)}%`,
          `- Pitch: 40 notes: ${good - 6} in tune (${Math.round((good - 6) * 2.5)}%), 6 slightly off, 2 out of tune, 1 wrong, 1 missed.`, "- Timing: 1 early and 1 late by more than 100 ms.",
          "- Judged by: In tune means within 10 cents; slightly off within 25. Judged against A=440.", "", "Notes that need attention:", "", ...bad, "",
        ].join("\n"),
      });
    }
  }
  return out;
}
