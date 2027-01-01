/**
 * A score holding several movements, each with its bars numbered from 1 again (a whole suite in one file): where each
 * starts and what it's called, so that a bar can be named "Courante m. 3" when "3" alone could be any of them.
 */
export interface Movement {
  name: string;
  start: number; // index of its first measure
}

const kids = (e: Element, name: string): Element[] => Array.from(e.children).filter((c) => c.localName === name);

/** The title over a bar, in any part: words that start like one ("Menuet II", not "cresc."), bold ones first. */
function titleOf(bars: Element[]): string | null {
  const words = bars.flatMap((m) => kids(m, "direction").flatMap((d) => Array.from(d.getElementsByTagName("words")))).filter((w) => !w.getAttribute("id")?.startsWith("lento-check"));
  words.sort((a, b) => +(b.getAttribute("font-weight") === "bold") - +(a.getAttribute("font-weight") === "bold"));
  for (const w of words) {
    const t = (w.textContent ?? "").trim().split("\n")[0].replace(/\p{Co}/gu, "").replace(/\s+/g, " ").replace(/[\s.:,]+$/, "");
    if (/^[\p{Lu}\d].*\p{L}{2}/u.test(t)) return t.length > 28 ? `${t.slice(0, 27).trim()}…` : t;
  }
  return null;
}

/**
 * The movements of a score whose bar numbers start again, or none. `numbers` are the bars' numbers as printed; one that
 * isn't a plain number ("X1", the second half of a bar split by a repeat) says nothing. Between those starts, a new
 * title and time signature after a final bar line is a movement too: a Menuet II often counts on from Menuet I.
 */
export function findMovements(numbers: string[], doc: Document): Movement[] {
  const plain = numbers.map((n, i) => ({ n: /^\d+$/.test(n) ? +n : NaN, i })).filter((x) => !Number.isNaN(x.n));
  const starts = plain.filter(({ n }, k) => k > 0 && n <= 1 && plain[k - 1].n > 1 && (plain[k + 1]?.n ?? n + 1) === n + 1).map((x) => x.i);
  if (!starts.length) return [];
  const parts = kids(doc.documentElement, "part").map((p) => kids(p, "measure"));
  const at = (i: number): Element[] => parts.map((ms) => ms[i]).filter(Boolean);
  const all = new Set([0, ...starts]);
  const first = parts[0] ?? [];
  for (let i = 1; i < first.length; i++)
    if (!all.has(i) && kids(first[i], "attributes").some((a) => kids(a, "time").length) && kids(first[i - 1], "barline").some((b) => kids(b, "bar-style")[0]?.textContent?.trim() === "light-heavy") && titleOf(at(i))) all.add(i);
  const used = new Map<string, number>();
  return [...all].sort((a, b) => a - b).map((start, k) => {
    const title = titleOf(at(start)) ?? `Movement ${k + 1}`;
    const times = (used.get(title) ?? 0) + 1;
    used.set(title, times);
    return { name: times > 1 ? `${title} (${times})` : title, start };
  });
}

/** Which movement a measure is in: its place in the list, or -1 when there are none. */
export const movementAt = (list: Movement[], measure: number): number => list.findLastIndex((m) => m.start <= measure);

/** The bars' names: with the movement when there are several, else just the number. */
export const barNames = (numbers: string[], list: Movement[]): string[] => (list.length ? numbers.map((n, i) => `${list[movementAt(list, i)].name} m. ${n}`) : numbers);

/** "m. 3–8", or "Courante m. 3–8": two bars' names, the movement said once when it's the same. */
export function shortRange(from: string, to: string): string {
  const cut = from.lastIndexOf(" m. ") + 4;
  if (cut < 4) return `m. ${from}–${to}`;
  return `${from}–${to.startsWith(from.slice(0, cut)) ? to.slice(cut) : to}`;
}
