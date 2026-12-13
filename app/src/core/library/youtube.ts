/**
 * A piece's YouTube recording ("Hear it live"): reading a link as pasted (youtu.be, youtube.com/watch, /shorts,
 * /live, /embed, music. and m. youtube.com, with or without a start time such as ?t=90, &t=1m30s or #t=1:30), and
 * the short link the library keeps (catalog.csv column `youtube`), which opens YouTube at that time on a phone or PC.
 * Pure functions, no network: nothing is fetched until the button is pressed.
 */

export interface YouTubeLink {
  /** The video's 11-character id. */
  id: string;
  /** Where to start, in whole seconds (0 = from the beginning). */
  start: number;
}

const ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com)$/;

/**
 * A time as people write it: "90", "90s", "1m30s", "1h2m3s", "1:30" or "1:02:03". NaN when it isn't one; 0 for "".
 */
export function parseTime(text: string): number {
  const t = text.trim().toLowerCase();
  if (!t) return 0;
  if (/^\d+(?:\.\d+)?s?$/.test(t)) return Math.floor(parseFloat(t));
  const hms = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  if (hms && (hms[1] || hms[2] || hms[3])) return (+(hms[1] ?? 0)) * 3600 + (+(hms[2] ?? 0)) * 60 + +(hms[3] ?? 0);
  const colon = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})$/.exec(t);
  if (colon && +colon[3] < 60 && (!colon[1] || +colon[2] < 60)) return (+(colon[1] ?? 0)) * 3600 + +colon[2] * 60 + +colon[3];
  return NaN;
}

/** Seconds as "1:30" or "1:02:03". */
export function formatTime(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(Math.floor(s % 60)).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** The video and start time in a YouTube link (or a bare video id); null when it isn't one. */
export function parseYouTube(text: string | undefined | null): YouTubeLink | null {
  const raw = (text ?? "").trim();
  if (!raw) return null;
  if (ID.test(raw)) return { id: raw, start: 0 };
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  let id = "";
  if (host === "youtu.be" || host === "www.youtu.be") id = url.pathname.split("/")[1] ?? "";
  else if (HOSTS.test(host)) {
    const path = url.pathname.split("/").filter(Boolean);
    if (path[0] === "watch") id = url.searchParams.get("v") ?? "";
    else if (["shorts", "live", "embed", "v", "e"].includes(path[0] ?? "")) id = path[1] ?? "";
  }
  if (!ID.test(id)) return null;
  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const t = url.searchParams.get("t") ?? url.searchParams.get("start") ?? hash.get("t") ?? "";
  const start = parseTime(t);
  return { id, start: Number.isFinite(start) ? start : 0 };
}

/** The link the library keeps, and opens: https://youtu.be/<id>, with ?t=<seconds> when it starts later. */
export function youTubeUrl(v: YouTubeLink): string {
  return `https://youtu.be/${v.id}${v.start > 0 ? `?t=${Math.floor(v.start)}` : ""}`;
}

/**
 * What Edit saves from its two boxes, the link and "Start at": the short link, "" when the link box is empty, or an
 * error to show. A start time typed in its own box wins over one in the link.
 */
export function linkFromForm(link: string, startAt: string): { url: string } | { error: string } {
  if (!link.trim()) return { url: "" };
  const v = parseYouTube(link);
  if (!v) return { error: "That doesn't look like a YouTube link. Paste the link from YouTube's Share button." };
  if (startAt.trim()) {
    const s = parseTime(startAt);
    if (!Number.isFinite(s)) return { error: 'Start at: write a time like 1:30 or 90 (seconds), or leave it empty.' };
    v.start = s;
  }
  return { url: youTubeUrl(v) };
}

/** The button's words: "Hear it live", with where it starts when that isn't the beginning. */
export function hearLabel(v: YouTubeLink): string {
  return v.start > 0 ? `▶ Hear it live (from ${formatTime(v.start)})` : "▶ Hear it live";
}

/** Opens the recording in a new tab (on a phone, the YouTube app when it is installed). */
export function openYouTube(v: YouTubeLink): void {
  window.open(youTubeUrl(v), "_blank", "noopener");
}
