/**
 * Editing single notes of a converted score, as Review's Both does: move a note up or down, give it a sharp or flat,
 * change its length, make it a rest (or a rest a note), or take it out. Each changes the MusicXML in place and says in
 * words what it did. A note is named by its place among the file's <note> elements, counted from 0.
 *
 * What hangs off a note goes along: the rest of its chord, notes tied to it, its beam, slurs that start or end on it, later
 * notes in the bar that get their sharp or flat from it, and the timing of the bar's other voices.
 */

export type Length = "whole" | "half" | "quarter" | "eighth" | "16th" | "32nd";
export const LENGTHS: Length[] = ["whole", "half", "quarter", "eighth", "16th", "32nd"];

const LETTERS = "CDEFGAB";
const SHARPS = "FCGDAEB"; // the order sharps are added to a key; flats go the other way
const SIGNS: Record<string, number> = { sharp: 1, flat: -1, natural: 0, "double-sharp": 2, "sharp-sharp": 2, "flat-flat": -2, "natural-sharp": 1, "natural-flat": -1 };
const SIGN_OF: Record<string, string> = { "-2": "flat-flat", "-1": "flat", "0": "natural", "1": "sharp", "2": "double-sharp" };
const SHOWN: Record<string, string> = { "-2": "𝄫", "-1": "♭", "1": "♯", "2": "𝄪" };
// The order MusicXML wants inside <note>
const ORDER = ["grace", "cue", "chord", "pitch", "unpitched", "rest", "duration", "tie", "instrument", "footnote", "level", "voice", "type", "dot", "accidental", "time-modification", "stem", "notehead", "notehead-text", "staff", "beam", "notations", "lyric", "play", "listen"];

const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter((c) => c.localName === tag);
const kid = (el: Element | null, tag: string): Element | null => (el ? (Array.from(el.children).find((c) => c.localName === tag) ?? null) : null);
const text = (el: Element | null, tag: string): string => kid(el, tag)?.textContent?.trim() ?? "";
const num = (el: Element | null, tag: string): number => parseFloat(text(el, tag)) || 0;
const make = (near: Element, tag: string, value = ""): Element => {
  const el = near.ownerDocument.createElementNS(near.namespaceURI, tag);
  if (value) el.textContent = value;
  return el;
};

/** Puts a child where MusicXML wants it, in place of one of the same name. */
function put(note: Element, tag: string, value = ""): Element {
  const el = make(note, tag, value);
  const old = kid(note, tag);
  if (old) old.replaceWith(el);
  else note.insertBefore(el, Array.from(note.children).find((c) => ORDER.indexOf(c.localName) > ORDER.indexOf(tag)) ?? null);
  return el;
}

const isChord = (n: Element): boolean => !!kid(n, "chord");
const isGrace = (n: Element): boolean => !!kid(n, "grace");
const isRest = (n: Element): boolean => !!kid(n, "rest");
const staffOf = (n: Element): string => text(n, "staff") || "1";
const voiceOf = (n: Element): string => `${staffOf(n)}/${text(n, "voice") || "1"}`;
const typeOf = (n: Element): number => LENGTHS.indexOf(text(n, "type") as Length);
const flagsOf = (n: Element): number => (isRest(n) ? 0 : Math.max(0, typeOf(n) - 2));

interface Place {
  note: Element;
  measure: Element;
  part: Element;
}

function find(doc: Document, index: number): Place {
  const note = doc.getElementsByTagName("note")[index];
  const measure = note?.parentElement;
  const part = measure?.parentElement;
  if (!note || !measure || !part) throw new Error("That note is no longer in the score.");
  return { note, measure, part };
}

/** The notes that share a stem with this one, the one that carries the length first. */
function chordOf(note: Element): Element[] {
  let base = note;
  while (isChord(base) && base.previousElementSibling?.localName === "note") base = base.previousElementSibling;
  const out = [base];
  for (let n = base.nextElementSibling; n?.localName === "note" && isChord(n); n = n.nextElementSibling) out.push(n);
  return out;
}

/** The last value given by `read` in the attributes up to a place in the part. */
function inForce<T>(part: Element, until: Element, read: (attributes: Element) => T | null, first: T): T {
  let now = first;
  for (const m of kids(part, "measure")) {
    const inside = m.contains(until);
    for (const el of Array.from(m.children)) {
      if (inside && el === until) return now;
      if (el.localName === "attributes") now = read(el) ?? now;
    }
    if (inside) return now;
  }
  return now;
}

const divisionsAt = (part: Element, at: Element): number => inForce(part, at, (a) => num(a, "divisions") || null, 1);

/** Beats and beat type, or null with no time signature. */
function timeAt(part: Element, at: Element): [beats: number, type: number] | null {
  return inForce<[number, number] | null>(part, at, (a) => {
    const t = kid(a, "time");
    const beats = text(t, "beats").split("+").reduce((s, b) => s + (parseInt(b, 10) || 0), 0);
    return beats ? [beats, parseInt(text(t, "beat-type"), 10) || 4] : null;
  }, null);
}

function fifthsAt(part: Element, measure: Element, staff: string): number {
  const last = measure.lastElementChild!; // a key given anywhere in the bar is taken to hold for all of it, as elsewhere in Review
  return inForce(part, last, (a) => {
    const k = kids(a, "key").find((x) => (x.getAttribute("number") ?? staff) === staff);
    return kid(k ?? null, "fifths") ? num(k!, "fifths") : null;
  }, 0);
}

