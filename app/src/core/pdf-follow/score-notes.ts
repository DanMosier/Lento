/** What a MusicXML score would print: its notes, on which line or space and in what order, and the signs that go with them (see place-notes.ts and draw-notes.ts). */
/** One note head. */
export interface Head {
  staff: number; // counted from the top of the score, from 0
  step: number; // lines and spaces above the staff's bottom line
  hollow: boolean; // a half note or longer
  sign: string; // the accidental before it (a name in glyphs.ts), or ""
  chord: Chord;
  note: number; // which <note> of the file it is, counted from 0
}

/** The notes of one voice that share a stem. */
export interface Chord {
  staff: number;
  voice: string;
  stem: "up" | "down" | "none" | ""; // "": the file doesn't say
  flags: number; // 1 for an eighth note, 2 for a sixteenth
  dots: number;
  beams: string[]; // what each beam does here, from the outer one in: begin, continue, end, or a hook. None: flags
}

export interface Rest {
  staff: number;
  glyph: string;
  dots: number;
  step: number | null; // the staff step the file puts it on
  whole: boolean; // the whole bar: printed in the middle of it
  note: number; // as for a head
}

/** A slur or tie. */
export interface Arc {
  tie: boolean;
  from: Head;
  to: Head;
  bars: [from: number, to: number];
  above: boolean | null; // null: the file doesn't say
}

/** A clef: the letter it's named by, and the step it stands on. */
export interface Clef {
  staff: number;
  glyph: string;
  step: number;
}

/** What stands at the start of a staff, in one bar. */
export interface Signs {
  clef: Clef;
  bottom: number; // the note on the bottom line, counted as letters from C0
  fifths: number;
  newKey: boolean;
  time: string[] | null; // beats over beat type, or one sign; only where it is given
}

/** Everything that starts at the same moment in a bar. No heads: only rests do. */
export interface Onset {
  heads: Head[];
  rests: Rest[];
  clefs: Clef[]; // changes just before it
  room: number; // how much width it takes, in no particular unit
  small: boolean; // grace notes
}

export interface BarNotes {
  bars: Onset[][];
  arcs: Arc[];
  signs: Signs[][]; // by bar, then staff
  staves: number;
}

const SIGNS: Record<string, string> = { sharp: "sharp", flat: "flat", natural: "natural", "double-sharp": "sharp2", "sharp-sharp": "sharp2", "flat-flat": "flat2", "natural-sharp": "sharp", "natural-flat": "flat" };
const BY_ALTER: Record<string, string> = { "-2": "flat2", "-1": "flat", "0": "natural", "1": "sharp", "2": "sharp2" };
const TYPES = ["whole", "half", "quarter", "eighth", "16th", "32nd"];
const CLEFS: Record<string, [note: number, line: number]> = { G: [32, 2], F: [24, 4], C: [28, 3], percussion: [34, 3] }; // the note on the clef's own line, counted as letters from C0

const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter((c) => c.localName === tag);
const text = (el: Element | undefined, tag: string): string => (el && kids(el, tag)[0]?.textContent?.trim()) || "";
const num = (el: Element | undefined, tag: string, other: number): number => {
  const v = parseFloat(text(el, tag));
  return Number.isFinite(v) ? v : other;
};

/** Which note, counted as letters from C0, sits on the staff's bottom line under a clef. */
function bottomLine(clef: Element): number {
  const [note, line] = CLEFS[text(clef, "sign")] ?? CLEFS.G;
  return note + 7 * num(clef, "clef-octave-change", 0) - 2 * (num(clef, "line", line) - 1);
}

/** Whether a slur or tie goes over the notes, where the file says. */
function side(el: Element): boolean | null {
  const how = el.getAttribute("placement") ?? el.getAttribute("orientation") ?? "";
  return how === "above" || how === "over" ? true : how === "below" || how === "under" ? false : null;
}

/** How a key alters a letter (0 for C): 1 sharp, -1 flat. */
function inKey(fifths: number, letter: number): number {
  const sharp = "FCGDAEB".indexOf("CDEFGAB"[letter]);
  return sharp < fifths ? 1 : 6 - sharp < -fifths ? -1 : 0;
}

/** What the n-th beam of a note does, by how many its neighbors in the group have. */
export const beamPart = (before: number, after: number, n: number): string => (before > n ? (after > n ? "continue" : "end") : after > n ? "begin" : before ? "backward hook" : "forward hook");

