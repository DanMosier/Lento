// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

/** A stand-in for the browser's wake lock: like the real one, it drops the lock when the app is hidden. */
let locks: (EventTarget & { released: boolean; release: () => Promise<void> })[] = [];
let refuse = false;
let hidden = false;
const held = () => locks.filter((l) => !l.released).length;
const settle = () => new Promise((r) => setTimeout(r, 0));

const request = vi.fn(async () => {
  if (refuse || hidden) throw new DOMException("no", "NotAllowedError");
  const l = Object.assign(new EventTarget(), {
    released: false,
    release: async () => {
      if (l.released) return;
      l.released = true;
      l.dispatchEvent(new Event("release"));
    },
  });
  locks.push(l);
  return l;
});
Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });

async function setHidden(v: boolean): Promise<void> {
  hidden = v;
  if (v) for (const l of locks) await l.release();
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
}

async function load() {
  vi.resetModules();
  return import("../src/core/keep-awake");
}

beforeEach(async () => {
  for (const l of locks) l.released = true;
  locks = [];
  refuse = hidden = false;
  request.mockClear();
  localStorage.clear();
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
});

describe("keeping the screen on", () => {
  it("holds one lock while anything shows music, and lets go after the last closes", async () => {
    const a = await load();
    a.holdAwake("practice");
    a.holdAwake("pdf");
    await settle();
    expect(held()).toBe(1);
    a.releaseAwake("practice");
    await settle();
    expect(held()).toBe(1);
    a.releaseAwake("pdf");
    await settle();
    expect(held()).toBe(0);
  });

  it("takes the lock again when the app comes back from the background", async () => {
    const a = await load();
    a.holdAwake("practice");
    await settle();
    await setHidden(true);
    expect(held()).toBe(0);
    await setHidden(false);
    expect(held()).toBe(1);
    a.releaseAwake("practice");
    await settle();
    expect(held()).toBe(0);
  });

  it("doesn't keep the lock when the music closes while the browser is still answering", async () => {
    const a = await load();
    a.holdAwake("practice");
    a.releaseAwake("practice");
    await settle();
    expect(held()).toBe(0);
  });

  it("follows the switch, and remembers it", async () => {
    const a = await load();
    a.holdAwake("practice");
    await settle();
    a.setKeepScreenOn(false);
    await settle();
    expect(held()).toBe(0);
    const b = await load();
    expect(b.keepScreenOn()).toBe(false);
    b.holdAwake("practice");
    await settle();
    expect(held()).toBe(0);
    b.setKeepScreenOn(true);
    await settle();
    expect(held()).toBe(1);
  });

  it("says when the device refuses, and asks again on the next tap", async () => {
    const a = await load();
    const seen: string[] = [];
    a.watchAwake((s) => seen.push(s));
    refuse = true;
    a.holdAwake("practice");
    await settle();
    expect(seen.at(-1)).toBe("refused");
    refuse = false;
    document.dispatchEvent(new Event("pointerdown"));
    await settle();
    expect(seen.at(-1)).toBe("on");
  });

  it("keeps the screen on until a window closes, each time it opens", async () => {
    const a = await load();
    const d = document.createElement("dialog");
    d.id = "pdf";
    for (let i = 0; i < 2; i++) {
      a.awakeWhileOpen(d);
      await settle();
      expect(held()).toBe(1);
      d.dispatchEvent(new Event("close"));
      await settle();
      expect(held()).toBe(0);
    }
  });

  it("does nothing in a browser without wake locks", async () => {
    delete (navigator as unknown as Record<string, unknown>).wakeLock;
    const a = await load();
    a.holdAwake("practice");
    expect(a.awakeState()).toBe("unsupported");
  });
});