// ---- pitch ----

const pitchOf = (n: Element): number => {
  const p = kid(n, "pitch");
  return LETTERS.indexOf(text(p, "step")) + 7 * num(p, "octave"); // counted as letters from C0
};
const alterOf = (n: Element): number => num(kid(n, "pitch"), "alter");

function setPitch(n: Element, pitch: number, alter: number): void {
  const p = put(n, "pitch");
  p.append(make(p, "step", LETTERS[pitch % 7]));
  if (alter) p.append(make(p, "alter", String(alter)));
  p.append(make(p, "octave", String(Math.floor(pitch / 7))));
}

const nameOf = (n: Element): string => (isRest(n) ? "rest" : kid(n, "pitch") ? `${text(kid(n, "pitch"), "step")}${SHOWN[alterOf(n)] ?? ""}${text(kid(n, "pitch"), "octave")}` : "note");

/** The sharp or flat each note of a bar has by its own sign, else by one earlier in the bar, else by the key. */
function read(part: Element, measure: Element): Map<Element, number> {
  const out = new Map<Element, number>();
  const seen = new Map<string, number>();
  const keys = new Map<string, number>();
  for (const n of kids(measure, "note")) {
    if (!kid(n, "pitch")) continue;
    const staff = staffOf(n);
    if (!keys.has(staff)) keys.set(staff, fifthsAt(part, measure, staff));
    const fifths = keys.get(staff)!;
    const pitch = pitchOf(n);
    const sharp = SHARPS.indexOf(LETTERS[pitch % 7]);
    const where = `${staff}/${pitch}`;
    const sign = SIGNS[text(n, "accidental")];
    if (sign !== undefined) seen.set(where, sign);
    out.set(n, seen.get(where) ?? (sharp < fifths ? 1 : 6 - sharp < -fifths ? -1 : 0));
  }
  return out;
}

/** Makes a change, and gives the notes that got their sharp or flat from an earlier sign or the key what they now get. */
function reread(part: Element, measures: Element[], change: () => void): void {
  const before = measures.map((m) => read(part, m));
  const following = before.map((b) => [...b].filter(([n, alter]) => alterOf(n) === alter).map(([n]) => n));
  change();
  measures.forEach((m, i) => {
    const after = read(part, m);
    for (const n of following[i]) if (after.has(n) && after.get(n) !== alterOf(n)) setPitch(n, pitchOf(n), after.get(n)!);
  });
}

const tieMarks = (n: Element, type: string): Element[] => [...kids(n, "tie"), ...kids(n, "notations").flatMap((x) => kids(x, "tied"))].filter((t) => t.getAttribute("type") === type);

/** The note this one is tied to, or from. */
function tiedTo(part: Element, note: Element, way: "start" | "stop"): Element | null {
  if (!tieMarks(note, way).length) return null;
  const all = kids(part, "measure").flatMap((m) => kids(m, "note"));
  const step = way === "start" ? 1 : -1;
  const other = way === "start" ? "stop" : "start";
  for (let i = all.indexOf(note) + step, looked = 0; i >= 0 && i < all.length && looked < 100; i += step, looked++)
    if (staffOf(all[i]) === staffOf(note) && pitchOf(all[i]) === pitchOf(note) && alterOf(all[i]) === alterOf(note) && tieMarks(all[i], other).length) return all[i];
  return null;
}

/** All the notes tied together with this one, itself included: they are one sound, so they have one pitch. */
function tiedWith(part: Element, note: Element): Element[] {
  const out = [note];
  for (let n = tiedTo(part, note, "stop"); n && !out.includes(n); n = tiedTo(part, n, "stop")) out.unshift(n);
  for (let n = tiedTo(part, note, "start"); n && !out.includes(n); n = tiedTo(part, n, "start")) out.push(n);
  return out;
}

function repitch({ note, part }: Place, change: (first: Element) => void): void {
  const tied = tiedWith(part, note);
  reread(part, [...new Set(tied.map((n) => n.parentElement!))], () => {
    change(tied[0]);
    for (const n of tied.slice(1)) setPitch(n, pitchOf(tied[0]), alterOf(tied[0]));
  });
  for (const n of tied.slice(1)) setPitch(n, pitchOf(tied[0]), alterOf(tied[0]));
}

function pitched(p: Place): Place {
  if (!kid(p.note, "pitch")) throw new Error(isRest(p.note) ? "This is a rest. Press Note first to make it a note." : "This note has no pitch to change.");
  return p;
}

const said = ({ measure }: Place, what: string): string => `Measure ${measure.getAttribute("number") ?? "?"}: ${what}`;

/** Moves a note by lines and spaces. It keeps a sign printed before it, and else gets its sharp or flat from the bar and key. */
export function moveNote(doc: Document, index: number, steps: number): string {
  const p = pitched(find(doc, index));
  const was = nameOf(p.note);
  const to = pitchOf(p.note) + steps;
  if (to < 0 || to >= 70) throw new Error("That's as far as a note goes.");
  repitch(p, (first) => {
    setPitch(first, to, 0);
    setPitch(first, to, read(p.part, first.parentElement!).get(first)!);
  });
  return said(p, `${was} is now ${nameOf(p.note)}`);
}

