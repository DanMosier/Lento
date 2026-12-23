/**
 * Handing the score open in Practice to the beta practice screen (practice-beta/), and coming back. The two are
 * separate features with their own copies of the Practice code, so neither can break the other.
 */
export interface BetaScore {
  name: string;
  xml: string;
  parts?: { practise: string; shown: string[] }; // the parts chosen in Practice
  pieceId?: string | null;
  youtube?: string;
  example?: boolean;
  pdf?: () => Promise<ArrayBuffer>; // the PDF the score was made from
  from: string; // the chosen measures, and the tempo slider
  to: string;
  tempo: string;
}

const OPEN = "lento:open-beta";
const CLOSE = "lento:close-beta";
let pending: BetaScore | null = null; // kept until the beta's code has loaded

export function openBeta(s: BetaScore): void {
  pending = s;
  window.dispatchEvent(new Event(OPEN));
}

/** For the beta screen: handles each score, including one sent before its code had loaded. */
export function takeBeta(handler: (s: BetaScore) => void): void {
  const take = () => {
    const s = pending;
    pending = null;
    if (s) handler(s);
  };
  window.addEventListener(OPEN, take);
  queueMicrotask(take); // after the caller's module has finished setting up
}

export const closeBeta = (): void => void window.dispatchEvent(new Event(CLOSE));
export const onBeta = (opened: () => void, closed: () => void): void => {
  window.addEventListener(OPEN, opened);
  window.addEventListener(CLOSE, closed);
};
