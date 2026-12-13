/**
 * Where works live: on this device at once, and in lento-works.json in the library folder a moment later, which is
 * how the phone and the PC share them. The same way as favorites and setlists (lists-store.ts); see works.ts.
 */
import { store } from "../app";
import { auth, library } from "./connection";
import { mergeWorks, parseWorks, sameWorks, WORKS_FILE, type Works } from "./works";

const KEY = "library.works";
const PENDING = "library.works.pending";

let works: Works = parseWorks(store.get(KEY));
const listeners = new Set<() => void>();
let pushTimer = 0;
let running: Promise<void> = Promise.resolve();

export const currentWorks = (): Works => works;

export function onWorksChanged(fn: () => void): void {
  listeners.add(fn);
}

function keep(next: Works): void {
  works = next;
  store.set(KEY, works);
}

/** Applies a change here now, and sends it to Drive a moment later. */
export function changeWorks(fn: (w: Works) => Works): void {
  const next = fn(works);
  if (next === works) return;
  keep(next);
  store.set(PENDING, true);
  for (const f of listeners) f();
  clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => void syncWorks(false), 1500);
}

/** Merges with the library's copy and uploads the result if it differs (without a click only while signed in). */
export function syncWorks(fromClick: boolean): Promise<void> {
  running = running.then(() => syncNow(fromClick));
  return running;
}

async function syncNow(fromClick: boolean): Promise<void> {
  const lib = library();
  if (!lib || (!fromClick && !auth.signedIn)) return;
  try {
    const remote = parseWorks(await lib.readRootJson(WORKS_FILE));
    const merged = mergeWorks(works, remote);
    const changedHere = !sameWorks(merged, works);
    if (changedHere) keep(merged);
    const sent = works;
    if (!sameWorks(sent, remote)) await lib.writeRootJson(WORKS_FILE, sent);
    if (sent === works) store.set(PENDING, false);
    if (changedHere) for (const f of listeners) f();
  } catch {
    /* offline: the device copy stays, and goes up on the next sync */
  }
}