/** Makes a note sharp (1), flat (-1) or natural (0), with a sign before it if it needs one. */
export function alterNote(doc: Document, index: number, alter: number): string {
  const p = pitched(find(doc, index));
  const was = nameOf(p.note);
  repitch(p, (first) => {
    kid(first, "accidental")?.remove();
    setPitch(first, pitchOf(first), alter);
    if (read(p.part, first.parentElement!).get(first) !== alter) put(first, "accidental", SIGN_OF[alter]);
  });
  return said(p, `${was} is now ${nameOf(p.note)}${alter ? "" : " natural"}`);
}

// ---- length ----

/** Quarter notes in a length. */
const quarters = (type: number, dots: number): number => (4 / 2 ** type) * (2 - 2 ** -dots);

/** Makes all of a part's durations finer, so that `duration` (in its present divisions) comes out whole. */
function whole(part: Element, duration: number): number {
  if (Number.isInteger(duration)) return duration;
  let by = 2;
  while (by <= 960 && Math.abs(duration * by - Math.round(duration * by)) > 1e-6) by++;
  for (const tag of ["divisions", "duration", "offset"])
    for (const el of Array.from(part.getElementsByTagName(tag))) el.textContent = String(Math.round((parseFloat(el.textContent ?? "") || 0) * by * 1e6) / 1e6);
  if (![...part.getElementsByTagName("divisions")].length) {
    // a file that never says: 1 is what it meant
    const first = kid(part, "measure")!;
    const a = make(part, "attributes");
    a.append(make(part, "divisions", String(by)));
    first.insertBefore(a, first.firstElementChild);
  }
  return Math.round(duration * by);
}

/** After a voice got longer (or shorter), the next one in the bar must still start where it did. */
function keepOthers(after: Element | null, more: number): void {
  let el = after;
  while (el && el.localName !== "backup") el = el.nextElementSibling;
  if (!el || !more) return;
  const back = num(el, "duration") + more;
  if (back === 0) return el.remove();
  const now = make(el, back > 0 ? "backup" : "forward");
  now.append(make(el, "duration", String(Math.abs(back))));
  el.replaceWith(now);
}

function setLength(p: Place, type: Length, dots: number): void {
  const chord = chordOf(p.note);
  const group = beamGroup(p, chord[0]);
  const next = chord[chord.length - 1].nextElementSibling;
  if (!isGrace(chord[0])) {
    const mod = kid(chord[0], "time-modification");
    const ratio = mod ? (num(mod, "normal-notes") || 1) / (num(mod, "actual-notes") || 1) : 1;
    const to = whole(p.part, quarters(LENGTHS.indexOf(type), dots) * ratio * divisionsAt(p.part, chord[0]));
    const was = num(chord[0], "duration"); // read after the durations may have been made finer
    for (const n of chord) put(n, "duration", String(to));
    keepOthers(next, to - was);
  }
  for (const n of chord) {
    const had = typeOf(n);
    kid(n, "rest")?.removeAttribute("measure");
    put(n, "type", type);
    for (const d of kids(n, "dot")) d.remove();
    if (dots) kid(n, "type")!.after(...Array.from({ length: dots }, () => make(n, "dot")));
    if (type === "whole" || had === 0) kid(n, "stem")?.remove(); // whoever draws it chooses
  }
  beamAgain(p, chord[0], group);
}

const a = (what: string): string => `${/^e/.test(what) ? "an" : "a"} ${what}`;
const lengthName = (n: Element): string => `${kids(n, "dot").length ? "dotted " : ""}${text(n, "type") || "whole-bar"}`;

/** Gives a note (with its chord) or a rest another length. What follows in the bar moves along. */
export function setNoteLength(doc: Document, index: number, type: Length): string {
  const p = find(doc, index);
  const was = lengthName(p.note);
  setLength(p, type, 0);
  return said(p, `${nameOf(p.note)} from ${was} to ${lengthName(p.note)}`);
}

/** Adds a dot, or takes it away. */
export function dotNote(doc: Document, index: number): string {
  const p = find(doc, index);
  if (typeOf(p.note) < 0) throw new Error("Choose its length first.");
  setLength(p, text(p.note, "type") as Length, kids(p.note, "dot").length ? 0 : 1);
  return said(p, `${nameOf(p.note)} is now ${kids(p.note, "dot").length ? "dotted" : "without a dot"}`);
}

// ---- beams ----

interface Timed {
  note: Element;
  at: number; // in the bar, in divisions
}

/** The notes and rests of one voice in a bar, without grace notes and the added notes of chords. */
function voice(measure: Element, like: Element): Timed[] {
  const out: Timed[] = [];
  let pos = 0;
  for (const el of Array.from(measure.children)) {
    if (el.localName === "backup") pos -= num(el, "duration");
    else if (el.localName === "forward") pos += num(el, "duration");
    else if (el.localName === "note" && !isChord(el) && !isGrace(el)) {
      if (voiceOf(el) === voiceOf(like)) out.push({ note: el, at: pos });
      pos += num(el, "duration");
    }
  }
  return out;
}

