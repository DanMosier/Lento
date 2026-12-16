/**
 * Splitting a MusicXML of several pieces (a whole book converted at once) at chosen bars. Pure functions on the
 * score's DOM, tested on their own (test/split-xml.test.ts); the window is xml-ui.ts.
 *
 * Each new piece gets the bars of its range in every part, and starts with what was in force at its first bar:
 * divisions, key, time signature, clefs, staves and transposition (in each part), and the tempo. Ties, slurs, hairpins,
 * octave lines, pedal marks and first/second endings that cross a cut are closed off at the cut, so no piece starts
 * or ends halfway through one. A cut inside a repeated section is reported (cutAdvice), and a repeat sign left with
 * no partner is taken out so playback doesn't jump. Bars are numbered again from 1 (0 for a pickup bar) in each piece.
 */

/** What a bar looks like, for choosing cuts: read from the first part (landmarks from any part). */
export interface Bar {
  index: number; // 0-based place in the score
  number: string; // as printed (the measure's number attribute)
  implicit: boolean; // a pickup or a half bar that doesn't count
  finalBar: boolean; // ends with a final bar line (light-heavy), not a repeat
  doubleBar: boolean; // ends with a double bar line (light-light, or heavy-light...)
  keyChange: boolean; // a new key signature at its start
  timeChange: boolean;
  tempo?: number; // a tempo set in this bar (quarter notes a minute)
  words?: string; // the first words written over it ("Allegro", "No. 2")
  repeatStart: boolean;
  repeatEnd: boolean;
}

const kids = (e: Element, name?: string): Element[] => Array.from(e.children).filter((c) => !name || c.localName === name);
const kid = (e: Element, name: string): Element | undefined => kids(e, name)[0];
const parts = (doc: Document): Element[] => kids(doc.documentElement, "part");
const measures = (part: Element): Element[] => kids(part, "measure");

export function parseXml(xml: string): Document {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length || doc.documentElement.localName !== "score-partwise")
    throw new Error(doc.documentElement?.localName === "score-timewise" ? "this MusicXML is written bar by bar (timewise), which isn't supported" : "it isn't valid MusicXML");
  if (!parts(doc).length) throw new Error("the MusicXML has no parts");
  return doc;
}

/** The bars of the score, with what helps find where pieces start. */
export function readBars(doc: Document): Bar[] {
  const all = parts(doc).map(measures);
  const first = all[0];
  return first.map((m, index) => {
    const here = all.map((ms) => ms[index]).filter((x): x is Element => !!x);
    const styles = here.flatMap((x) => kids(x, "barline").filter((b) => (b.getAttribute("location") ?? "right") === "right"));
    const style = (b: Element) => kid(b, "bar-style")?.textContent?.trim() ?? "";
    const repeatEnd = here.some((x) => kids(x, "barline").some((b) => kid(b, "repeat")?.getAttribute("direction") === "backward"));
    const repeatStart = here.some((x) => kids(x, "barline").some((b) => kid(b, "repeat")?.getAttribute("direction") === "forward"));
    const attrs = here.flatMap((x) => kids(x, "attributes"));
    const words = here
      .flatMap((x) => kids(x, "direction"))
      .flatMap((d) => kids(d, "direction-type").flatMap((t) => kids(t, "words")))
      .map((w) => (w.textContent ?? "").replace(/\s+/g, " ").trim())
      .find(Boolean);
    const tempo = here
      .flatMap((x) => Array.from(x.getElementsByTagName("sound")))
      .map((s) => Number(s.getAttribute("tempo")))
      .find((t) => t > 0);
    return {
      index,
      number: m.getAttribute("number") ?? String(index + 1),
      implicit: m.getAttribute("implicit") === "yes",
      finalBar: !repeatEnd && styles.some((b) => style(b) === "light-heavy"),
      doubleBar: styles.some((b) => ["light-light", "heavy-light", "heavy-heavy", "light-heavy"].includes(style(b))),
      keyChange: index > 0 && attrs.some((a) => !!kid(a, "key")),
      timeChange: index > 0 && attrs.some((a) => !!kid(a, "time")),
      ...(tempo ? { tempo } : {}),
      ...(words ? { words: words.slice(0, 60) } : {}),
      repeatStart,
      repeatEnd,
    };
  });
}