/** For a file without beams: joins the short notes of a voice that fall in the same beat. */
function joinBeams(notes: { chord: Chord; at: number; dur: number }[], beat: number): void {
  let run: typeof notes = [];
  const close = () => {
    if (run.length > 1)
      run.forEach(({ chord }, i) => {
        const [before, after] = [run[i - 1]?.chord.flags ?? 0, run[i + 1]?.chord.flags ?? 0];
        chord.beams = Array.from({ length: chord.flags }, (_, n) => beamPart(before, after, n));
      });
    run = [];
  };
  for (const n of notes) {
    const last = run[run.length - 1];
    if (last && (last.chord.voice !== n.chord.voice || Math.abs(last.at + last.dur - n.at) > 1e-3 || Math.floor(last.at / beat + 1e-3) !== Math.floor(n.at / beat + 1e-3))) close();
    if (n.chord.flags) run.push(n);
    else close();
  }
  close();
}

/** With a breath between parts, so reading a full score doesn't hold up a tap. */
export async function scoreNotes(doc: Document): Promise<BarNotes> {
  const arcs: Arc[] = [];
  const signs: Signs[][] = [];
  const bars: Map<number, Onset>[] = []; // by when in the bar they start; parts that play together share one
  let staves = 0;
  let nth = -1;
  for (const part of kids(doc.documentElement, "part")) {
    if (staves) await new Promise((r) => setTimeout(r, 0));
    const measures = kids(part, "measure");
    const mine = Math.max(1, ...measures.flatMap((m) => kids(m, "attributes")).map((a) => num(a, "staves", 1)));
    const bottoms = Array<number>(mine).fill(bottomLine(part)); // no clef given yet: a treble one
    const clefNow = Array.from({ length: mine }, (_, k): Clef => ({ staff: staves + k, glyph: "G", step: 2 }));
    let changed: Clef[] = [];
    const fifths = Array<number>(mine).fill(0);
    const beamed = part.getElementsByTagName("beam").length > 0;
    const open = new Map<string, { from: Head; bar: number; above: boolean | null }>(); // slurs and ties that haven't ended yet
    let divisions = 1;
    let beat = 1; // how much music one beam may join, in quarter notes
    measures.forEach((m, b) => {
      const at = (bars[b] ??= new Map());
      // a clef in the middle of a bar counts from where it stands, also for a voice that is written after it
      const clefs: { at: number; staff: number; bottom: number; clef: Clef }[] = bottoms.map((bottom, staff) => ({ at: -1, staff, bottom, clef: clefNow[staff] }));
      let pos = 0;
      let last: Onset | null = null;
      let chord: Chord | null = null;
      let time: string[] | null = null;
      let newKey = false;
      const altered = new Map<string, number>(); // by staff and note, from an earlier sign in the bar
      const unbeamed: { chord: Chord; at: number; dur: number }[] = [];
      let grace = 0;
      let began = 0; // when the last note that isn't added to a chord started
      for (const el of Array.from(m.children)) {
        const dur = num(el, "duration", 0) / divisions;
        if (el.localName === "attributes") {
          divisions = num(el, "divisions", divisions) || 1;
          for (const c of kids(el, "clef")) {
            const staff = (parseInt(c.getAttribute("number") ?? "1", 10) || 1) - 1;
            if (!(staff < mine)) continue;
            bottoms[staff] = bottomLine(c);
            const sign = text(c, "sign");
            clefNow[staff] = { staff: staves + staff, glyph: /^[GFC]$/.test(sign) ? sign : "", step: 2 * (num(c, "line", CLEFS[sign]?.[1] ?? 2) - 1) };
            clefs.push({ at: pos > 0 ? pos : -1, staff, bottom: bottoms[staff], clef: clefNow[staff] });
            if (b || pos > 0) changed.push(clefNow[staff]);
          }
          for (const k of kids(el, "key")) {
            const only = parseInt(k.getAttribute("number") ?? "", 10);
            for (let s = 0; s < mine; s++) if (!only || only === s + 1) fifths[s] = Math.max(-7, Math.min(7, num(k, "fifths", 0)));
            newKey = true;
          }
          const t = kids(el, "time")[0];
          if (t && text(t, "beats")) {
            const [top, under] = [text(t, "beats"), text(t, "beat-type")];
            beat = under === "8" && parseInt(top, 10) % 3 === 0 ? 1.5 : 4 / (parseInt(under, 10) || 4);
            const sign = t.getAttribute("symbol") ?? "";
            if (t.getAttribute("print-object") !== "no") time = sign === "common" || sign === "cut" ? [sign] : [top, under];
          }
        } else if (el.localName === "backup") pos -= dur;
        else if (el.localName === "forward") pos += dur;
        else if (el.localName === "note") {
          nth++;
          const small = kids(el, "grace").length > 0;
          if (!kids(el, "chord").length || !last) {
            grace = small ? grace + 1 : 0;
            const key = Math.round(pos * 9600) - (small ? 100 - Math.min(99, grace) : 0); // grace notes come just before the beat
            last = at.get(key) ?? { heads: [], rests: [], clefs: [], room: Infinity, small };
            last.room = Math.min(last.room, small ? 0.6 : Math.min(2.6, Math.max(0.7, Math.sqrt(Math.max(dur, 0.06) * 2))));
            at.set(key, last);
            last.clefs.push(...changed);
            changed = [];
            began = pos;
            chord = null;
            if (!small) pos += dur;
          }
          const pitch = kids(el, "pitch")[0] ?? kids(el, "unpitched")[0];
          const k = Math.max(0, Math.min(mine - 1, num(el, "staff", 1) - 1));
          const type = text(el, "type");
          const dots = kids(el, "dot").length;
          const rest = kids(el, "rest")[0];
          if (rest && el.getAttribute("print-object") !== "no") {
            const letter = "CDEFGAB".indexOf(text(rest, "display-step"));
            const whole = rest.getAttribute("measure") === "yes" || (!type && pos - began >= 2);
            const size = whole ? 0 : Math.max(0, type ? TYPES.indexOf(type) : 2 - Math.round(Math.log2(Math.max(dur, 0.125))));
            last.rests.push({ staff: staves + k, glyph: `rest${2 ** Math.min(5, size)}`, dots, step: letter < 0 ? null : letter + 7 * num(rest, "display-octave", 4) - bottoms[k], whole, note: nth });
          }
          if (!pitch || el.getAttribute("print-object") === "no") continue;
          const letter = "CDEFGAB".indexOf((text(pitch, "step") || text(pitch, "display-step")).toUpperCase());
          if (letter < 0) continue;
          const note = letter + 7 * num(pitch, "octave", num(pitch, "display-octave", 4));
          const start = kids(el, "chord").length ? began : pos - (small ? 0 : dur);
          const bottom = clefs.reduce((b, c) => (c.staff === k && c.at <= start + 1e-6 && c.at >= b.at ? c : b), clefs[k]).bottom;
          if (chord?.staff !== staves + k) {
            const stem = text(el, "stem");
            const flags = Math.min(3, Math.max(0, TYPES.indexOf(type) - 2, type === "64th" ? 3 : 0));
            chord = { staff: staves + k, voice: `${staves}/${text(el, "voice")}`, stem: /^(whole|breve|long)$/.test(type) ? "none" : stem === "up" || stem === "down" || stem === "none" ? stem : "", flags, dots, beams: kids(el, "beam").map((b) => b.textContent?.trim() ?? "") };
            if (!beamed && !small) unbeamed.push({ chord, at: start, dur });
          }
          const tied = new Set([...kids(el, "tie"), ...kids(el, "notations").flatMap((x) => kids(x, "tied"))].map((t) => t.getAttribute("type")));
          const alter = Math.round(num(pitch, "alter", 0));
          const where = `${k}/${note}`;
          const was = altered.get(where) ?? inKey(fifths[k], letter);
          const sign = SIGNS[text(el, "accidental")] ?? (pitch.localName === "pitch" && alter !== was && !tied.has("stop") ? (BY_ALTER[alter] ?? "") : "");
          if (sign || !tied.has("stop")) altered.set(where, alter);
          const head: Head = { staff: staves + k, step: note - bottom, hollow: /^(half|whole|breve|long)$/.test(type), sign, chord, note: nth };
          last.heads.push(head);
          // ends before starts: a note can end one slur and start the next
          const ends = kids(el, "notations").flatMap((x) => kids(x, "slur")).map((s) => ({ key: `slur ${s.getAttribute("number") ?? 1}`, type: s.getAttribute("type"), above: side(s) }));
          for (const t of ["stop", "start"]) {
            const mark = kids(el, "notations").flatMap((x) => kids(x, "tied")).find((x) => x.getAttribute("type") === t);
            if (tied.has(t)) ends.push({ key: `tie ${where}`, type: t, above: mark ? side(mark) : null });
          }
          for (const e of [...ends].sort((p, q) => +(p.type === "start") - +(q.type === "start"))) {
            const from = open.get(e.key);
            if (e.type === "start") open.set(e.key, { from: head, bar: b, above: e.above });
            else if (e.type === "stop" && from) {
              open.delete(e.key);
              arcs.push({ tie: e.key.startsWith("tie"), from: from.from, to: head, bars: [from.bar, b], above: from.above ?? e.above });
            }
          }
        }
      }
      joinBeams(unbeamed, beat);
      const now = (signs[b] ??= []);
      for (let k = 0; k < mine; k++) {
        const first = clefs.filter((c) => c.staff === k && c.at < 0).pop()!; // the one the bar starts with
        now[staves + k] = { clef: first.clef, bottom: first.bottom, fifths: fifths[k], newKey, time };
      }
    });
    staves += mine;
  }
  return { bars: bars.map((b) => [...b].sort((p, q) => p[0] - q[0]).map(([, o]) => o)), arcs, signs, staves };
}