const firstBeam = (n: Element): string => kids(n, "beam").find((b) => (b.getAttribute("number") ?? "1") === "1")?.textContent?.trim() ?? "";

/** The notes on one beam with this one. */
function beamGroup({ measure }: Place, base: Element): Element[] {
  let run: Element[] = [];
  for (const { note } of voice(measure, base)) {
    const how = firstBeam(note);
    if (how === "begin") run = [];
    if (how || run.length) run.push(note);
    if (how !== "end") continue;
    if (run.includes(base)) return run;
    run = [];
  }
  return [];
}

/** Beams what is left of a group, or joins a note that is now short to short ones beside it in the same beat. */
function beamAgain({ measure, part }: Place, base: Element, group: Element[]): void {
  if (!part.getElementsByTagName("beam").length && !group.length) return; // a file without beams: whoever draws it makes them
  const all = voice(measure, base);
  const i = all.findIndex((t) => t.note === base);
  let some = group;
  if (!group.length && i >= 0 && flagsOf(base)) {
    const time = timeAt(part, base);
    const beat = divisionsAt(part, base) * (time && time[1] === 8 && time[0] % 3 === 0 ? 1.5 : 4 / (time?.[1] ?? 4));
    const joins = (t: Timed | undefined): boolean => !!t && flagsOf(t.note) > 0 && !firstBeam(t.note) && Math.floor(t.at / beat + 1e-6) === Math.floor(all[i].at / beat + 1e-6);
    let [from, to] = [i, i];
    while (joins(all[from - 1])) from--;
    while (joins(all[to + 1])) to++;
    some = all.slice(from, to + 1).map((t) => t.note);
  }
  const members = all.map((t) => t.note).filter((n) => some.includes(n) || n === base);
  for (const n of members) for (const c of chordOf(n)) for (const b of kids(c, "beam")) b.remove();
  let run: Element[] = [];
  const close = () => {
    if (run.length > 1)
      run.forEach((n, k) => {
        const [before, after] = [run[k - 1], run[k + 1]].map((x) => (x ? flagsOf(x) : 0));
        const place = Array.from(n.children).find((c) => ORDER.indexOf(c.localName) > ORDER.indexOf("beam")) ?? null;
        for (let level = 0; level < flagsOf(n); level++) {
          const b = make(n, "beam", before > level ? (after > level ? "continue" : "end") : after > level ? "begin" : before ? "backward hook" : "forward hook");
          b.setAttribute("number", String(level + 1));
          n.insertBefore(b, place);
        }
      });
    run = [];
  };
  for (const { note } of all) {
    if (members.includes(note) && flagsOf(note)) run.push(note);
    else close();
  }
  close();
}

// ---- rests, and taking notes out ----

const SPANS = ["slur", "tuplet", "glissando", "slide"];

/** Slurs and brackets that start or end on a note that goes: the next (or last) note gets them, unless nothing is left between. */
function passSpans({ part, measure }: Place, base: Element, tags = SPANS): void {
  const all = kids(part, "measure").flatMap((m) => kids(m, "note")).filter((n) => !isChord(n) && voiceOf(n) === voiceOf(base));
  const i = all.indexOf(base);
  const marks = (n: Element) => kids(n, "notations").flatMap((x) => Array.from(x.children));
  for (const mark of marks(base).filter((m) => tags.includes(m.localName))) {
    const type = mark.getAttribute("type");
    if (type !== "start" && type !== "stop") continue;
    const step = type === "start" ? 1 : -1;
    const tuplet = mark.localName === "tuplet";
    const same = (m: Element) => m.localName === mark.localName && (m.getAttribute("number") ?? "1") === (mark.getAttribute("number") ?? "1");
    let to: Element | null = null;
    let end: Element | null = null; // the mark at its other end
    let holds: Element | null = null; // and the note that has it
    for (let k = i + step; k >= 0 && k < all.length && !end; k += step) {
      if (!to && (tuplet ? !!kid(all[k], "time-modification") && all[k].parentElement === measure : !isRest(all[k]))) to = all[k];
      end = marks(all[k]).find((m) => same(m) && m.getAttribute("type") === (type === "start" ? "stop" : "start")) ?? null;
      if (end) holds = all[k];
    }
    mark.remove();
    if (!end) continue; // it had no other end
    if (to && to !== holds) (kid(to, "notations") ?? put(to, "notations")).append(mark);
    else end.remove();
  }
}

/** Takes the ties off a note that goes, at both ends. */
function untie(part: Element, note: Element): void {
  const [before, after] = [tiedTo(part, note, "stop"), tiedTo(part, note, "start")];
  for (const m of [...(before ? tieMarks(before, "start") : []), ...(after ? tieMarks(after, "stop") : []), ...tieMarks(note, "start"), ...tieMarks(note, "stop")]) m.remove();
}

function tidy(notes: Iterable<Element>): void {
  for (const n of notes) for (const x of kids(n, "notations")) if (!x.children.length) x.remove();
}

