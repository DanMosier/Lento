/**
 * Quick fixes for a converted score, made in the Review window: the instrument of a part, the clef of a staff, the
 * key and the time signature, each from a given measure on. They change the MusicXML document in place.
 *
 * A misread clef also misreads every note on that staff, since the converter works out pitches from the clef it
 * saw. So changing a clef can move the notes with it: each note stays on its line or space and is renamed for the
 * new clef, with sharps and flats worked out again from the key signature and the accidentals printed beside it.
 */

export type Clef = "G2" | "F4" | "C3" | "C4" | "G2-8";

export const CLEFS: { id: Clef; name: string }[] = [
  { id: "F4", name: "Bass" },
  { id: "C4", name: "Tenor" },
  { id: "C3", name: "Alto" },
  { id: "G2", name: "Treble" },
  { id: "G2-8", name: "Treble, octave lower" },
];

/** MIDI program (1-based) and MusicXML instrument-sound for the instruments a part can be set to. */
export const INSTRUMENTS: { name: string; program: number; sound: string }[] = [
  { name: "Violin", program: 41, sound: "strings.violin" },
  { name: "Viola", program: 42, sound: "strings.viola" },
  { name: "Cello", program: 43, sound: "strings.cello" },
  { name: "Double Bass", program: 44, sound: "strings.contrabass" },
  { name: "Piano", program: 1, sound: "keyboard.piano" },
  { name: "Flute", program: 74, sound: "wind.flutes.flute" },
  { name: "Oboe", program: 69, sound: "wind.reed.oboe" },
  { name: "Clarinet", program: 72, sound: "wind.reed.clarinet" },
  { name: "Bassoon", program: 71, sound: "wind.reed.bassoon" },
  { name: "Horn", program: 61, sound: "brass.french-horn" },
  { name: "Trumpet", program: 57, sound: "brass.trumpet" },
  { name: "Trombone", program: 58, sound: "brass.trombone" },
  { name: "Tuba", program: 59, sound: "brass.tuba" },
  { name: "Guitar", program: 25, sound: "pluck.guitar" },
  { name: "Harp", program: 47, sound: "pluck.harp" },
  { name: "Voice", program: 54, sound: "voice" },
];

/** The clefs an instrument's part usually starts in. A part starting in another clef may have been misread. */
const USUAL_CLEFS: Record<string, string[]> = {
  violin: ["G2"], flute: ["G2"], oboe: ["G2"], clarinet: ["G2"], trumpet: ["G2"],
  viola: ["C3", "G2"],
  cello: ["F4", "C4"], "double bass": ["F4", "G2-8", "C4"],
  bassoon: ["F4", "C4"], trombone: ["F4", "C4"], tuba: ["F4"], horn: ["G2", "F4"], guitar: ["G2-8", "G2"],
};

/** Whether a part name says nothing about the instrument: homr's "Voice" for any one-staff part, or the
 * converter's "Part 2" when no instrument was printed beside the staff or named in the file name. */
export function unnamed(name: string): boolean {
  return name === "Voice" || /^Part \d+$/.test(name) || /^P\d+$/.test(name) || name === ""; // "P1": no name at all
}

/** The parts whose instrument the converter didn't know, for the Review window to ask about. */
export function unknownParts(doc: Document): Staff[] {
  return staves(doc).filter((s) => s.staff === 1 && unnamed(s.name));
}

const STEPS = ["C", "D", "E", "F", "G", "A", "B"];
const SHARPS = ["F", "C", "G", "D", "A", "E", "B"]; // the order sharps are added to a key; flats go the other way
const ACCIDENTALS: Record<string, number> = { sharp: 1, flat: -1, natural: 0, "double-sharp": 2, "sharp-sharp": 2, "flat-flat": -2 };

export interface Staff {
  part: string; // part id
  name: string; // part name
  staff: number; // 1 for the top (or only) staff of the part
  staves: number; // how many staves the part has
  clef: Clef | string; // the first clef, as sign + line ("G2"), with "-8" for an octave lower
}

