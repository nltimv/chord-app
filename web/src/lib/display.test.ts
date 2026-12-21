import { describe, expect, it } from "vitest";
import { keyAt, keyMarks, makeNamer, soundingKeys } from "./display";
import type { ChordSheet } from "./types";

const plain = { transpose: 0, capo: 0, simple: false };
// In A, then from 10 s in B flat (the model names chords with sharps).
const sheet: Pick<ChordSheet, "key" | "keys" | "duration_s"> = {
  duration_s: 20,
  key: { tonic: "A", mode: "major", confidence: 0.8 },
  keys: [
    { start: 0, end: 10, tonic: "A", mode: "major", confidence: 1 },
    { start: 10, end: 20, tonic: "A#", mode: "major", confidence: 1 },
  ],
};

describe("key changes", () => {
  it("spells chords in the key at their time", () => {
    const namer = makeNamer(sheet, plain);
    expect(namer("A#:maj", 2)).toBe("A♯");
    expect(namer("A#:maj", 10)).toBe("B♭");
    expect(namer("D#:maj", 12)).toBe("E♭");
    expect(namer("F:7/3", 12)).toBe("F7/A");
    expect(namer("A#:maj")).toBe("A♯"); // no time: the main key
  });

  it("follows transposing and the capo", () => {
    expect(makeNamer(sheet, { ...plain, transpose: 1 })("A#:maj", 12)).toBe("B");
    expect(makeNamer(sheet, { ...plain, capo: 1 })("D#:maj", 12)).toBe("D");
    expect(makeNamer(sheet, { ...plain, capo: 3 })("A#:maj", 12)).toBe("G");
  });

  it("works for sheets without key regions", () => {
    const old = { key: { tonic: "F", mode: "major" as const, confidence: 0.5 }, duration_s: 20 };
    expect(makeNamer(old, plain)("A#:maj", 3)).toBe("B♭");
    expect(soundingKeys(old, 0)).toBe("F");
    expect(keyMarks(old, 0)).toEqual([{ index: 0, t: 0, name: "F" }]);
    expect(keyMarks({ key: null, duration_s: 20 }, 0)).toEqual([]);
    expect(keyAt(old, 3)?.tonic).toBe("F");
  });

  it("lists the keys and where they change", () => {
    expect(soundingKeys(sheet, 0)).toBe("A → B♭");
    expect(soundingKeys(sheet, 2)).toBe("B → C");
    expect(keyMarks(sheet, 0)).toEqual([{ index: 0, t: 0, name: "A" }, { index: 1, t: 10, name: "B♭" }]);
    expect(keyMarks(sheet, -1).map((m) => m.name)).toEqual(["A♭", "A"]);
    expect(keyAt(sheet, 9.99)?.tonic).toBe("A");
    expect(keyAt(sheet, 10)?.tonic).toBe("A#");
  });
});

describe("keys with two names", () => {
  const cs = { key: { tonic: "C#", mode: "major" as const, confidence: 1 }, duration_s: 20 };
  const cb = { key: { tonic: "Cb", mode: "major" as const, confidence: 1 }, duration_s: 20 };

  it("spell chords as the key is written", () => {
    const n = makeNamer(cs, plain);
    expect([n("C#:maj"), n("F#:maj"), n("G#:7"), n("A#:min"), n("F:min")]).toEqual(["C♯", "F♯", "G♯7", "A♯m", "E♯m"]);
    const b = makeNamer(cb, plain);
    expect([b("B:maj"), b("E:maj"), b("F#:maj"), b("G#:min")]).toEqual(["C♭", "F♭", "G♭", "A♭m"]);
  });

  it("are named that way, also when transposed", () => {
    expect(soundingKeys(cs, 0)).toBe("C♯");
    expect(soundingKeys(cb, 0)).toBe("C♭");
    expect(keyMarks(cs, 5)[0].name).toBe("F♯"); // up a fourth: F♯, not G♭
    expect(keyMarks(cs, 2)[0].name).toBe("E♭"); // D♯ major isn't a key anyone writes
    expect(keyMarks(cb, -5)[0].name).toBe("G♭");
    expect(makeNamer(cs, { ...plain, transpose: 5 })("C#:maj")).toBe("F♯");
  });
});