function makeRest(p: Place): void {
  const [base, ...others] = chordOf(p.note);
  const group = beamGroup(p, base);
  reread(p.part, [p.measure], () => {
    for (const n of [base, ...others]) untie(p.part, n);
    passSpans(p, base, SPANS.filter((s) => s !== "tuplet")); // a rest can be in a triplet
    for (const n of others) n.remove();
    for (const c of Array.from(base.children)) if (["unpitched", "accidental", "stem", "notehead", "notehead-text", "beam", "lyric", "play"].includes(c.localName)) c.remove();
    for (const x of kids(base, "notations")) for (const c of Array.from(x.children)) if (!["tuplet", "fermata"].includes(c.localName)) c.remove();
    kid(base, "pitch")?.remove();
    put(base, "rest");
  });
  tidy(kids(p.part, "measure").flatMap((m) => kids(m, "note")));
  beamAgain(p, base, group);
}

/** Makes a note (with its chord) a rest of the same length, or a rest a note as high as the one before it. */
export function toggleRest(doc: Document, index: number): string {
  const p = find(doc, index);
  const length = lengthName(p.note);
  if (!isRest(p.note)) {
    if (isGrace(p.note)) throw new Error("A grace note can't be a rest. Delete takes it out.");
    const was = chordOf(p.note).map(nameOf).join(" ");
    makeRest(p);
    return said(p, `${was} is now ${a(length)} rest`);
  }
  if (typeOf(p.note) < 0) {
    const long = num(p.note, "duration") / divisionsAt(p.part, p.note);
    const fits = LENGTHS.flatMap((type, t) => [0, 1].map((dots) => ({ type, dots, q: quarters(t, dots) }))).find((l) => Math.abs(l.q - long) < 1e-6);
    if (!fits) throw new Error("Choose its length first.");
    setLength(p, fits.type, fits.dots);
  }
  const all = kids(p.part, "measure").flatMap((m) => kids(m, "note")).filter((n) => n === p.note || (kid(n, "pitch") && staffOf(n) === staffOf(p.note)));
  const i = all.indexOf(p.note);
  const like = all[i - 1] ?? all[i + 1];
  kid(p.note, "rest")!.remove();
  setPitch(p.note, like ? pitchOf(like) : 28, 0);
  setPitch(p.note, pitchOf(p.note), read(p.part, p.measure).get(p.note)!);
  beamAgain(p, p.note, []);
  return said(p, `the rest is now ${a(lengthName(p.note))} ${nameOf(p.note)}`);
}

/**
 * Takes a note or rest out. Of a chord only the one note goes; a note by itself leaves no gap: what follows it in the bar
 * moves up. The last note of a bar leaves a whole-bar rest.
 */
export function deleteNote(doc: Document, index: number): string {
  const p = find(doc, index);
  const { note, measure, part } = p;
  const was = isRest(note) ? `${lengthName(note)} rest` : nameOf(note);
  const chord = chordOf(note);
  if (chord.length > 1) {
    reread(part, [measure], () => {
      untie(part, note);
      if (note === chord[0]) {
        // the next one carries the beam, the slurs and so on from here
        const next = chord[1];
        kid(next, "chord")!.remove();
        for (const c of Array.from(note.children)) {
          if (c.localName === "notations") (kid(next, "notations") ?? put(next, "notations")).append(...Array.from(c.children));
          else if (c.localName === "beam" ? !kids(next, "beam").some((b) => b.getAttribute("number") === c.getAttribute("number")) : c.localName === "lyric")
            next.insertBefore(c, Array.from(next.children).find((x) => ORDER.indexOf(x.localName) > ORDER.indexOf(c.localName)) ?? null);
        }
      }
      note.remove();
    });
    tidy(kids(part, "measure").flatMap((m) => kids(m, "note")));
    return said(p, `${was} taken out of its chord`);
  }
  if (!isGrace(note) && kids(measure, "note").filter((n) => !isGrace(n)).length === 1) {
    if (isRest(note)) throw new Error("This rest is all there is in the bar. Press Note to make it a note, or choose another length.");
    makeRest(p);
    const time = timeAt(part, note);
    if (time) put(note, "duration", String(whole(part, ((time[0] * 4) / time[1]) * divisionsAt(part, note))));
    kid(note, "type")?.remove();
    for (const d of kids(note, "dot")) d.remove();
    kid(note, "time-modification")?.remove();
    kid(note, "notations")?.remove();
    kid(note, "rest")!.setAttribute("measure", "yes");
    return said(p, `${was} taken out, which leaves the bar silent`);
  }
  const group = beamGroup(p, note).filter((n) => n !== note);
  const next = note.nextElementSibling;
  reread(part, [measure], () => {
    untie(part, note);
    passSpans(p, note);
    if (!isGrace(note)) keepOthers(next, -num(note, "duration"));
    note.remove();
  });
  while (measure.lastElementChild?.localName === "backup") measure.lastElementChild.remove();
  tidy(kids(part, "measure").flatMap((m) => kids(m, "note")));
  if (group.length) beamAgain(p, group[0], group);
  return said(p, `${was} taken out`);
}

// ---- adding notes ----

/** Where a note is to be added, as it is printed. */
export interface NewNote {
  bar: number; // from 0
  staff: number; // counted from the top of the score, from 0
  step: number; // lines and spaces above the staff's bottom line
  hollow: boolean;
  x: number; // how far across the page, and a staff's line gap, in the same measure as xOf gives
  gap: number;
  xOf: (note: number) => { x: number; onPage: boolean } | null; // where a note is drawn, and whether the print has it there: only then can the new one belong to its chord
  after: number | null; // where the bar's notes aren't drawn: the note to put it after
}