const kids = (el: Element, name: string) => Array.from(el.children).filter((c) => c.localName === name);
const kid = (el: Element, name: string) => Array.from(el.children).find((c) => c.localName === name) ?? null;
const text = (el: Element | null, name: string) => (el ? kid(el, name)?.textContent?.trim() ?? "" : "");

function parts(doc: Document): Element[] {
  return kids(doc.documentElement, "part");
}

function scoreParts(doc: Document): Element[] {
  const list = kid(doc.documentElement, "part-list");
  return list ? kids(list, "score-part") : [];
}

function clefId(clef: Element): string {
  const octave = Number(text(clef, "clef-octave-change") || 0);
  return `${text(clef, "sign")}${text(clef, "line")}${octave === -1 ? "-8" : octave === 1 ? "+8" : ""}`;
}

function clefNumber(clef: Element): number {
  return Number(clef.getAttribute("number") || 1);
}

/** The staves of the score, top to bottom. */
export function staves(doc: Document): Staff[] {
  const names = new Map(scoreParts(doc).map((p) => [p.getAttribute("id") ?? "", text(p, "part-name")]));
  const out: Staff[] = [];
  for (const part of parts(doc)) {
    const id = part.getAttribute("id") ?? "";
    let count = 1;
    const first = new Map<number, string>();
    for (const m of kids(part, "measure"))
      for (const a of kids(m, "attributes")) {
        const n = Number(text(a, "staves") || 0);
        if (n > count) count = n;
        for (const c of kids(a, "clef")) if (!first.has(clefNumber(c))) first.set(clefNumber(c), clefId(c));
      }
    for (let s = 1; s <= count; s++) out.push({ part: id, name: names.get(id) || id, staff: s, staves: count, clef: first.get(s) ?? "G2" });
  }
  return out;
}

export function measureCount(doc: Document): number {
  const p = parts(doc)[0];
  return p ? kids(p, "measure").length : 0;
}

/** The printed number of the measure at this position (1-based), for showing. */
export function measureNumber(doc: Document, at: number): string {
  const m = kids(parts(doc)[0] ?? doc.documentElement, "measure")[at - 1];
  return m?.getAttribute("number") || String(at);
}

/** Things worth a look before approving, such as a violin part that starts in bass clef. */
export function warnings(doc: Document): string[] {
  const out: string[] = [];
  for (const s of staves(doc)) {
    const usual = USUAL_CLEFS[s.name.toLowerCase().replace(/^violoncello$/, "cello")];
    if (usual && s.staves === 1 && !usual.includes(s.clef) && !usual.includes(s.clef.replace(/-8$/, "")))
      out.push(`${s.name} starts in ${CLEFS.find((c) => c.id === s.clef)?.name.toLowerCase() ?? s.clef} clef, which is unusual for it. If the PDF shows another clef, change the clef below (the notes move with it).`);
  }
  return out;
}

/** Renames a part and sets the sound it plays with. */
export function setInstrument(doc: Document, partId: string, name: string): void {
  const sp = scoreParts(doc).find((p) => p.getAttribute("id") === partId);
  if (!sp) throw new Error(`There is no part ${partId}.`);
  const known = INSTRUMENTS.find((i) => i.name.toLowerCase() === name.toLowerCase());
  const set = (parent: Element, tag: string, value: string, before?: string) => {
    let el = kid(parent, tag);
    if (!el) {
      el = doc.createElementNS(parent.namespaceURI, tag);
      const ref = before ? kid(parent, before) : null;
      parent.insertBefore(el, ref ? ref.nextSibling : parent.firstChild);
    }
    el.textContent = value;
  };
  set(sp, "part-name", name);
  kid(sp, "part-abbreviation")?.remove(); // homr's or a wrong one; MusicXML viewers fall back to the name
  for (const si of kids(sp, "score-instrument")) {
    set(si, "instrument-name", name);
    if (known) set(si, "instrument-sound", known.sound, "instrument-name");
  }
  if (known) for (const mi of kids(sp, "midi-instrument")) kid(mi, "midi-program") && set(mi, "midi-program", String(known.program));
}