/**
 * Whether bars are named by their printed numbers: when every bar has its own (as most scores do). A book converted
 * at once often numbers each piece from 1 again; then bars are counted from the start of the file instead.
 */
export function printedNumbers(bars: Bar[]): boolean {
  const seen = new Set<string>();
  for (const b of bars) {
    if (!b.number || seen.has(b.number)) return false;
    seen.add(b.number);
  }
  return true;
}

/** How a bar is named to you: its printed number, or its place in the file (from 1) when numbers repeat. */
export const barName = (bars: Bar[], index: number, printed = printedNumbers(bars)): string => (printed ? bars[index]?.number ?? String(index + 1) : String(index + 1));

/**
 * The bars typed in ("48, 112" or "48 112"), as places in the score where a piece starts, in order, without the first
 * bar (that always starts one). Unknown bars are given back in `unknown`.
 */
export function parseCuts(text: string, bars: Bar[]): { cuts: number[]; unknown: string[] } {
  const printed = printedNumbers(bars);
  const byName = new Map(bars.map((b) => [barName(bars, b.index, printed), b.index]));
  const cuts = new Set<number>();
  const unknown: string[] = [];
  for (const t of text.split(/[\s,;]+/).filter(Boolean)) {
    const i = byName.get(t.replace(/^(bar|m\.?)/i, ""));
    if (i === undefined) unknown.push(t);
    else if (i > 0) cuts.add(i);
  }
  return { cuts: [...cuts].sort((a, b) => a - b), unknown };
}

/** The bars that start each piece, written out again ("48, 112"). */
export const cutsText = (cuts: number[], bars: Bar[]): string => {
  const printed = printedNumbers(bars);
  return cuts.map((i) => barName(bars, i, printed)).join(", ");
};

export interface XmlCut {
  at: number; // the bar that starts the new piece (its index)
  why: string;
  title?: string; // words over its first bar, which may name it
}

/**
 * Where new pieces seem to start: after a final bar line, where numbering starts again from 1, or after a double bar
 * line that brings a new key, time signature or tempo.
 */
export function suggestXmlCuts(bars: Bar[]): XmlCut[] {
  const out: XmlCut[] = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    const prev = bars[i - 1];
    const n = Number(b.number);
    const restart = (n === 1 || (n === 0 && b.implicit)) && Number(prev.number) > 1;
    const change = [b.keyChange && "new key", b.timeChange && "new time signature", b.tempo !== undefined && "new tempo"].filter(Boolean).join(", ");
    let why = "";
    if (prev.finalBar) why = "final bar line before it";
    else if (restart) why = "bar numbers start again from 1";
    else if (prev.doubleBar && change && !prev.repeatEnd) why = `double bar line, then ${change}`;
    if (!why || i === bars.length - 1) continue; // never a one-bar piece made of the last bar
    out.push({ at: i, why, ...(b.words ? { title: b.words } : {}) });
  }
  return out;
}

/** Warnings about a cut: inside a repeat, or between first and second endings. */
export function cutAdvice(bars: Bar[], at: number): string | null {
  let open = -1;
  for (let i = 0; i < at; i++) {
    if (bars[i].repeatStart) open = i;
    if (bars[i].repeatEnd) open = -1;
  }
  const printed = printedNumbers(bars);
  if (open < 0) {
    // a repeat back to the start of the score (no start sign) that ends after the cut
    const end = bars.findIndex((b, i) => i >= at && b.repeatEnd);
    const start = bars.findIndex((b, i) => i >= at && b.repeatStart);
    if (end >= 0 && (start < 0 || start > end) && !bars.slice(0, at).some((b) => b.repeatEnd))
      return `inside the repeat that ends at bar ${barName(bars, end, printed)}: it would repeat from the cut instead`;
    return null;
  }
  const end = bars.findIndex((b, i) => i >= at && b.repeatEnd);
  return end >= 0 ? `inside the repeat of bars ${barName(bars, open, printed)}–${barName(bars, end, printed)}: each piece gets only its part of it` : null;
}

