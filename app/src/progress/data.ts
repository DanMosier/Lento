/**
 * What the Progress screen knows: reads the practice log files (core/practice-log.ts writes them) back into numbers, and
 * adds those up by day, piece and measure. Pure functions, no page and no Drive.
 */

/** One note that needed attention in a checked recording. */
export interface Trouble {
  bar: string; // the measure's number in the score
  note: string; // "F#4"
  what: string; // "sharp", "flat", "wrong note", "missed", "early", "late" ("sharp and late" when both)
}

/** One checked recording. */
export interface Take {
  from: string; // first and last measure checked
  to: string;
  good: number; // notes in tune or slightly off, and on time
  graded: number;
  tuned: number; // notes in tune, of `pitched`
  pitched: number;
  rule: string; // how strictly it was judged
  trouble: Trouble[];
  cut: boolean; // the log lists only the first notes that need attention, and there were more
}

export interface LoggedSession {
  id: string; // starts with the UTC start time
  secs: number;
  sound: number; // of those, playing along, recording or listening
  takes: Take[];
}

/** One file: one piece on one day. */
export interface DayLog {
  piece: string | null; // its id in the library
  title: string;
  file: string;
  day: string; // YYYY-MM-DD, where it was practised
  sessions: LoggedSession[];
}

// ---- reading a file ----

/** Seconds in "45 s", "12 min" or "1 h 5 min". */
export function secondsIn(text: string): number {
  const n = (unit: string): number => Number(new RegExp(`(\\d+) ${unit}\\b`).exec(text)?.[1] ?? 0);
  return n("h") * 3600 + n("min") * 60 + n("s");
}

function whatIn(text: string): string {
  const pitch = /\bmissed\b/.test(text) ? "missed" : /\bplayed \S/.test(text) ? "wrong note" : (/cents (sharp|flat)/.exec(text)?.[1] ?? "");
  const time = /ms (early|late)/.exec(text)?.[1] ?? "";
  return [pitch, time].filter(Boolean).join(" and ") || "off";
}

