/** The notes of a MusicXML score as they would be printed: which line or space, and in what order (see place-notes.ts). */

/** One note head. */
export interface Head {
  staff: number; // counted from the top of the score, from 0
  step: number; // lines and spaces above the staff's bottom line
  hollow: boolean; // a half note or longer
  sign: string; // the accidental the file prints before it, or ""
}

/** Everything that starts at the same moment in a bar. No heads: only rests do. */
export interface Onset {
  heads: Head[];
  room: number; // how much width it takes, in no particular unit
  small: boolean; // grace notes
}

export interface BarNotes {
  bars: Onset[][];
  staves: number;
}

const SIGNS: Record<string, string> = { sharp: "♯", flat: "♭", natural: "♮", "double-sharp": "𝄪", "sharp-sharp": "♯♯", "flat-flat": "♭♭" };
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

/** With a breath between parts, so reading a full score doesn't hold up a tap. */
export async function scoreNotes(doc: Document): Promise<BarNotes> {
  const bars: Map<number, Onset>[] = []; // by when in the bar they start; parts that play together share one
  let staves = 0;
  for (const part of kids(doc.documentElement, "part")) {
    if (staves) await new Promise((r) => setTimeout(r, 0));
    const measures = kids(part, "measure");
    const mine = Math.max(1, ...measures.flatMap((m) => kids(m, "attributes")).map((a) => num(a, "staves", 1)));
    const bottoms = Array<number>(mine).fill(bottomLine(part)); // no clef given yet: a treble one
    let divisions = 1;
    measures.forEach((m, b) => {
      const at = (bars[b] ??= new Map());
      // a clef in the middle of a bar counts from where it stands, also for a voice that is written after it
      const clefs: { at: number; staff: number; bottom: number }[] = bottoms.map((bottom, staff) => ({ at: -1, staff, bottom }));
      let pos = 0;
      let last: Onset | null = null;
      let grace = 0;
      let began = 0; // when the last note that isn't added to a chord started
      for (const el of Array.from(m.children)) {
        const dur = num(el, "duration", 0) / divisions;
        if (el.localName === "attributes") {
          divisions = num(el, "divisions", divisions) || 1;
          for (const c of kids(el, "clef")) {
            const staff = (parseInt(c.getAttribute("number") ?? "1", 10) || 1) - 1;
            bottoms[staff] = bottomLine(c);
            clefs.push({ at: pos > 0 ? pos : -1, staff, bottom: bottoms[staff] });
          }
        } else if (el.localName === "backup") pos -= dur;
        else if (el.localName === "forward") pos += dur;
        else if (el.localName === "note") {
          const small = kids(el, "grace").length > 0;
          if (!kids(el, "chord").length || !last) {
            grace = small ? grace + 1 : 0;
            const key = Math.round(pos * 9600) - (small ? 100 - Math.min(99, grace) : 0); // grace notes come just before the beat
            last = at.get(key) ?? { heads: [], room: Infinity, small };
            last.room = Math.min(last.room, small ? 0.6 : Math.min(2.6, Math.max(0.7, Math.sqrt(Math.max(dur, 0.06) * 2))));
            at.set(key, last);
            began = pos;
            if (!small) pos += dur;
          }
          const pitch = kids(el, "pitch")[0] ?? kids(el, "unpitched")[0];
          if (!pitch || el.getAttribute("print-object") === "no") continue;
          const k = Math.max(0, Math.min(mine - 1, num(el, "staff", 1) - 1));
          const letter = "CDEFGAB".indexOf((text(pitch, "step") || text(pitch, "display-step")).toUpperCase());
          if (letter < 0) continue;
          const note = letter + 7 * num(pitch, "octave", num(pitch, "display-octave", 4));
          const start = kids(el, "chord").length ? began : pos - (small ? 0 : dur);
          const bottom = clefs.reduce((b, c) => (c.staff === k && c.at <= start + 1e-6 && c.at >= b.at ? c : b), clefs[k]).bottom;
          last.heads.push({ staff: staves + k, step: note - bottom, hollow: /^(half|whole|breve|long)$/.test(text(el, "type")), sign: SIGNS[text(el, "accidental")] ?? "" });
        }
      }
    });
    staves += mine;
  }
  return { bars: bars.map((b) => [...b].sort((p, q) => p[0] - q[0]).map(([, o]) => o)), staves };
}