// ---- making the pieces ----

/** The order of an <attributes> element's children (MusicXML 4). */
const ATTR_ORDER = ["footnote", "level", "divisions", "key", "time", "staves", "part-symbol", "instruments", "clef", "staff-details", "transpose", "for-part", "directive", "measure-style"];
/** Kept one per number (staff), the rest one each. */
const BY_NUMBER = new Set(["key", "time", "clef", "staff-details", "transpose"]);
const CARRIED = ["divisions", "key", "time", "staves", "part-symbol", "instruments", "clef", "staff-details", "transpose"];

type State = Map<string, Element>; // "clef#2" -> the last <clef number="2">

function remember(state: State, attrs: Element): void {
  for (const c of kids(attrs)) {
    if (!CARRIED.includes(c.localName)) continue;
    state.set(BY_NUMBER.has(c.localName) ? `${c.localName}#${c.getAttribute("number") ?? ""}` : c.localName, c);
  }
}

/** What was in force at the start of bar `at` of a part. */
function stateAt(ms: Element[], at: number): State {
  const state: State = new Map();
  for (let i = 0; i < at && i < ms.length; i++) for (const a of kids(ms[i], "attributes")) remember(state, a);
  return state;
}

/** Puts what was in force into the first bar's attributes, where that bar doesn't set it itself. */
function carryInto(m: Element, state: State): void {
  if (!state.size) return;
  const doc = m.ownerDocument;
  // the bar's own attributes before its first note, if it has them; else new ones at its start
  let attrs: Element | undefined;
  for (const c of kids(m)) {
    if (["note", "backup", "forward"].includes(c.localName)) break;
    if (c.localName === "attributes") {
      attrs = c;
      break;
    }
  }
  if (!attrs) {
    attrs = doc.createElementNS(m.namespaceURI, "attributes");
    const after = kids(m).filter((c) => c.localName === "print").pop();
    if (after) after.after(attrs);
    else m.prepend(attrs);
  }
  const own: State = new Map();
  remember(own, attrs);
  const kinds = new Set([...own.keys()].map((k) => k.split("#")[0]));
  // a key (or time) in the bar replaces every one before it: one for all staves and one per staff don't mix
  const add = [...state].filter(([k]) => !own.has(k) && !((k.startsWith("key#") || k.startsWith("time#")) && kinds.has(k.split("#")[0])));
  if (!add.length) return;
  for (const [, e] of add) attrs.append(e.cloneNode(true));
  // back into the schema's order (numbered ones by staff)
  const rank = (e: Element) => ATTR_ORDER.indexOf(e.localName) * 100 + (Number(e.getAttribute("number")) || 0);
  const sorted = kids(attrs).sort((a, b) => rank(a) - rank(b));
  attrs.replaceChildren(...sorted);
}

/** The last tempo set before bar `at` (in any part): the direction (or bare <sound>) that set it. */
function tempoAt(all: Element[][], at: number): Element | null {
  for (let i = at - 1; i >= 0; i--) {
    for (const ms of all) {
      const m = ms[i];
      if (!m) continue;
      const found = [...kids(m, "direction"), ...kids(m, "sound")].filter((e) =>
        e.localName === "sound" ? Number(e.getAttribute("tempo")) > 0 : kids(e, "sound").some((s) => Number(s.getAttribute("tempo")) > 0),
      );
      if (found.length) return found[found.length - 1];
    }
  }
  return null;
}

const setsTempo = (m: Element) => Array.from(m.getElementsByTagName("sound")).some((s) => Number(s.getAttribute("tempo")) > 0);