const CLEF_NOTES: Record<string, [note: number, line: number]> = { G: [32, 2], F: [24, 4], C: [28, 3] }; // the note on the clef's own line, counted as letters from C0

/** The note on a staff's bottom line, by the clef in force. */
function bottomLine(part: Element, at: Element, staff: number): number {
  return inForce(part, at, (a) => {
    const c = kids(a, "clef").filter((x) => Number(x.getAttribute("number") || 1) === staff).pop();
    if (!c) return null;
    const [note, line] = CLEF_NOTES[text(c, "sign")] ?? CLEF_NOTES.G;
    return note + 7 * num(c, "clef-octave-change") - 2 * ((num(c, "line") || line) - 1);
  }, 30);
}

/** The part a staff of the score is in, and which of the part's staves it is, from 1. */
function staffAt(doc: Document, staff: number): { part: Element; own: number } {
  let left = staff;
  for (const part of kids(doc.documentElement, "part")) {
    const has = Math.max(1, ...kids(part, "measure").flatMap((m) => kids(m, "attributes")).map((a) => num(a, "staves")));
    if (left < has) return { part, own: left + 1 };
    left -= has;
  }
  throw new Error("There is no part for that line of music.");
}

/** What was done, and the note to go on with. */
export interface Done {
  said: string;
  note: number;
}

const indexOf = (doc: Document, note: Element): number => Array.from(doc.getElementsByTagName("note")).indexOf(note);

/**
 * Adds a note where one is printed: into the chord at that place, in place of a rest there, or between the notes beside it.
 * It is as long as its neighbor, as far as its head allows; its sharp or flat comes from the bar and the key.
 */
export function addNote(doc: Document, to: NewNote): Done {
  const { part, own } = staffAt(doc, to.staff);
  const measure = kids(part, "measure")[to.bar];
  if (!measure) throw new Error("There is no bar there.");
  const nth = new Map(Array.from(doc.getElementsByTagName("note")).map((n, i) => [n, i]));
  const mine = kids(measure, "note").filter((n) => !isChord(n) && staffOf(n) === String(own));
  const seen = mine.flatMap((note) => {
    const at = to.xOf(nth.get(note)!);
    return at ? [{ note, ...at }] : [];
  });
  const near = seen.length ? seen.reduce((a, b) => (Math.abs(b.x - to.x) < Math.abs(a.x - to.x) ? b : a)) : null;
  const chosen = to.after === null ? null : doc.getElementsByTagName("note")[to.after];
  const like = near?.note ?? (chosen?.parentElement === measure ? chordOf(chosen)[0] : mine[mine.length - 1]);
  if (!like) throw new Error("That bar has nothing on this staff to put a note beside.");
  const pitch = bottomLine(part, like, own) + to.step;
  if (pitch < 0 || pitch >= 70) throw new Error("That is too far from the staff for a note.");
  const p: Place = { note: like, measure, part };
  const tell = (note: Element, how: string): Done => ({ said: said(p, `${nameOf(note)} added${how}`), note: indexOf(doc, note) });
  const tune = (note: Element) => {
    setPitch(note, pitch, 0);
    setPitch(note, pitch, read(part, measure).get(note)!);
  };

  const alone = isRest(like) && (kid(like, "rest")!.getAttribute("measure") === "yes" || typeOf(like) < 0);
  const here = !!near && near.onPage && Math.abs(near.x - to.x) < 0.8 * to.gap;
  if (isRest(like) && (alone || here)) {
    if (alone) {
      kid(like, "rest")!.removeAttribute("measure");
      setLength(p, to.hollow ? "half" : "quarter", 0);
    }
    kid(like, "rest")!.remove();
    tune(like);
    beamAgain(p, like, []);
    return tell(like, " in place of the rest");
  }
  if (here) {
    const chord = chordOf(like);
    if (chord.some((n) => kid(n, "pitch") && pitchOf(n) === pitch)) throw new Error("That note is already there.");
    const n = make(like, "note");
    n.append(make(n, "chord"));
    for (const c of Array.from(like.children)) if (["grace", "duration", "voice", "type", "dot", "time-modification", "stem", "staff"].includes(c.localName)) n.append(c.cloneNode(true));
    const grace = kid(n, "grace");
    if (grace) n.prepend(grace);
    chord[chord.length - 1].after(n);
    tune(n);
    return tell(n, " to the chord");
  }

  const line = kids(measure, "note").filter((n) => !isChord(n) && voiceOf(n) === voiceOf(like));
  const before = near ? line.filter((n) => (seen.find((s) => s.note === n)?.x ?? Infinity) < to.x).pop() : like;
  const after = before ? line[line.indexOf(before) + 1] : line[0];
  const model = [before, after, ...line].find((n) => n && !isGrace(n) && typeOf(n) >= 0) ?? null;
  const known = model ? typeOf(model) : 2;
  const type = to.hollow ? (known < 2 ? known : 1) : Math.max(2, known);
  const mod = model && type === known ? kid(model, "time-modification") : null;
  const ratio = mod ? (num(mod, "normal-notes") || 1) / (num(mod, "actual-notes") || 1) : 1;
  const duration = whole(part, quarters(type, 0) * ratio * divisionsAt(part, like));
  const n = make(like, "note");
  n.append(make(n, "duration", String(duration)));
  if (kid(like, "voice")) n.append(make(n, "voice", text(like, "voice")));
  n.append(make(n, "type", LENGTHS[type]));
  if (mod) n.append(mod.cloneNode(true));
  if (kid(like, "staff")) n.append(make(n, "staff", String(own)));
  // the beam it goes under: one that goes on past it, or that of a neighbor in the same beat
  const place = (x: Element | undefined) => (x ? beamGroup(p, x) : []);
  const [left, right] = [place(before), place(after)];
  if (before) chordOf(before).pop()!.after(n);
  else line[0].before(n);
  keepOthers(n.nextElementSibling, duration);
  tune(n);
  const time = timeAt(part, n);
  const beat = divisionsAt(part, n) * (time && time[1] === 8 && time[0] % 3 === 0 ? 1.5 : 4 / (time?.[1] ?? 4));
  const at = new Map(voice(measure, n).map((t) => [t.note, Math.floor(t.at / beat + 1e-6)]));
  const under = left.length && left === right ? left : [left, right].find((g) => g.length && (g.includes(before!) && g.includes(after!) ? true : g.some((x) => at.get(x) === at.get(n)))) ?? [];
  beamAgain(p, n, under.length ? [...under, n] : []);
  return tell(n, "");
}

