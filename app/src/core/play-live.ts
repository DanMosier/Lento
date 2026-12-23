/**
 * Handing the score open in Practice to Play live (play-live/), and coming back. Play live is a separate feature with
 * its own copy of the Practice code, so neither can break the other.
 */
export interface LiveScore {
  name: string;
  xml: string;
  parts?: { practise: string; shown: string[] }; // the parts chosen in Practice
  pieceId?: string | null;
  youtube?: string; // the piece's recording, from the library
  example?: boolean;
  from: string; // the chosen measures, and the tempo slider
  to: string;
  tempo: string;
}

const OPEN = "lento:open-play-live";
const CLOSE = "lento:close-play-live";
let pending: LiveScore | null = null; // kept until Play live's code has loaded

export function openPlayLive(s: LiveScore): void {
  pending = s;
  window.dispatchEvent(new Event(OPEN));
}

/** For Play live: handles each score, including one sent before its code had loaded. */
export function takePlayLive(handler: (s: LiveScore) => void): void {
  const take = () => {
    const s = pending;
    pending = null;
    if (s) handler(s);
  };
  window.addEventListener(OPEN, take);
  queueMicrotask(take); // after the caller's module has finished setting up
}

export const closePlayLive = (): void => void window.dispatchEvent(new Event(CLOSE));
export const onPlayLive = (opened: () => void, closed: () => void): void => {
  window.addEventListener(OPEN, opened);
  window.addEventListener(CLOSE, closed);
};