// ---- pitch ----

function clefBottomLine(clef: string): number {
  // the diatonic number (C0 = 0) of the bottom line of the staff
  const sign = clef[0];
  const line = Number(clef[1]);
  const octave = clef.endsWith("-8") ? -7 : clef.endsWith("+8") ? 7 : 0;
  const ref = sign === "G" ? 4 * 7 + 4 : sign === "F" ? 3 * 7 + 3 : 4 * 7; // G4, F3, middle C
  return ref - 2 * (line - 1) + octave;
}

function keyAlter(fifths: number, step: string): number {
  if (fifths > 0) return SHARPS.slice(0, fifths).includes(step) ? 1 : 0;
  if (fifths < 0) return [...SHARPS].reverse().slice(0, -fifths).includes(step) ? -1 : 0;
  return 0;
}

/** Each measure of a part with the key in force there (fifths), position by position. */
function keys(part: Element): number[] {
  let fifths = 0;
  return kids(part, "measure").map((m) => {
    for (const a of kids(m, "attributes")) {
      const k = kid(a, "key");
      if (k && kid(k, "fifths")) fifths = Number(text(k, "fifths"));
    }
    return fifths;
  });
}

function noteStaff(note: Element): number {
  return Number(text(note, "staff") || 1);
}

/**
 * Moves the notes of one staff by `shift` lines and spaces in measures from..to (positions, inclusive), and works
 * out each note's sharp or flat again: its printed accidental, else one earlier in the measure, else the key.
 * With shift 0 it only does the second part (after a key change).
 */
function respell(part: Element, staff: number | null, from: number, to: number, shift: number): void {
  const measures = kids(part, "measure");
  const fifths = keys(part);
  for (let i = from - 1; i < to && i < measures.length; i++) {
    const carried = new Map<string, number>(); // step+octave -> alter set by an accidental earlier in the measure
    for (const note of kids(measures[i], "note")) {
      if (staff != null && noteStaff(note) !== staff) continue;
      const pitch = kid(note, "pitch");
      if (!pitch) continue;
      const d = STEPS.indexOf(text(pitch, "step")) + 7 * Number(text(pitch, "octave")) + shift;
      const step = STEPS[((d % 7) + 7) % 7];
      const octave = Math.floor(d / 7);
      const where = `${step}${octave}`;
      const printed = text(note, "accidental");
      let alter: number;
      if (printed in ACCIDENTALS) {
        alter = ACCIDENTALS[printed];
        carried.set(where, alter);
      } else alter = carried.get(where) ?? keyAlter(fifths[i], step);
      kid(pitch, "step")!.textContent = step;
      kid(pitch, "octave")!.textContent = String(octave);
      let alt = kid(pitch, "alter");
      if (alter === 0) alt?.remove();
      else {
        if (!alt) {
          alt = pitch.ownerDocument.createElementNS(pitch.namespaceURI, "alter");
          pitch.insertBefore(alt, kid(pitch, "octave"));
        }
        alt.textContent = String(alter);
      }
    }
  }
}

// ---- attributes ----

const ORDER = ["footnote", "level", "divisions", "key", "time", "staves", "part-symbol", "instruments", "clef", "staff-details", "transpose", "directive", "measure-style"];

/** The attributes at the start of the measure (before its first note), made after any <print> if there are none. */
function attributes(measure: Element): Element {
  for (const c of Array.from(measure.children)) {
    if (c.localName === "attributes") return c;
    if (c.localName === "note" || c.localName === "backup" || c.localName === "forward") break;
  }
  const a = measure.ownerDocument.createElementNS(measure.namespaceURI, "attributes");
  measure.insertBefore(a, Array.from(measure.children).find((c) => c.localName !== "print") ?? null);
  return a;
}

/** Puts `el` into attributes in the order MusicXML requires. */
function place(attrs: Element, el: Element): void {
  const rank = ORDER.indexOf(el.localName);
  const after = Array.from(attrs.children).find((c) => ORDER.indexOf(c.localName) > rank);
  attrs.insertBefore(el, after ?? null);
}