function readTake(head: string, body: string): Take | null {
  const right = /^- Correct: \d+% \((\d+) of (\d+) /m.exec(body);
  const bars = /checked: Measures? (.+?)(?: to (.+))?$/.exec(head);
  if (!right || !bars) return null;
  const [good, graded] = [Number(right[1]), Number(right[2])];
  const pitch = /^- Pitch: (\d+) notes: (\d+) in tune/m.exec(body);
  const trouble: Trouble[] = [];
  for (const m of body.matchAll(/^- Measure (.+?), beat [\d.]+, ([^:\n]+): (.+)$/gm)) if (!/score may be wrong/.test(m[3])) trouble.push({ bar: m[1], note: m[2], what: whatIn(m[3]) });
  return {
    from: bars[1],
    to: bars[2] ?? bars[1],
    good,
    graded,
    pitched: pitch ? Number(pitch[1]) : 0,
    tuned: pitch ? Number(pitch[2]) : 0,
    rule: [/^- Judged by: (.+)$/m.exec(body)?.[1], /by more than \d+ ms/.exec(body)?.[0]].filter(Boolean).join(" "),
    trouble,
    cut: /^- and \d+ more$/m.test(body),
  };
}

/** A log file's numbers, or null if it isn't one of ours. Lines someone added by hand are passed over. */
export function readLog(text: string): DayLog | null {
  const [top, ...blocks] = text.replace(/\r\n/g, "\n").split(/^(?=<!-- lento-session )/m);
  const head = (name: string): string => new RegExp(`^- ${name}: (.*)$`, "m").exec(top)?.[1].trim() ?? "";
  const day = /^\d{4}-\d\d-\d\d/.exec(head("Date"))?.[0];
  if (!day) return null;
  const sessions: LoggedSession[] = [];
  for (const b of blocks) {
    const mark = /^<!-- lento-session (\S+) seconds=(\d+)/.exec(b);
    if (!mark) continue;
    const takes = b
      .split(/^### /m)
      .slice(1)
      .map((e) => readTake(e.slice(0, e.indexOf("\n") >>> 0), e))
      .filter((t): t is Take => !!t);
    sessions.push({ id: mark[1], secs: Number(mark[2]), sound: secondsIn(/of which (.*?) playing along/.exec(b)?.[1] ?? ""), takes });
  }
  const piece = head("Piece");
  return { piece: piece === "not in the library" ? null : piece || null, title: /^# Practice log: (.*)$/m.exec(top)?.[1].trim() || "Untitled", file: head("Score"), day, sessions };
}

// ---- adding up ----

export interface Row {
  key: string; // the piece
  title: string;
  day: string;
  session: LoggedSession;
}

/** Every session once, oldest first. A session in several logs (sent again, or a copied file) counts as the last one given. */
export function rowsOf(logs: DayLog[], renamed: (id: string) => string = (id) => id): Row[] {
  const by = new Map<string, Row>();
  for (const l of logs) for (const s of l.sessions) by.set(s.id, { key: l.piece ? renamed(l.piece) : `file:${l.file || l.title}`, title: l.title, day: l.day, session: s });
  return [...by.values()].sort((a, b) => (a.session.id < b.session.id ? -1 : 1));
}

const utc = (day: string): number => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number): string => new Date(utc(day) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string): number => Math.round((utc(b) - utc(a)) / 86_400_000);

export const within = (rows: Row[], from: string, to: string): Row[] => rows.filter((r) => r.day >= from && r.day <= to);

export interface Totals {
  secs: number;
  sound: number;
  days: number;
  pieces: number;
  takes: number;
  right: number | null; // percent
  tuned: number | null;
}

const pct = (a: number, b: number): number | null => (b ? Math.round((100 * a) / b) : null);

export function totals(rows: Row[]): Totals {
  let [secs, sound, good, graded, tuned, pitched, takes] = [0, 0, 0, 0, 0, 0, 0];
  for (const { session: s } of rows) {
    secs += s.secs;
    sound += s.sound;
    for (const t of s.takes) {
      takes++;
      good += t.good;
      graded += t.graded;
      tuned += t.tuned;
      pitched += t.pitched;
    }
  }
  return { secs, sound, takes, days: new Set(rows.map((r) => r.day)).size, pieces: new Set(rows.map((r) => r.key)).size, right: pct(good, graded), tuned: pct(tuned, pitched) };
}

export interface Bucket extends Totals {
  from: string;
  to: string;
}

/** The time from `from` to `to` in days, or in weeks or months when that would be too many bars to read. */
export function buckets(rows: Row[], from: string, to: string): Bucket[] {
  const span = daysBetween(from, to) + 1;
  const spans: [string, string][] = [];
  if (span > 210)
    for (let a = `${from.slice(0, 7)}-01`; a <= to; ) {
      const next = `${addDays(a, 31).slice(0, 7)}-01`;
      spans.push([a, addDays(next, -1)]);
      a = next;
    }
  else {
    const step = span > 31 ? 7 : 1;
    for (let b = to; b >= from; b = addDays(b, -step)) spans.unshift([addDays(b, 1 - step), b]);
  }
  const into = spans.map((): Row[] => []);
  let i = 0;
  for (const r of [...rows].sort((a, b) => (a.day < b.day ? -1 : 1))) {
    while (i < spans.length && r.day > spans[i][1]) i++;
    if (i < spans.length && r.day >= spans[i][0]) into[i].push(r);
  }
  return spans.map(([a, b], k) => ({ from: a, to: b, ...totals(into[k]) }));
}

export interface PieceSum extends Totals {
  key: string;
  title: string;
  last: string; // the last day it was practised
  first: number | null; // percent right in the first and the newest check
  newest: number | null;
}

/** The pieces practised, most time first. */
export function byPiece(rows: Row[]): PieceSum[] {
  const by = new Map<string, Row[]>();
  for (const r of rows) by.set(r.key, [...(by.get(r.key) ?? []), r]);
  return [...by]
    .map(([key, rs]) => {
      const takes = rs.flatMap((r) => r.session.takes).filter((t) => t.graded);
      const of = (t?: Take): number | null => (t ? pct(t.good, t.graded) : null);
      const last = rs[rs.length - 1];
      return { key, title: last.title, last: last.day, first: of(takes[0]), newest: of(takes[takes.length - 1]), ...totals(rs) };
    })
    .sort((a, b) => b.secs - a.secs);
}

export interface Spot {
  key: string;
  title: string;
  bar: string;
  hits: number; // checks in which this measure had a note that needed attention...
  checks: number; // ...of the last checks that covered it
  clean: boolean; // nothing wrong the last time it was checked
  notes: { note: string; what: string; times: number }[]; // most frequent first
}

const RECENT = 10; // older checks of a measure don't count: it may be fixed by now
/** A measure's movement ("Courante m. ", or nothing) and number. */
function place(name: string): [string, number] {
  const cut = name.lastIndexOf(" m. ") + 1;
  return [name.slice(0, cut), parseInt(name.slice(cut && cut + 3), 10)];
}
/** Whether `bar` is in `from` to `to`. Between two movements the ones in the middle aren't known, so they don't count. */
function covers(from: string, to: string, bar: string): boolean {
  const [[fm, f], [tm, t], [m, n]] = [from, to, bar].map(place);
  return (m === fm && n >= f && (m !== tm || n <= t)) || (m === tm && m !== fm && n <= t);
}

/** The measures that go wrong most, worst first, judged by the last checks that covered each. */
export function troubleSpots(rows: Row[]): Spot[] {
  const out: (Spot & { score: number })[] = [];
  const pieces = new Map<string, { title: string; takes: Take[] }>();
  for (const r of rows) {
    const p = pieces.get(r.key) ?? { title: "", takes: [] };
    p.title = r.title;
    p.takes.push(...r.session.takes);
    pieces.set(r.key, p);
  }
  for (const [key, { title, takes }] of pieces) {
    const bars = new Set(takes.flatMap((t) => t.trouble.map((x) => x.bar)));
    const newest = [...takes].reverse().map((t) => {
      const at = new Map<string, Trouble[]>();
      for (const x of t.trouble) at.set(x.bar, [...(at.get(x.bar) ?? []), x]);
      // what comes after a list that was cut short isn't known
      const to = t.cut ? (t.trouble[t.trouble.length - 1]?.bar ?? t.from) : t.to;
      return { at, from: t.from, to };
    });
    for (const bar of bars) {
      const seen = newest.filter((t) => t.at.has(bar) || covers(t.from, t.to, bar)).slice(0, RECENT);
      const bad = seen.flatMap((t) => t.at.get(bar) ?? []);
      if (!bad.length) continue;
      const tally = new Map<string, Spot["notes"][number]>();
      for (const x of bad) {
        const k = `${x.note} ${x.what}`;
        const had = tally.get(k);
        if (had) had.times++;
        else tally.set(k, { note: x.note, what: x.what, times: 1 });
      }
      out.push({
        key, title, bar,
        hits: seen.filter((t) => t.at.has(bar)).length,
        checks: seen.length,
        clean: !seen[0].at.has(bar),
        notes: [...tally.values()].sort((a, b) => b.times - a.times),
        score: bad.length / (seen.length + 1), // one bad check weighs less than the same in many
      });
    }
  }
  return out.sort((a, b) => Number(a.clean) - Number(b.clean) || b.score - a.score || b.hits - a.hits).map(({ score: _, ...s }) => s);
}

/** Whether the checks in these rows were judged by different settings, which moves the percentages by itself. */
export const rulesChanged = (rows: Row[]): boolean => new Set(rows.flatMap((r) => r.session.takes.map((t) => t.rule))).size > 1;