/** A copy of the tempo mark for the start of a piece: only its tempo words or metronome, and its sound. */
function tempoCopy(e: Element): Element {
  const c = e.cloneNode(true) as Element;
  if (c.localName === "sound") return c;
  for (const t of kids(c, "direction-type")) if (!kids(t).some((x) => x.localName === "metronome" || x.localName === "words")) t.remove();
  kid(c, "offset")?.remove();
  if (!kid(c, "direction-type")) {
    const t = c.ownerDocument.createElementNS(c.namespaceURI, "direction-type");
    t.append(c.ownerDocument.createElementNS(c.namespaceURI, "words"));
    c.prepend(t);
  }
  return c;
}

/** Spanners written as direction types: closed at a cut with type="stop". */
const SPANNERS = ["wedge", "octave-shift", "dashes", "bracket", "pedal"];

function el(doc: Document, ns: string | null, name: string, attrs: Record<string, string> = {}): Element {
  const e = doc.createElementNS(ns, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

const pitchKey = (note: Element): string => {
  const p = kid(note, "pitch") ?? kid(note, "unpitched");
  const staff = kid(note, "staff")?.textContent ?? "1";
  if (!p) return `${staff}:rest`;
  return `${staff}:${kids(p).map((x) => x.textContent?.trim()).join("")}`;
};

const removeEmpty = (e: Element | null | undefined) => {
  if (e && !e.children.length) e.remove();
};

/** Closes ties, slurs, spanners and endings that cross the piece's edges, in one part's bars. */
function closeAtEdges(ms: Element[], warn: (w: string) => void): void {
  if (!ms.length) return;
  const doc = ms[0].ownerDocument;
  const ns = ms[0].namespaceURI;
  const ties = new Map<string, Element[]>(); // open <tie type="start">
  const tieds = new Map<string, Element[]>();
  const slurs = new Map<string, Element>(); // open slur by number
  const spans = new Map<string, Element>(); // "wedge#1" -> the open start
  let lastNote: Element | null = null;
  const endings = new Map<string, Element>();
  let fwd: Element | null = null; // a forward repeat with its backward still to come
  let orphanBack = false;
  for (const m of ms) {
    for (const c of kids(m)) {
      if (c.localName === "note") {
        if (!kid(c, "rest")) lastNote = c;
        const key = pitchKey(c);
        const notations = kids(c, "notations");
        const tieEls = kids(c, "tie");
        const tiedEls = notations.flatMap((n) => kids(n, "tied"));
        for (const [list, open] of [[tieEls, ties], [tiedEls, tieds]] as const) {
          for (const t of list.filter((t) => t.getAttribute("type") === "stop")) {
            const o = open.get(key);
            if (o?.length) o.pop();
            else t.remove(); // tied from a note before the cut
          }
          for (const t of list.filter((t) => t.getAttribute("type") === "start")) open.set(key, [...(open.get(key) ?? []), t]);
        }
        for (const s of notations.flatMap((n) => kids(n, "slur"))) {
          const n = s.getAttribute("number") ?? "1";
          const type = s.getAttribute("type");
          if (type === "start") slurs.set(n, s);
          else if (type === "stop") {
            if (slurs.has(n)) slurs.delete(n);
            else s.remove();
          } else if (type === "continue" && !slurs.has(n)) s.remove();
        }
        for (const n of notations) removeEmpty(n);
      } else if (c.localName === "direction") {
        for (const t of kids(c, "direction-type")) {
          for (const s of kids(t).filter((x) => SPANNERS.includes(x.localName))) {
            const k = `${s.localName}#${s.getAttribute("number") ?? "1"}`;
            const type = s.getAttribute("type");
            if (type === "stop") {
              if (spans.has(k)) spans.delete(k);
              else s.remove();
            } else if (type === "crescendo" || type === "diminuendo" || type === "start" || type === "up" || type === "down") spans.set(k, s);
          }
          removeEmpty(t);
        }
        if (!kid(c, "direction-type")) c.remove();
      } else if (c.localName === "barline") {
        const r = kid(c, "repeat");
        if (r?.getAttribute("direction") === "forward") fwd = r;
        if (r?.getAttribute("direction") === "backward") {
          if (fwd) fwd = null;
          else orphanBack = true;
        }
        for (const e of kids(c, "ending")) {
          const n = e.getAttribute("number") ?? "";
          if (e.getAttribute("type") === "start") endings.set(n, e);
          else if (endings.has(n)) endings.delete(n);
          else e.remove(); // the ending began before the cut
        }
      }
    }
  }
  // what is still open at the end of the piece: closed off at the cut
  for (const open of [ties, tieds]) for (const list of open.values()) for (const t of list) {
    const n = t.parentElement;
    t.remove();
    if (n?.localName === "notations") removeEmpty(n);
  }
  for (const [n, s] of slurs) {
    const note = s.closest("note");
    if (!lastNote || note === lastNote) {
      const box = s.parentElement;
      s.remove();
      removeEmpty(box);
      continue;
    }
    let notations = kid(lastNote, "notations");
    if (!notations) {
      notations = el(doc, ns, "notations");
      // notations come after the note's pitch, duration, ties, voice, type... and before lyrics
      const lyric = kid(lastNote, "lyric") ?? kid(lastNote, "play") ?? kid(lastNote, "listen");
      if (lyric) lyric.before(notations);
      else lastNote.append(notations);
    }
    notations.append(el(doc, ns, "slur", { type: "stop", number: n }));
  }
  const last = ms[ms.length - 1];
  for (const [k, s] of spans) {
    const [name, number] = k.split("#");
    const attrs: Record<string, string> = { type: "stop", number };
    if (name === "octave-shift" && s.getAttribute("size")) attrs.size = s.getAttribute("size")!;
    const d = el(doc, ns, "direction");
    const t = el(doc, ns, "direction-type");
    t.append(el(doc, ns, name, attrs));
    d.append(t);
    const staff = s.closest("direction")?.querySelector(":scope > staff");
    if (staff) d.append(staff.cloneNode(true));
    last.append(d);
  }
  if (endings.size) {
    let bar = kids(last, "barline").find((b) => (b.getAttribute("location") ?? "right") === "right");
    if (!bar) last.append((bar = el(doc, ns, "barline", { location: "right" })));
    for (const n of endings.keys()) {
      const e = el(doc, ns, "ending", { number: n, type: "discontinue" });
      const repeat = kid(bar, "repeat");
      if (repeat) repeat.before(e);
      else bar.append(e);
    }
  }
  if (fwd) {
    // its backward repeat is in the next piece: nothing to repeat here
    const bar = fwd.parentElement!;
    fwd.remove();
    if (!kids(bar).some((x) => x.localName !== "bar-style") && kid(bar, "bar-style")?.textContent?.trim() === "heavy-light") bar.remove();
    warn("a repeat sign was taken out: the repeat ends in the next piece");
  }
  if (orphanBack) warn("repeats from its first bar (the repeat began before the cut)");
}

/** Shortens a multi-bar rest that would run past the end of the piece. */
function trimRests(ms: Element[]): void {
  ms.forEach((m, i) => {
    for (const r of Array.from(m.getElementsByTagName("multiple-rest"))) {
      const left = ms.length - i;
      if (Number(r.textContent) > left) {
        if (left < 2) {
          const style = r.parentElement;
          r.remove();
          if (style && !style.children.length) style.remove();
        } else r.textContent = String(left);
      }
    }
  });
}

export interface PieceRange {
  from: number; // first bar (index)
  to: number; // the bar after the last
  title: string;
}

export interface MadePiece {
  xml: string;
  bars: number;
  warnings: string[];
}

/** One piece: the bars from..to-1 of every part, made to stand on its own. */
export function makePiece(doc: Document, range: PieceRange, composer = ""): MadePiece {
  const root = doc.documentElement;
  const out = new DOMParser().parseFromString("<score-partwise/>", "application/xml");
  const score = out.documentElement;
  for (const a of Array.from(root.attributes)) score.setAttribute(a.name, a.value); // its version
  const warnings: string[] = [];
  const all = parts(doc).map(measures);
  for (const c of kids(root)) {
    if (c.localName === "part") {
      const ms = measures(c);
      const p = out.importNode(c, false) as Element;
      const slice = ms.slice(range.from, range.to).map((m) => out.importNode(m, true) as Element);
      p.append(...slice);
      score.append(p);
      if (!slice.length) continue;
      carryInto(slice[0], stateAt(ms, range.from));
      closeAtEdges(slice, (w) => warnings.includes(w) || warnings.push(w));
      trimRests(slice);
      // the first bar starts the piece: no page or system break asked for there
      for (const pr of kids(slice[0], "print")) {
        pr.removeAttribute("new-page");
        pr.removeAttribute("new-system");
        pr.removeAttribute("page-number");
      }
      // numbered again from 1 (a pickup bar is 0)
      let n = slice[0].getAttribute("implicit") === "yes" ? 0 : 1;
      for (const m of slice) m.setAttribute("number", String(n++));
    } else if (c.localName !== "credit") {
      score.append(out.importNode(c, true));
    }
  }
  // the tempo in force, at the start of the first part, unless the piece sets its own there
  const firstPart = kids(score, "part")[0];
  const first = firstPart && measures(firstPart)[0];
  if (first && range.from > 0 && !kids(score, "part").some((p) => measures(p)[0] && setsTempo(measures(p)[0]))) {
    const t = tempoAt(all, range.from);
    if (t) {
      const copy = out.importNode(tempoCopy(t), true) as Element;
      const attrs = kids(first).filter((c) => c.localName === "attributes" || c.localName === "print").pop();
      if (attrs) attrs.after(copy);
      else first.prepend(copy);
    }
  }
  setTitle(out, range.title, composer);
  return { xml: `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(out)}`, bars: range.to - range.from, warnings };
}

/** The piece's own title (work-title, no movement title), and the composer if the file names none. */
function setTitle(doc: Document, title: string, composer: string): void {
  const root = doc.documentElement;
  const ns = root.namespaceURI;
  kid(root, "movement-title")?.remove();
  kid(root, "movement-number")?.remove();
  let work = kid(root, "work");
  if (!work) {
    work = el(doc, ns, "work");
    root.insertBefore(work, root.firstElementChild);
  }
  kid(work, "work-number")?.remove();
  let wt = kid(work, "work-title");
  if (!wt) work.append((wt = el(doc, ns, "work-title")));
  wt.textContent = title;
  if (composer) {
    let id = kid(root, "identification");
    if (!id) {
      id = el(doc, ns, "identification");
      root.insertBefore(id, kids(root).find((c) => !["work", "movement-number", "movement-title"].includes(c.localName)) ?? null);
    }
    if (!kids(id, "creator").some((c) => (c.getAttribute("type") ?? "composer") === "composer" && c.textContent?.trim())) {
      const c = el(doc, ns, "creator", { type: "composer" });
      c.textContent = composer;
      id.prepend(c);
    }
  }
}

/** The ranges of the pieces, from the bars that start them (indexes, the first bar left out). */
export function rangesFor(cuts: number[], total: number): { from: number; to: number }[] {
  const starts = [0, ...cuts.filter((c) => c > 0 && c < total)];
  return starts.map((from, i) => ({ from, to: starts[i + 1] ?? total }));
}

/** "Bars 1–47" (by their names in the score). */
export function barRange(bars: Bar[], from: number, to: number): string {
  const printed = printedNumbers(bars);
  const a = barName(bars, from, printed);
  const b = barName(bars, to - 1, printed);
  return to - from === 1 ? `bar ${a}` : `bars ${a}–${b}`;
}

/** "01 - Composer - Title.musicxml", the PDF splitter's names with the MusicXML ending. */
export const xmlName = (pdfStyle: string): string => pdfStyle.replace(/\.pdf$/i, ".musicxml");

/** The folder the pieces go in: "<the MusicXML's name> (split)". */
export const xmlStem = (name: string): string => name.replace(/\.(musicxml|mxl|xml)$/i, "");