function makeClef(doc: Document, ns: string | null, clef: Clef, staff: number, staves: number): Element {
  const el = doc.createElementNS(ns, "clef");
  if (staves > 1) el.setAttribute("number", String(staff));
  const sign = doc.createElementNS(ns, "sign");
  sign.textContent = clef[0];
  const line = doc.createElementNS(ns, "line");
  line.textContent = clef[1];
  el.append(sign, line);
  if (clef.endsWith("-8")) {
    const oct = doc.createElementNS(ns, "clef-octave-change");
    oct.textContent = "-1";
    el.append(oct);
  }
  return el;
}

/** The clef of a staff in force at each measure position. */
function clefs(part: Element, staff: number): string[] {
  let clef = "G2";
  return kids(part, "measure").map((m) => {
    for (const a of kids(m, "attributes")) for (const c of kids(a, "clef")) if (clefNumber(c) === staff) clef = clefId(c);
    return clef;
  });
}

/**
 * Sets the clef of a staff from measure `from` (a position, 1-based) up to where the original score changes to a
 * different clef. With `moveNotes`, the notes keep their place on the staff and are renamed for the new clef.
 * Returns the last measure position changed.
 */
export function setClef(doc: Document, partId: string, staff: number, from: number, clef: Clef, moveNotes = true): number {
  const part = parts(doc).find((p) => p.getAttribute("id") === partId);
  if (!part) throw new Error(`There is no part ${partId}.`);
  const measures = kids(part, "measure");
  if (from < 1 || from > measures.length) throw new Error(`Measure ${from} is not in this score.`);
  const before = clefs(part, staff);
  const old = before[from - 1];
  let to = from;
  while (to < measures.length && before[to] === old) to++; // positions from..to keep the old clef
  const count = Math.max(...staves(doc).filter((s) => s.part === partId).map((s) => s.staves));
  for (let i = from - 1; i < to; i++)
    for (const a of kids(measures[i], "attributes")) for (const c of kids(a, "clef")) if (clefNumber(c) === staff) c.remove();
  place(attributes(measures[from - 1]), makeClef(doc, part.namespaceURI, clef, staff, count));
  if (moveNotes) respell(part, staff, from, to, clefBottomLine(clef) - clefBottomLine(old));
  return to;
}

/** Fifths in force at each measure position, from the first part (all parts share the key here). */
function keyRun(doc: Document, from: number): number {
  const ks = keys(parts(doc)[0]);
  let to = from;
  while (to < ks.length && ks[to] === ks[from - 1]) to++;
  return to;
}

/** Sets the key (in fifths, -7 to 7) of every part from measure `from` to where the score next changes key. */
export function setKey(doc: Document, from: number, fifths: number): number {
  const to = keyRun(doc, from);
  for (const part of parts(doc)) {
    const measures = kids(part, "measure");
    for (let i = from - 1; i < to; i++) for (const a of kids(measures[i] ?? part, "attributes")) for (const k of kids(a, "key")) k.remove();
    const k = doc.createElementNS(part.namespaceURI, "key");
    const f = doc.createElementNS(part.namespaceURI, "fifths");
    f.textContent = String(fifths);
    k.append(f);
    if (measures[from - 1]) place(attributes(measures[from - 1]), k);
    respell(part, null, from, to, 0);
  }
  return to;
}

/** Sets the time signature of every part from measure `from` to where the score next changes it. Notes don't move. */
export function setTime(doc: Document, from: number, beats: number, beatType: number): number {
  const first = kids(parts(doc)[0], "measure");
  let sig = "";
  const sigs = first.map((m) => {
    for (const a of kids(m, "attributes")) {
      const t = kid(a, "time");
      if (t) sig = `${text(t, "beats")}/${text(t, "beat-type")}`;
    }
    return sig;
  });
  let to = from;
  while (to < sigs.length && sigs[to] === sigs[from - 1]) to++;
  for (const part of parts(doc)) {
    const measures = kids(part, "measure");
    for (let i = from - 1; i < to; i++) for (const a of kids(measures[i] ?? part, "attributes")) for (const t of kids(a, "time")) t.remove();
    const t = doc.createElementNS(part.namespaceURI, "time");
    const b = doc.createElementNS(part.namespaceURI, "beats");
    b.textContent = String(beats);
    const bt = doc.createElementNS(part.namespaceURI, "beat-type");
    bt.textContent = String(beatType);
    t.append(b, bt);
    if (measures[from - 1]) place(attributes(measures[from - 1]), t);
  }
  return to;
}

