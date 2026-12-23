/** A preview build (core/preview.ts) shares the live app's site, so nothing it saves may land under the live app's names. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeStorage {
  map = new Map<string, string>();
  getItem = (k: string) => this.map.get(k) ?? null;
  setItem = (k: string, v: string) => void this.map.set(k, v);
  removeItem = (k: string) => void this.map.delete(k);
}

describe("what is kept on this device", () => {
  let storage: FakeStorage;
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("localStorage", (storage = new FakeStorage()));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps its old names in the live app", async () => {
    vi.stubGlobal("__LENTO_PREVIEW__", "");
    const { store } = await import("../src/core/app");
    const { SOUND_CACHE } = await import("../src/core/sounds");
    store.set("tempo", 80);
    expect([...storage.map.keys()]).toEqual(["lento.tempo"]);
    expect(SOUND_CACHE).toBe("lento-sounds-v1");
  });

  it("has names of its own in a preview, and doesn't see the live app's", async () => {
    storage.setItem("lento.tempo", "70");
    vi.stubGlobal("__LENTO_PREVIEW__", "170");
    const { store } = await import("../src/core/app");
    const { SOUND_CACHE } = await import("../src/core/sounds");
    expect(store.get("tempo")).toBeNull();
    store.set("tempo", 80);
    expect(storage.getItem("lento.tempo")).toBe("70");
    expect(storage.getItem("lento-preview.tempo")).toBe("80");
    expect(SOUND_CACHE).toBe("lento-preview-sounds-v1");
  });
});
