import { describe, expect, it } from "vitest";
import { chordStrikes, frequency, voicing } from "./chordSound";
import type { ChordSheet } from "./types";

// 120 BPM in 4/4 from 0.5 s: C for two bars, G for one, then no chord, then Am7 to the end.
const beats = Array.from({ length: 20 }, (_, i) => 0.5 + i * 0.5);
const sheet: ChordSheet = {
  version: 1,
  duration_s: 11,
  tempo_bpm: 120,
  beats_per_bar: 4,
  bar_offset: 0,
  key: { tonic: "C", mode: "major", confidence: 0.8 },
  keys: [],
  beats,
  downbeats: [0.5, 2.5, 4.5, 6.5, 8.5],
  chords: [
    { start: 0, end: 0.5, label: "N", confidence: 0.9, alts: [] },
    { start: 0.5, end: 4.5, label: "C:maj", confidence: 0.8, alts: [] },
    { start: 4.5, end: 6.5, label: "G:7/3", confidence: 0.8, alts: [] },
    { start: 6.5, end: 8.5, label: "N", confidence: 0.8, alts: [] },
    { start: 8.5, end: 10.5, label: "A:min7", confidence: 0.8, alts: [] },
  ],
  sections: [],
  made_with: { chords: "test", beats: "test", separation: null, helper: null },
};

describe("the chords played along", () => {
  it("are voiced as a bass note with the chord close above it", () => {
    expect(voicing("C:maj")).toEqual([48, 55, 60, 64]); // C3; G3 C4 E4
    expect(voicing("A:min7")).toEqual([45, 55, 57, 60, 64]); // A2; G3 A3 C4 E4
    expect(voicing("G:7/3")).toEqual([47, 55, 59, 62, 65]); // B2 in the bass
    expect(voicing("N")).toEqual([]);
    expect(voicing("X")).toEqual([]);
    expect(voicing("nonsense")).toEqual([]);
  });

  it("are in the recording's tuning", () => {
    expect(frequency(69)).toBe(440);
    expect(frequency(69, 432)).toBe(432);
    expect(frequency(57, 432)).toBeCloseTo(216);
    expect(frequency(60)).toBeCloseTo(261.63, 2);
  });

  it("are struck where each chord starts and at each bar line, with silence where there's none", () => {
    const strikes = chordStrikes(sheet, false);
    expect(strikes.map((s) => s.t)).toEqual([0, 0.5, 2.5, 4.5, 6.5, 8.5, 10.5]);
    expect(strikes[0].notes).toEqual([]);
    expect(strikes[1].notes).toEqual(strikes[2].notes); // C again at the next bar
    expect(strikes[3].notes).toEqual([47, 55, 59, 62, 65]);
    expect(strikes[4].notes).toEqual([]);
    expect(strikes[6].notes).toEqual([]); // the last chord ends before the song does
  });

  it("follow Simple chords", () => {
    const strikes = chordStrikes(sheet, true);
    expect(strikes[3].notes).toEqual(voicing("G:maj")); // G7/B as G
    expect(strikes[5].notes).toEqual(voicing("A:min"));
  });

  it("are struck only where chords start in songs without bars", () => {
    const free = { ...sheet, beats_per_bar: null, downbeats: [] };
    expect(chordStrikes(free, false).map((s) => s.t)).toEqual([0, 0.5, 4.5, 6.5, 8.5, 10.5]);
  });
});