// ---- bars ----

/** The length of a bar by its time signature, in quarter notes. */
const barLength = (part: Element, at: Element): number => {
  const time = timeAt(part, at);
  return time ? (time[0] * 4) / time[1] : 4;
};

/** Moves the numbers of the bars from `from` on, up to where they start again (the next piece in a book). */
function renumber(measures: Element[], from: number, by: number): void {
  let last = -Infinity;
  for (const m of measures.slice(from)) {
    const now = m.getAttribute("number") ?? "";
    if (!/^\d+$/.test(now) || Number(now) <= last) return;
    last = Number(now);
    m.setAttribute("number", String(last + by));
  }
}

/** Adds an empty bar before or after the note's bar, in every part. */
export function addBar(doc: Document, index: number, where: "before" | "after"): Done {
  const p = find(doc, index);
  const at = kids(p.part, "measure").indexOf(p.measure) + (where === "after" ? 1 : 0);
  const staff = staffOf(p.note);
  let first: Element | null = null;
  let number = "?";
  for (const part of kids(doc.documentElement, "part")) {
    const measures = kids(part, "measure");
    const beside = measures[where === "after" ? at - 1 : at];
    if (!beside) continue; // a part that ends sooner
    const bar = make(part, "measure");
    const long = whole(part, barLength(part, beside.lastElementChild ?? beside) * divisionsAt(part, beside.lastElementChild ?? beside));
    const staves = Math.max(1, ...measures.flatMap((m) => kids(m, "attributes")).map((a) => num(a, "staves")));
    for (let s = 1; s <= staves; s++) {
      if (s > 1) {
        const back = make(bar, "backup");
        back.append(make(back, "duration", String(long)));
        bar.append(back);
      }
      const n = make(bar, "note");
      const r = make(n, "rest");
      r.setAttribute("measure", "yes");
      const same = Array.from(part.getElementsByTagName("note")).find((x) => staffOf(x) === String(s));
      n.append(r, make(n, "duration", String(long)), make(n, "voice", (same && text(same, "voice")) || String(s)));
      if (staves > 1) n.append(make(n, "staff", String(s)));
      bar.append(n);
      if (part === p.part && String(s) === staff) first = n;
    }
    const old = Number(beside.getAttribute("number"));
    number = beside.getAttribute("number") ?? "";
    if (/^\d+$/.test(number)) {
      number = String(where === "after" ? old + 1 : old);
      if (measures[at] && Number(measures[at].getAttribute("number")) >= Number(number)) renumber(measures, at, 1);
    }
    bar.setAttribute("number", number);
    if (where === "after") {
      beside.after(bar);
      const end = kids(beside, "barline").find((b) => (b.getAttribute("location") ?? "right") === "right" && !kid(b, "ending"));
      if (at === measures.length && end) bar.append(end); // the double line at the end of the piece
    } else {
      beside.before(bar);
      // the clef, key and time of the first bar are now the new one's
      if (at === 0) for (const el of Array.from(beside.children).slice(0, Math.max(0, Array.from(beside.children).findIndex((c) => c.localName === "note")))) if (["print", "attributes"].includes(el.localName)) bar.insertBefore(el, kid(bar, "note"));
    }
  }
  return { said: `Empty measure ${number} added`, note: indexOf(doc, first!) };
}

const LINES = ["wedge", "octave-shift", "pedal", "dashes", "bracket"]; // marks that start in one place and stop in another