// ---- tempo ----

/** Quarter notes per beat-unit, for reading a printed metronome mark (♩. = 60 is 90 quarter notes a minute). */
const UNIT_QUARTERS: Record<string, number> = { whole: 4, half: 2, quarter: 1, eighth: 0.5, "16th": 0.25, "32nd": 0.125 };

/** A tempo mark's speed in quarter notes per minute: its <sound tempo>, else its printed metronome mark. */
function markTempo(el: Element): number | null {
  if (el.localName === "sound") return Number(el.getAttribute("tempo")) || null;
  const snd = kid(el, "sound");
  if (snd?.hasAttribute("tempo")) return Number(snd.getAttribute("tempo")) || null;
  for (const dt of kids(el, "direction-type")) {
    const met = kid(dt, "metronome");
    const per = met ? Number(text(met, "per-minute").replace(/[^0-9.]/g, "")) : 0;
    if (met && per > 0) return per * (UNIT_QUARTERS[text(met, "beat-unit") || "quarter"] ?? 1) * (kid(met, "beat-unit-dot") ? 1.5 : 1);
  }
  return null;
}

/** The tempo marks written in one measure, in order, with their speed. */
function tempoMarks(measure: Element): { el: Element; bpm: number }[] {
  const out: { el: Element; bpm: number }[] = [];
  for (const c of Array.from(measure.children))
    if (c.localName === "direction" || (c.localName === "sound" && c.hasAttribute("tempo"))) {
      const bpm = markTempo(c);
      if (bpm) out.push({ el: c, bpm });
    }
  return out;
}

/**
 * The tempo (quarter notes per minute, rounded) the score gives at measure position `at` (1-based): the first mark in
 * that measure, else the last one before it, or null when the score gives no tempo up to there. The first part
 * carries the tempo, as players read it.
 */
export function tempoAt(doc: Document, at: number): number | null {
  const measures = kids(parts(doc)[0] ?? doc.documentElement, "measure");
  let bpm: number | null = null;
  for (let i = 0; i < at && i < measures.length; i++) {
    const marks = tempoMarks(measures[i]);
    if (marks.length) bpm = i === at - 1 ? marks[0].bpm : marks[marks.length - 1].bpm;
  }
  return bpm == null ? null : Math.round(bpm);
}

/**
 * Sets the tempo to `bpm` quarter notes per minute from measure `from` up to the next measure that has a tempo mark of
 * its own. Marks in those measures lose their speed (a word like "Allegro" stays) and one ♩ = bpm mark goes at the
 * start of measure `from` in the first part, with the sound tempo that players follow. Returns the last measure
 * position changed.
 */
