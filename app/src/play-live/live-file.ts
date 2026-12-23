/**
 * The timings of a piece's videos: one small file per score, `<score>.live.json`, kept on the device and, for a library
 * piece, beside its MusicXML in Drive. Each video has its own route and taps, so trying another performance keeps
 * the first one's.
 */
import { packRoute, unpackRoute, type Tap } from "./sync";

export interface VideoTiming {
  route: [number, number][]; // runs of measures as played, counted from 0
  taps: [number, number, number][]; // [step on the route, quarter notes into that measure, seconds into the video]
  measures: number; // how many measures the score had: a different number means the score has changed since
  updated: string;
}

export interface LiveFile {
  format: "lento-live";
  version: 1;
  score: string;
  updated: string;
  /** A video chosen here instead of the library's own link, which was `insteadOf` then. */
  video?: string;
  insteadOf?: string;
  videos: Record<string, VideoTiming>;
}

export const emptyLive = (score: string): LiveFile => ({ format: "lento-live", version: 1, score, updated: "", videos: {} });

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const int = (v: unknown): v is number => num(v) && Number.isInteger(v);

/** Reads the file, dropping anything that isn't as it should be; null when it isn't one of these. */
export function parseLive(data: unknown): LiveFile | null {
  const f = data as Partial<LiveFile> | null;
  if (!f || typeof f !== "object" || f.format !== "lento-live" || typeof f.videos !== "object" || !f.videos) return null;
  const out: LiveFile = { ...emptyLive(String(f.score ?? "")), updated: String(f.updated ?? "") };
  if (typeof f.video === "string") [out.video, out.insteadOf] = [f.video, String(f.insteadOf ?? "")];
  for (const [id, v] of Object.entries(f.videos)) {
    if (!Array.isArray(v?.route) || !Array.isArray(v?.taps) || !int(v.measures)) continue;
    const route = v.route.filter((r) => Array.isArray(r) && int(r[0]) && int(r[1]) && r[0] <= r[1] && r[1] < v.measures);
    if (route.length !== v.route.length) continue;
    const steps = route.reduce((n, [a, b]) => n + b - a + 1, 0);
    const taps = v.taps.filter((t) => Array.isArray(t) && int(t[0]) && t[0] < steps && num(t[1]) && num(t[2]));
    out.videos[id] = { route, taps, measures: v.measures, updated: String(v.updated ?? "") };
  }
  return out;
}

/** Two copies of the file (this device's and the library's) joined: for each video, the timing changed last. */
export function mergeLive(a: LiveFile | null, b: LiveFile | null): LiveFile | null {
  if (!a || !b) return a ?? b;
  const [old, recent] = a.updated > b.updated ? [b, a] : [a, b];
  const videos = { ...old.videos };
  for (const [id, v] of Object.entries(recent.videos)) if (!videos[id] || v.updated >= videos[id].updated) videos[id] = v;
  return { ...recent, videos };
}

export function packTiming(route: number[], taps: Tap[], measures: number): VideoTiming {
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return { route: packRoute(route), taps: taps.map((t) => [t.at, round(t.beat), round(t.t)]), measures, updated: new Date().toISOString() };
}

export function unpackTiming(v: VideoTiming): { route: number[]; taps: Tap[] } {
  return { route: unpackRoute(v.route), taps: v.taps.map(([at, beat, t]) => ({ at, beat, t })) };
}
