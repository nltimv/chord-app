import { beforeEach, describe, expect, it } from "vitest";
import { forgetPrefs, loadPrefs, loadSettings, savePrefs } from "./prefs";

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
  removeItem(k: string) { this.data.delete(k); }
}

let store: MemoryStorage;
beforeEach(() => {
  store = new MemoryStorage();
  (globalThis as { localStorage?: unknown }).localStorage = store;
});

describe("prefs", () => {
  it("starts from the defaults", () => {
    expect(loadPrefs("a")).toEqual({
      transpose: 0, capo: 0, simple: true, instrument: "guitar", leftHanded: false, view: "grid",
    });
  });

  it("remembers how chords are shown for every song, and transpose and capo per song", () => {
    savePrefs("a", { transpose: 2, capo: 3, simple: false, instrument: "piano", leftHanded: true, view: "timeline" });
    expect(loadPrefs("b")).toEqual({
      transpose: 0, capo: 0, simple: false, instrument: "piano", leftHanded: true, view: "timeline",
    });
    expect(loadPrefs("a")).toMatchObject({ transpose: 2, capo: 3, simple: false });
    forgetPrefs("a");
    expect(loadPrefs("a")).toMatchObject({ transpose: 0, capo: 0, instrument: "piano" });
  });

  it("keeps no entry for songs without transpose or capo", () => {
    savePrefs("a", { ...loadPrefs("a"), transpose: 1 });
    savePrefs("a", { ...loadPrefs("a"), transpose: 0 });
    expect(store.getItem("chordlark:song:a")).toBeNull();
  });

  it("picks up the older defaults and ignores bad values", () => {
    store.setItem("chordlark:defaults", JSON.stringify({ instrument: "ukulele", leftHanded: true }));
    expect(loadSettings()).toMatchObject({ instrument: "ukulele", leftHanded: true, simple: true });
    store.setItem("chordlark:settings", JSON.stringify({ instrument: "banjo", view: 3, simple: "no" }));
    expect(loadSettings()).toEqual({ simple: true, instrument: "guitar", leftHanded: false, view: "grid" });
    store.setItem("chordlark:song:x", "{not json");
    expect(loadPrefs("x")).toMatchObject({ transpose: 0, capo: 0 });
    store.setItem("chordlark:song:y", JSON.stringify({ transpose: 40, capo: -1 }));
    expect(loadPrefs("y")).toMatchObject({ transpose: 0, capo: 0 });
  });
});