export function setTempo(doc: Document, from: number, bpm: number): number {
  if (!(bpm >= 10 && bpm <= 500)) throw new Error("Choose a tempo between 10 and 500 BPM.");
  const all = parts(doc);
  const first = kids(all[0] ?? doc.documentElement, "measure");
  if (from < 1 || from > first.length) throw new Error(`Measure ${from} is not in this score.`);
  let to = from;
  while (to < first.length && !tempoMarks(first[to]).length) to++;
  for (const part of all) {
    const measures = kids(part, "measure");
    for (let i = from - 1; i < to && i < measures.length; i++)
      for (const { el } of tempoMarks(measures[i])) {
        if (el.localName === "sound") {
          el.removeAttribute("tempo");
          if (!el.attributes.length && !el.children.length) el.remove();
          continue;
        }
        for (const dt of kids(el, "direction-type")) if (kid(dt, "metronome")) dt.remove();
        const snd = kid(el, "sound");
        if (snd) {
          snd.removeAttribute("tempo");
          if (!snd.attributes.length && !snd.children.length) snd.remove();
        }
        if (!kids(el, "direction-type").length) el.remove();
      }
  }
  const m = first[from - 1];
  const ns = m.namespaceURI;
  const make = (tag: string, value?: string) => {
    const el = doc.createElementNS(ns, tag);
    if (value != null) el.textContent = value;
    return el;
  };
  const value = String(Math.round(bpm * 100) / 100);
  const dir = make("direction");
  dir.setAttribute("placement", "above");
  const dt = make("direction-type");
  const met = make("metronome");
  met.append(make("beat-unit", "quarter"), make("per-minute", value));
  dt.append(met);
  const snd = make("sound");
  snd.setAttribute("tempo", value);
  dir.append(dt, snd);
  // after the measure's opening print and attributes, before its first note
  const before = Array.from(m.children).find((c) => c.localName !== "print" && c.localName !== "attributes") ?? null;
  m.insertBefore(dir, before);
  return to;
}

export const KEYS: { fifths: number; name: string }[] = [
  [-7, "C♭ major / A♭ minor"], [-6, "G♭ major / E♭ minor"], [-5, "D♭ major / B♭ minor"], [-4, "A♭ major / F minor"],
  [-3, "E♭ major / C minor"], [-2, "B♭ major / G minor"], [-1, "F major / D minor"], [0, "C major / A minor"],
  [1, "G major / E minor"], [2, "D major / B minor"], [3, "A major / F♯ minor"], [4, "E major / C♯ minor"],
  [5, "B major / G♯ minor"], [6, "F♯ major / D♯ minor"], [7, "C♯ major / A♯ minor"],
].map(([fifths, name]) => ({ fifths: fifths as number, name: name as string }));

