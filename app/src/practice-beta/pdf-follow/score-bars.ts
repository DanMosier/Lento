/** What matching needs to know about each bar of a MusicXML score (see match.ts). */
import type { Bar } from "./match";

const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter((c) => c.localName === tag);
const text = (el: Element, tag: string): string => kids(el, tag)[0]?.textContent?.trim() ?? "";

/**
 * The bars of one part (`partId`), or, with no part given, of the whole score: each bar then needs the room of its
 * busiest part, as on a page that shows them all.
 */
export function scoreBars(doc: Document, partId?: string): Bar[] {
  const root = doc.documentElement;
  const parts = kids(root, "part");
  const mine = partId === undefined ? parts : parts.filter((p) => p.getAttribute("id") === partId);
  const lists = (mine.length ? mine : parts.slice(0, 1)).map(partBars);
  const n = Math.max(0, ...lists.map((l) => l.length));
  const first = parts.map((p) => kids(p, "measure"));
  return Array.from({ length: n }, (_, i) => ({
    weight: Math.max(2, ...lists.map((l) => l[i]?.weight ?? 2)),
    rest: lists.every((l) => l[i]?.rest ?? true),
    newLine: i === 0 || first.some((m) => m[i] && kids(m[i], "print").some((p) => p.getAttribute("new-system") === "yes" || p.getAttribute("new-page") === "yes")),
  }));
}

function partBars(part: Element): Omit<Bar, "newLine">[] {
  let divisions = 1;
  return kids(part, "measure").map((m) => {
    const onsets = new Map<number, number>(); // where a note or rest starts -> the shortest one there, in quarters
    let pos = 0;
    let sounding = false;
    let extra = 0;
    for (const el of Array.from(m.children)) {
      const dur = parseFloat(text(el, "duration")) / divisions || 0;
      if (el.localName === "attributes") {
        const d = parseFloat(text(el, "divisions"));
        if (d > 0) divisions = d;
        if (kids(el, "key").length || kids(el, "time").length || kids(el, "clef").length) extra += 0.8;
      } else if (el.localName === "backup") pos -= dur;
      else if (el.localName === "forward") pos += dur;
      else if (el.localName === "note") {
        if (!kids(el, "rest").length) sounding = true;
        if (kids(el, "grace").length) {
          extra += 0.6;
          continue;
        }
        if (kids(el, "accidental").length) extra += 0.25;
        if (kids(el, "chord").length) continue;
        const at = Math.round(pos * 960);
        onsets.set(at, Math.min(onsets.get(at) ?? Infinity, dur));
        pos += dur;
      }
    }
    // engravers give a note twice as long about 1.4 times the room
    let weight = 0.8 + extra;
    for (const d of onsets.values()) weight += Math.min(2.6, Math.max(0.7, Math.sqrt(Math.max(d, 0.06) * 2)));
    return { weight: sounding ? Math.max(1.8, weight) : 2.4, rest: !sounding };
  });
}
