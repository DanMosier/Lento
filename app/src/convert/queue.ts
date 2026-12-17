/**
 * The Convert PDF queue: what the PC is converting now, what comes next, and what it hasn't picked up yet, worked
 * out from the watcher's requests/_status.json and the library index. Pure functions, so they're cheap and tested.
 */
import type { LibraryFile, LibraryIndex, PcStatus, Piece } from "../core/library/model";
import { musicxmlOf, requestName } from "../core/library/model";

export interface QueueItem {
  name: string; // the PDF's file name
  title: string;
  sub: string;
}

export interface NowItem extends QueueItem {
  elapsed_s: number;
  /** 0..1 estimate from recent conversion times, or null before there are any. */
  fraction: number | null;
  left_s: number | null;
  /** The page homr is on, when the PC says. */
  page?: { page: number; pages: number };
  /** The engine reading it, once the PC says (e.g. "flat"). */
  engine?: string;
}

export interface QueueView {
  now: NowItem[];
  next: QueueItem[];
  /** Asked for (here or on another device) but not in the PC's current batch yet. */
  pickup: QueueItem[];
  recent: (QueueItem & { ok: boolean; at: string; seconds?: number; error?: string; cancelled?: boolean })[];
  batch: { done: number; total: number; left_s: number | null } | null;
}

export type Names = Map<string, { piece: Piece; file: LibraryFile }>;

/** PDF file name -> its piece, for labelling the PC's file names. Build once per index. */
export function namesOf(index: LibraryIndex | null): Names {
  const m: Names = new Map();
  for (const piece of index?.pieces ?? []) for (const file of piece.files) if (file.kind === "pdf") m.set(file.name, { piece, file });
  return m;
}

export function item(name: string, names: Names): QueueItem {
  const hit = names.get(name);
  if (!hit) return { name, title: name.replace(/\.(pdf|mscz|mscx)$/i, ""), sub: "" };
  const ed = hit.file.edition || hit.file.variant;
  return { name, title: hit.piece.title, sub: [hit.piece.composer, ed].filter(Boolean).join(" · ") };
}

/** `removed`: PDF names taken off the queue on this device, hidden until the PC and the index catch up. */
export function buildQueue(s: PcStatus | null, index: LibraryIndex | null, names: Names, mine: Set<string>, now = Date.now(), removed = new Set<string>(), again = new Set<string>()): QueueView {
  const busy = s?.state === "converting" ? (s.current_files ?? (s.current ? s.current.split(", ") : [])) : [];
  const avg = s?.avg_s && s.avg_s > 0 ? s.avg_s : null;
  const elapsed = s?.started ? Math.max(0, (now - Date.parse(s.started)) / 1000) : 0;
  const nowItems: NowItem[] = busy.map((n, i) => {
    // a folder's PDFs convert one after another; only the first is under way
    const e = i === 0 ? elapsed : 0;
    const p = s?.page && s.page.pdf === n && s.page.pages > 0 ? { page: s.page.page, pages: s.page.pages } : undefined;
    const engine = s?.engine && s.engine.pdf === n ? s.engine.engine : undefined;
    return { ...item(n, names), elapsed_s: e, fraction: avg ? Math.min(0.95, e / avg) : null, left_s: avg ? Math.max(0, avg - e) : null, ...(p ? { page: p } : {}), ...(engine ? { engine } : {}) };
  });
  const queue = (s?.state === "converting" ? s.queue : []).filter((n) => !removed.has(n));
  const inBatch = new Set([...busy, ...queue]);
  const converted = new Set((s?.results ?? []).filter((r) => r.ok).map((r) => r.pdf));
  const pickup: QueueItem[] = [];
  for (const piece of index?.pieces ?? [])
    for (const file of piece.files) {
      if (file.kind !== "pdf" || inBatch.has(file.name) || removed.has(file.name)) continue;
      if (musicxmlOf(file)) {
        // has MusicXML already: waiting only if asked to convert it again (Reconvert in the Review tab)
        if (file.requested || again.has(file.name)) pickup.push(item(file.name, names));
        continue;
      }
      if (!(file.requested || mine.has(requestName(file)))) continue;
      if (converted.has(file.name)) continue; // converted since the index was built
      pickup.push(item(file.name, names));
    }
  const batch = s?.state === "converting" && s.batch ? s.batch : null;
  const left = avg ? (nowItems[0]?.left_s ?? 0) + avg * (Math.max(0, nowItems.length - 1) + queue.length) : null;
  return {
    now: nowItems,
    next: queue.map((n) => item(n, names)),
    pickup,
    recent: [...(s?.results ?? [])].reverse().slice(0, 10).map((r) => ({ ...item(r.pdf, names), ok: r.ok, at: r.at, seconds: r.seconds, error: r.error, cancelled: r.cancelled })),
    batch: batch ? { done: batch.done, total: batch.total, left_s: left } : null,
  };
}

