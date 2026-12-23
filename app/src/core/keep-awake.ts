/**
 * Keeps the phone's or tablet's screen on while music is open, playing or not (the browser's Screen Wake Lock).
 *
 * Whatever shows music says so: `holdAwake("name")` when it opens and `releaseAwake("name")` when it closes, or
 * `awakeWhileOpen(dialog)` for a window. The screen stays on while anyone holds it, and only if the switch in
 * Practice › Settings is on. The browser drops the lock whenever the app goes to the background, so it is asked for
 * again when the app comes back; if the device refuses (battery saver, say), the next tap asks again.
 */
import { store } from "./app";

export type AwakeState = "unsupported" | "off" | "idle" | "on" | "refused";

const holders = new Set<string>();
const watchers = new Set<(s: AwakeState) => void>();
let lock: WakeLockSentinel | null = null;
let asking = false;
let refused = false;

const supported = (): boolean => "wakeLock" in navigator;
export const keepScreenOn = (): boolean => store.get<boolean>("keepScreenOn") ?? true;
const wanted = (): boolean => supported() && holders.size > 0 && keepScreenOn();

export function awakeState(): AwakeState {
  if (!supported()) return "unsupported";
  if (!keepScreenOn()) return "off";
  if (lock) return "on";
  return refused && holders.size > 0 ? "refused" : "idle";
}

const tell = (): void => watchers.forEach((w) => w(awakeState()));

/** Takes or gives back the lock, to match what is wanted now. */
async function sync(): Promise<void> {
  if (!wanted()) {
    refused = false;
    const old = lock;
    lock = null;
    tell();
    await old?.release().catch(() => undefined);
    return;
  }
  if (lock || asking || document.hidden) return;
  asking = true;
  try {
    const got = await navigator.wakeLock.request("screen");
    refused = false;
    if (!got.released) {
      lock = got;
      got.addEventListener("release", () => {
        if (lock !== got) return;
        lock = null;
        tell();
      });
    }
  } catch {
    refused = !document.hidden; // in the background it is always refused, and coming back asks again
  } finally {
    asking = false;
  }
  if (lock && !wanted()) return sync(); // closed, or switched off, while the browser was answering
  tell();
}

export function holdAwake(who: string): void {
  holders.add(who);
  void sync();
}

export function releaseAwake(who: string): void {
  if (holders.delete(who)) void sync();
}

/** Keeps the screen on until this window closes. Call it each time the window opens. */
export function awakeWhileOpen(d: HTMLDialogElement): void {
  const who = `dialog:${d.id}`;
  if (holders.has(who)) return;
  d.addEventListener("close", () => releaseAwake(who), { once: true });
  holdAwake(who);
}

export function setKeepScreenOn(on: boolean): void {
  store.set("keepScreenOn", on);
  void sync();
}

/** Calls back now, and whenever the state changes. */
export function watchAwake(w: (s: AwakeState) => void): void {
  watchers.add(w);
  w(awakeState());
}

const retry = (): void => {
  if (!lock && wanted()) void sync();
};
document.addEventListener("visibilitychange", retry);
document.addEventListener("pointerdown", retry, { passive: true });