export function serialize(doc: Document): string {
  const body = new XMLSerializer().serializeToString(doc);
  return body.startsWith("<?xml") ? body : `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

/** How many pages of `size` bars a score of `count` bars has, and the bars (1-based positions) on page `page`. */
export function barPage(count: number, size: number, page: number): { page: number; pages: number; first: number; last: number } {
  const pages = Math.max(1, Math.ceil(count / size));
  const at = Math.max(0, Math.min(pages - 1, page));
  return { page: at, pages, first: at * size + 1, last: Math.min(count, (at + 1) * size) };
}

// The order MusicXML wants inside <attributes>, for the ones carried onto a page's first bar
const CARRIED = ["divisions", "key", "time", "staves", "part-symbol", "clef", "transpose"];

/**
 * The score cut down to bars first..last (1-based positions), as MusicXML text, for drawing one page of a long score:
 * the renderer reads and lays out the whole file even when told to draw only some bars, which made a 1,700-bar
 * sonata take seconds per page. The divisions, key, time, staves, clefs and transposition in force at the first bar
 * are put at its start, so the page reads as it does in the whole score. Slurs and other lines that cross the page's
 * edge are cut off; the renderer guards leave out any it can't place.
 */
export function pageXml(doc: Document, first: number, last: number): string {
  const root = doc.documentElement;
  const out = new XMLSerializer();
  const head = Array.from(root.attributes).map((a) => ` ${a.name}="${a.value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`).join("");
  const body: string[] = [];
  for (const child of Array.from(root.children)) {
    if (child.localName !== "part") {
      body.push(out.serializeToString(child));
      continue;
    }
    const measures = kids(child, "measure");
    const carried = new Map<string, Element>(); // "clef 2" -> the latest <clef number="2">
    for (const m of measures.slice(0, first - 1))
      for (const a of kids(m, "attributes"))
        for (const el of Array.from(a.children)) if (CARRIED.includes(el.localName)) carried.set(`${el.localName} ${el.getAttribute("number") ?? ""}`, el);
    const page = measures.slice(first - 1, last).map((m) => out.serializeToString(m));
    if (carried.size && page.length) {
      const els = [...carried.values()].sort((a, b) => CARRIED.indexOf(a.localName) - CARRIED.indexOf(b.localName));
      const attrs = `<attributes>${els.map((e) => out.serializeToString(e)).join("")}</attributes>`;
      page[0] = page[0].replace(/^<measure\b[^>]*>/, (open) => open + attrs);
    }
    const id = child.getAttribute("id") ?? "";
    body.push(`<part id="${id.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}">${page.join("")}</part>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<${root.localName}${head}>${body.join("")}</${root.localName}>`;
}

// ---- split a part's two staves ----

const num = (el: Element, name: string) => Number(text(el, name) || 0) || 0;

/** The attributes that apply to one staff of a two-staff part, without the staff numbers; null if none. */
function staffAttributes(attrs: Element, staff: number): Element | null {
  const out = attrs.cloneNode(false) as Element;
  for (const child of Array.from(attrs.children)) {
    const tag = child.localName;
    if (tag === "staves" || tag === "part-symbol") continue;
    const numbered = ["clef", "key", "staff-details", "transpose"].includes(tag);
    const n = child.getAttribute("number");
    if (numbered && n != null && Number(n) !== staff) continue;
    if (tag === "clef" && n == null && staff !== 1) continue; // a clef without a number is the first staff's
    const copy = child.cloneNode(true) as Element;
    if (numbered) copy.removeAttribute("number");
    out.append(copy);
  }
  return out.children.length ? out : null;
}

/** The part of one measure that belongs to `staff`, with its timing (backup/forward) written again. */
function staffMeasure(measure: Element, staff: number): Element {
  const doc = measure.ownerDocument;
  const ns = measure.namespaceURI;
  const out = measure.cloneNode(false) as Element;
  let cursor = 0; // where the original measure is
  let at = 0; // where the new one is
  let length = 0;
  let lastStart = 0;
  let hasNote = false;
  const make = (tag: string, value?: string) => {
    const el = doc.createElementNS(ns, tag);
    if (value != null) el.textContent = value;
    return el;
  };
  const moveTo = (target: number) => {
    if (target !== at) {
      const el = make(target > at ? "forward" : "backup");
      el.append(make("duration", String(Math.abs(target - at))));
      out.append(el);
    }
    at = target;
  };
  const strip = (el: Element) => {
    const copy = el.cloneNode(true) as Element;
    for (const s of kids(copy, "staff")) s.remove();
    return copy;
  };
  for (const el of Array.from(measure.children)) {
    const tag = el.localName;
    if (tag === "backup") cursor -= num(el, "duration");
    else if (tag === "forward") {
      cursor += num(el, "duration");
      length = Math.max(length, cursor);
    } else if (tag === "note") {
      const chord = !!kid(el, "chord");
      const grace = !!kid(el, "grace");
      const start = chord ? lastStart : cursor;
      if (noteStaff(el) === staff) {
        if (!chord) moveTo(start);
        out.append(strip(el));
        hasNote = true;
        if (!chord && !grace) at = start + num(el, "duration");
      }
      if (!chord) {
        lastStart = cursor;
        if (!grace) cursor += num(el, "duration");
      }
      length = Math.max(length, cursor);
    } else if (tag === "attributes") {
      const a = staffAttributes(el, staff);
      if (a) {
        moveTo(cursor);
        out.append(a);
      }
    } else if (tag === "direction" || tag === "harmony" || tag === "figured-bass") {
      if (noteStaff(el) !== staff) continue;
      moveTo(cursor);
      out.append(strip(el));
    } else if (tag === "barline" || tag === "print" || tag === "sound") {
      if (tag === "sound" && staff !== 1) continue;
      if (tag === "barline" && (el.getAttribute("location") ?? "right") === "right") moveTo(length);
      out.append(el.cloneNode(true));
    } else if (staff === 1) out.append(el.cloneNode(true)); // anything else stays with the upper staff
  }
  if (!hasNote && length) {
    // a staff that is silent here still needs a bar
    const rest = make("note");
    const r = make("rest");
    r.setAttribute("measure", "yes");
    rest.append(r, make("duration", String(length)), make("voice", "1"));
    for (const c of Array.from(out.children)) if (c.localName === "forward" || c.localName === "backup") c.remove();
    const bar = Array.from(out.children).find((c) => c.localName === "barline" && (c.getAttribute("location") ?? "right") === "right");
    out.insertBefore(rest, bar ?? null);
  }
  while (out.lastElementChild && ["backup", "forward"].includes(out.lastElementChild.localName)) out.lastElementChild.remove();
  return out;
}

/** Ids P1, P2, ... in order, and the instrument ids that hang off them ("P2-I1"). */
function renumberParts(doc: Document): void {
  const map = new Map(scoreParts(doc).map((sp, k) => [sp.getAttribute("id") ?? "", `P${k + 1}`]));
  const rename = (el: Element, old: string, to: string) => {
    for (const x of Array.from(el.getElementsByTagName("*"))) {
      const v = x.getAttribute("id");
      if (v && v.startsWith(`${old}-`) && ["score-instrument", "midi-instrument", "instrument", "midi-device"].includes(x.localName)) x.setAttribute("id", to + v.slice(old.length));
    }
  };
  for (const sp of scoreParts(doc)) {
    const old = sp.getAttribute("id") ?? "";
    sp.setAttribute("id", map.get(old)!);
    rename(sp, old, map.get(old)!);
  }
  for (const p of parts(doc)) {
    const old = p.getAttribute("id") ?? "";
    const to = map.get(old);
    if (!to) continue;
    p.setAttribute("id", to);
    rename(p, old, to);
  }
}

/** Whether a part has two staves, so it can be split. */
export function hasTwoStaves(doc: Document, partId: string): boolean {
  return staves(doc).some((s) => s.part === partId && s.staves === 2);
}

/**
 * Splits a part with two staves (homr's "Piano" for any two staves joined at the left) into two parts, one per
 * staff: notes, clefs and directions go with their staff; key, time and barlines go to both. Parts are numbered P1,
 * P2, ... again afterwards. The upper part keeps its name unless it was "Piano"; a part without an instrument is
 * named after its position ("Part 3"), which the Review window asks about. Returns the new ids of the two parts.
 * The converter does the same (lento_convertpdf/staff_split.py).
 */
export function splitPart(doc: Document, partId: string, upperName = "", lowerName = ""): [string, string] {
  const part = parts(doc).find((p) => p.getAttribute("id") === partId);
  const sp = scoreParts(doc).find((p) => p.getAttribute("id") === partId);
  if (!part || !sp) throw new Error(`There is no part ${partId}.`);
  if (!hasTwoStaves(doc, partId)) throw new Error("This part has only one staff.");
  const lowerId = `${partId}-lower`;
  const upper = part.cloneNode(false) as Element;
  const lower = part.cloneNode(false) as Element;
  lower.setAttribute("id", lowerId);
  for (const m of kids(part, "measure")) {
    upper.append(staffMeasure(m, 1));
    lower.append(staffMeasure(m, 2));
  }
  const lowerSp = sp.cloneNode(true) as Element;
  lowerSp.setAttribute("id", lowerId);
  for (const x of Array.from(lowerSp.getElementsByTagName("*"))) {
    const v = x.getAttribute("id");
    if (v && v.startsWith(`${partId}-`)) x.setAttribute("id", lowerId + v.slice(partId.length));
  }
  for (const x of Array.from(lower.getElementsByTagName("instrument"))) {
    const v = x.getAttribute("id");
    if (v && v.startsWith(`${partId}-`)) x.setAttribute("id", lowerId + v.slice(partId.length));
  }
  sp.after(lowerSp);
  part.replaceWith(upper, lower);
  const position = scoreParts(doc).indexOf(lowerSp) + 1;
  renumberParts(doc);
  const upId = `P${position - 1}`;
  const lowId = `P${position}`;
  const current = text(sp, "part-name");
  if (upperName) setInstrument(doc, upId, upperName);
  else if (current.toLowerCase() === "piano") setInstrument(doc, upId, `Part ${position - 1}`);
  setInstrument(doc, lowId, lowerName || `Part ${position}`);
  return [upId, lowId];
}
