import { describe, expect, it } from "vitest";
import {
  addKeyChange, keyRegions, moveKeyChange, regionAt, removeKeyChange, setRegionKey,
} from "./keys";
import { stepBeats } from "./sheet";
import type { ChordSheet } from "./types";

const base: ChordSheet = {
  version: 1, duration_s: 40, tempo_bpm: 120, beats_per_bar: 4, bar_offset: 0,
  key: { tonic: "C", mode: "major", confidence: 0.7 },
  keys: [],
  beats: Array.from({ length: 80 }, (_, i) => i * 0.5),
  downbeats: Array.from({ length: 20 }, (_, i) => i * 2),
  chords: [{ start: 0, end: 40, label: "C:maj", confidence: 0.9, alts: [] }],
  sections: [],
  made_with: { chords: null, beats: null, separation: null, helper: null },
};

// C major, then D♭ major from 16 s.
const modulating: ChordSheet = {
  ...base,
  keys: [
    { start: 0, end: 16, tonic: "C", mode: "major", confidence: 0.8 },
    { start: 16, end: 40, tonic: "Db", mode: "major", confidence: 0.6 },
  ],
  key: { tonic: "Db", mode: "major", confidence: 0.6 },
};

const brief = (s: ChordSheet) => keyRegions(s).map((k) => `${k.start}-${k.end} ${k.tonic} ${k.mode}`);

describe("key regions", () => {
  it("are the key regions, or one region in the song's key", () => {
    expect(brief(modulating)).toEqual(["0-16 C major", "16-40 Db major"]);
    expect(brief(base)).toEqual(["0-40 C major"]);
    expect(keyRegions({ ...base, key: null })).toEqual([]);
    expect(keyRegions({ ...base, keys: undefined })).toHaveLength(1); // older sheets
  });

  it("finds the region at a time", () => {
    const r = keyRegions(modulating);
    expect(regionAt(r, 0)).toBe(0);
    expect(regionAt(r, 15.99)).toBe(0);
    expect(regionAt(r, 16)).toBe(1);
    expect(regionAt(r, 40)).toBe(1);
  });
});

describe("editing keys", () => {
  it("changes the song's key while it has one", () => {
    const s = setRegionKey(base, 0, 9, "minor");
    expect(s.key).toEqual({ tonic: "A", mode: "minor", confidence: 1 });
    expect(s.keys).toEqual([]);
    expect(setRegionKey(s, 0, 9, "minor")).toBe(s);
  });

  it("spells the key note as the key is written", () => {
    expect(setRegionKey(base, 0, 1, "major").key?.tonic).toBe("Db");
    expect(setRegionKey(base, 0, 1, "minor").key?.tonic).toBe("C#");
    expect(setRegionKey(base, 0, 10, "major").key?.tonic).toBe("Bb");
  });

  it("writes a key with two names the way asked", () => {
    const cs = setRegionKey(base, 0, 1, "major", "#");
    expect(cs.key).toEqual({ tonic: "C#", mode: "major", confidence: 1 });
    expect(setRegionKey(cs, 0, 1, "major", "#")).toBe(cs);
    expect(setRegionKey(cs, 0, 1, "major").key?.tonic).toBe("Db"); // back to the usual name
    expect(setRegionKey(base, 0, 11, "major", "b").key?.tonic).toBe("Cb");
    expect(setRegionKey(base, 0, 8, "minor", "b").key?.tonic).toBe("Ab");
    expect(setRegionKey(base, 0, 2, "major", "#").key?.tonic).toBe("D"); // only one name
  });

  it("changes one key region and picks the main key again", () => {
    const s = setRegionKey(modulating, 0, 2, "major");
    expect(brief(s)).toEqual(["0-16 D major", "16-40 Db major"]);
    expect(s.key?.tonic).toBe("Db"); // still most of the song
    const t = setRegionKey(modulating, 1, 0, "major");
    expect(t.key).toEqual({ tonic: "C", mode: "major", confidence: 1 });
  });

  it("adds a key change in the key it was in", () => {
    const s = addKeyChange(base, 8);
    expect(brief(s)).toEqual(["0-8 C major", "8-40 C major"]);
    expect(s.key?.tonic).toBe("C");
    expect(addKeyChange(s, 8)).toBe(s); // a key already starts there
    expect(addKeyChange(base, 0)).toBe(base);
    expect(addKeyChange(base, 40)).toBe(base);
    expect(brief(addKeyChange(modulating, 30))).toEqual(["0-16 C major", "16-30 Db major", "30-40 Db major"]);
  });

  it("removes a key change: the key before it carries on", () => {
    const s = removeKeyChange(modulating, 1);
    expect(s.keys).toEqual([]);
    expect(s.key).toEqual({ tonic: "C", mode: "major", confidence: 0.8 });
    expect(removeKeyChange(modulating, 0)).toBe(modulating);
    const three = addKeyChange(modulating, 30);
    expect(brief(removeKeyChange(three, 1))).toEqual(["0-30 C major", "30-40 Db major"]);
  });

  it("moves a key change, but not past the changes around it", () => {
    expect(brief(moveKeyChange(modulating, 1, 14))).toEqual(["0-14 C major", "14-40 Db major"]);
    expect(moveKeyChange(modulating, 1, 0)).toBe(modulating);
    expect(moveKeyChange(modulating, 1, 40)).toBe(modulating);
    expect(moveKeyChange(modulating, 1, 16)).toBe(modulating);
    expect(moveKeyChange(modulating, 0, 2)).toBe(modulating); // the first key starts the song
    // Moving the main key's change makes C the key most of the song is in.
    expect(moveKeyChange(modulating, 1, 30).key?.tonic).toBe("C");
  });
});

describe("stepping by beats", () => {
  const beats = [1, 1.5, 2, 2.5, 3];
  it("steps from a beat", () => {
    expect(stepBeats(beats, 2, 1, 4)).toBe(2.5);
    expect(stepBeats(beats, 2, -2, 4)).toBe(1);
    expect(stepBeats(beats, 2, 4, 4)).toBeNull();
    expect(stepBeats(beats, 1, -1, 4)).toBeNull();
  });
  it("steps from between beats to the beats around it first", () => {
    expect(stepBeats(beats, 2.2, 1, 4)).toBe(2.5);
    expect(stepBeats(beats, 2.2, -1, 4)).toBe(2);
    expect(stepBeats(beats, 0.5, 1, 4)).toBe(1);
  });
  it("steps by seconds without beats", () => {
    expect(stepBeats([], 10, -5, 20)).toBe(5);
    expect(stepBeats([], 18, 5, 20)).toBeNull();
  });
});