/** Takes the note's bar out, in every part. What holds from there on (key, clef, tempo, repeats) goes to its neighbors. */
export function deleteBar(doc: Document, index: number): Done {
  const p = find(doc, index);
  const at = kids(p.part, "measure").indexOf(p.measure);
  if (kids(p.part, "measure").length < 2) throw new Error("This is the only bar there is.");
  const number = p.measure.getAttribute("number") ?? "?";
  for (const part of kids(doc.documentElement, "part")) {
    const measures = kids(part, "measure");
    const bar = measures[at];
    if (!bar) continue;
    const [prev, next] = [measures[at - 1], measures[at + 1]];
    for (const base of kids(bar, "note").filter((n) => !isChord(n))) {
      const chord = chordOf(base);
      for (const n of chord) untie(part, n);
      passSpans({ note: base, measure: bar, part }, base);
      for (const n of chord) n.remove();
    }
    if (next) {
      const holds = new Map<string, Element>(); // the last of each kind given in the bar
      for (const a of kids(bar, "attributes")) for (const c of Array.from(a.children)) if (c.localName !== "measure-style") holds.set(`${c.localName} ${c.getAttribute("number") ?? ""}`, c);
      let first = Array.from(next.children).find((c) => c.localName !== "print") ?? null;
      if (holds.size) {
        let own = first?.localName === "attributes" ? first : null;
        if (!own) next.insertBefore((own = make(next, "attributes")), first);
        const order = ["divisions", "key", "time", "staves", "part-symbol", "instruments", "clef", "staff-details", "transpose"];
        for (const c of holds.values())
          if (!kids(own, c.localName).some((x) => (x.getAttribute("number") ?? "") === (c.getAttribute("number") ?? "")))
            own.insertBefore(c, Array.from(own.children).find((x) => order.indexOf(x.localName) > order.indexOf(c.localName)) ?? null);
        first = own.nextElementSibling;
      }
      const page = kid(bar, "print");
      if (page && !kid(next, "print")) next.prepend(page);
      const marks = kids(bar, "direction").flatMap((d) => kids(d, "direction-type").flatMap((t) => Array.from(t.children)).filter((m) => LINES.includes(m.localName)).map((m) => ({ d, m })));
      const stop = (m: Element) => m.getAttribute("type") === "stop";
      for (const { d, m } of marks) {
        const other = marks.some((o) => o.m.localName === m.localName && stop(o.m) !== stop(m) && (o.m.getAttribute("number") ?? "1") === (m.getAttribute("number") ?? "1"));
        if (other) continue; // all of it was in this bar
        if (!stop(m)) next.insertBefore(d, first);
        else if (prev) prev.append(d);
      }
      for (const d of kids(bar, "direction")) if (d.getElementsByTagName("metronome").length || kid(d, "sound")?.hasAttribute("tempo")) next.insertBefore(d, first);
    }
    for (const line of kids(bar, "barline")) {
      const side = line.getAttribute("location") ?? "right";
      const to = side === "left" ? next : side === "right" ? prev : null;
      if (!to || (!kid(line, "repeat") && !kid(line, "ending") && next)) continue;
      if (kids(to, "barline").some((b) => (b.getAttribute("location") ?? "right") === side)) continue;
      if (side === "right") to.append(line);
      else to.insertBefore(line, Array.from(to.children).find((c) => !["print"].includes(c.localName)) ?? null);
    }
    bar.remove();
    tidy(kids(part, "measure").flatMap((m) => kids(m, "note")));
    if (next && Number(next.getAttribute("number")) === Number(bar.getAttribute("number")) + 1) renumber(measures, at + 1, -1);
  }
  const left = kids(p.part, "measure");
  const beside = left[Math.min(at, left.length - 1)];
  return { said: `Measure ${number} taken out`, note: Math.max(0, indexOf(doc, kid(beside, "note")!)) };
}

// ---- telling about a note ----

export interface NoteInfo {
  bar: number; // which bar of the score, from 1
  title: string; // "Measure 12 · D♯3 · dotted eighth"
  rest: boolean;
  grace: boolean;
  type: string;
  dotted: boolean;
  alter: number;
  /** How many beats the note's voice has in the bar, and how many the time signature wants. Null with no time signature. */
  beats: { has: number; wants: number } | null;
}

export function noteInfo(doc: Document, index: number): NoteInfo {
  const p = find(doc, index);
  const { note, measure, part } = p;
  const time = timeAt(part, note);
  const line = voice(measure, note);
  const last = line[line.length - 1];
  const has = last ? ((last.at + num(last.note, "duration")) / divisionsAt(part, note)) * ((time?.[1] ?? 4) / 4) : 0;
  const rest = isRest(note);
  return {
    bar: kids(part, "measure").indexOf(measure) + 1,
    title: `Measure ${measure.getAttribute("number") ?? "?"} · ${rest ? "" : `${nameOf(note)} · `}${lengthName(note)}${rest ? " rest" : isGrace(note) ? " grace note" : ""}`,
    rest,
    grace: isGrace(note),
    type: text(note, "type"),
    dotted: kids(note, "dot").length > 0,
    alter: alterOf(note),
    beats: time ? { has: Math.round(has * 1000) / 1000, wants: time[0] } : null,
  };
}

export const noteCount = (doc: Document): number => doc.getElementsByTagName("note").length;

/** The first note of a bar (from 0) of the part that `like` is in, or of the first part. Null when it has none. */
export function firstNoteOf(doc: Document, bar: number, like: number | null): number | null {
  const part = (like === null ? null : doc.getElementsByTagName("note")[like]?.parentElement?.parentElement) ?? kid(doc.documentElement, "part");
  const note = part && kids(part, "measure")[bar] && kid(kids(part, "measure")[bar], "note");
  return note ? indexOf(doc, note) : null;
}