/** "about 4 min", "about 1 h 20 min", "under a minute". */
export function duration(s: number): string {
  if (s < 60) return "under a minute";
  const m = Math.round(s / 60);
  if (m < 60) return `about ${m} min`;
  return `about ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

/**
 * Prioritize pressed on this device: those PDFs (latest first) are shown at the top of Up next straight away,
 * taken out of "waiting to pick up" too, until the PC's own queue shows the new order. `prio`: PDF name -> when.
 */
export function applyPriority(v: QueueView, prio: Record<string, string>): QueueView {
  const order = Object.entries(prio).sort((a, b) => b[1].localeCompare(a[1])).map(([n]) => n);
  if (!order.length) return v;
  const busy = new Set(v.now.map((n) => n.name));
  const byName = new Map([...v.next, ...v.pickup].map((it) => [it.name, it] as const));
  const first = order.filter((n) => byName.has(n) && !busy.has(n)).map((n) => byName.get(n)!);
  const moved = new Set(first.map((it) => it.name));
  return {
    ...v,
    next: [...first, ...v.next.filter((it) => !moved.has(it.name))],
    pickup: v.pickup.filter((it) => !moved.has(it.name)),
  };
}

/** Forget priorities the PC has caught up with: converting, done, or already first in its own queue. */
export function tidyPriority(prio: Record<string, string>, s: PcStatus | null, now = Date.now()): Record<string, string> {
  const busy = new Set(s?.current_files ?? (s?.current ? s.current.split(", ") : []));
  const done = new Set((s?.results ?? []).filter((r) => Date.parse(r.at) >= 0).map((r) => r.pdf));
  const out: Record<string, string> = {};
  for (const [n, at] of Object.entries(prio)) {
    if (busy.has(n) || (done.has(n) && (s?.results ?? []).some((r) => r.pdf === n && Date.parse(r.at) > Date.parse(at)))) continue;
    if (now - Date.parse(at) > 6 * 3600_000) continue; // a day's batch has long moved on
    if (s?.queue?.[0] === n) continue; // the PC has it next already
    out[n] = at;
  }
  return out;
}

/** Pause or Resume pressed on this device (store "convert.pause"), until the PC's status shows it. */
export interface PauseAsk {
  paused: boolean;
  at: string;
}

/**
 * Paused or not, as the Queue shows it: what was pressed here (`pending`) until the PC reports the same after the
 * press, else what the PC says. `keep` false: the press can be forgotten. A press the PC hasn't taken up 30 min
 * after it reported in again is dropped (the PC's word wins), so a lost note can't leave the app stuck on "Pausing".
 */
export function pauseState(s: PcStatus | null, ask: PauseAsk | null, now = Date.now()): { paused: boolean; pending: boolean; keep: boolean } {
  const pcSays = !!s?.paused;
  if (!ask) return { paused: pcSays, pending: false, keep: false };
  const at = Date.parse(ask.at);
  const beat = s ? Date.parse(s.heartbeat) : NaN;
  if (beat >= at && pcSays === ask.paused) return { paused: pcSays, pending: false, keep: false };
  if (beat >= at && now - at > 30 * 60_000) return { paused: pcSays, pending: false, keep: false };
  return { paused: ask.paused, pending: true, keep: true };
}
