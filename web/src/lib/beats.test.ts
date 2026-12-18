import { describe, expect, it } from "vitest";
import {
  addBeatAfter, addBeatBefore, barLines, doubleBeats, estimateTempo, halveBeats, removeBeat, sameBeats,
  setBeatsPerBar, shiftHalfBeat, startBarAt,
} from "./beats";
import { moveBarLines } from "./sheet";
import type { ChordSheet } from "./types";

// 120 BPM in 4/4: 16 beats from 0.5 s, a bar line every 4 beats, one chord per bar.
const beats = Array.from({ length: 16 }, (_, i) => 0.5 + i * 0.5);
const base: ChordSheet = {
  version: 1,
  duration_s: 9,
  tempo_bpm: 120,
  beats_per_bar: 4,
  bar_offset: 0,
  key: { tonic: "C", mode: "major", confidence: 0.8 },
  keys: [
    { start: 0, end: 4.5, tonic: "C", mode: "major", confidence: 0.8 },
    { start: 4.5, end: 9, tonic: "D", mode: "major", confidence: 0.8 },
  ],
  beats,
  downbeats: [0.5, 2.5, 4.5, 6.5],
  chords: [
    { start: 0, end: 0.5, label: "N", confidence: 0.9, alts: [] },
    { start: 0.5, end: 2.5, label: "C:maj", confidence: 0.8, alts: [] },
    { start: 2.5, end: 4.5, label: "G:maj", confidence: 0.8, alts: [] },
    { start: 4.5, end: 6.5, label: "D:maj", confidence: 0.8, alts: [] },
    { start: 6.5, end: 9, label: "A:maj", confidence: 0.8, alts: [] },
  ],
  sections: [],
  made_with: { chords: "test", beats: "test", separation: null, helper: null },
};

const starts = (s: ChordSheet) => s.chords.map((c) => c.start);

/** The invariants every fix must keep: the backend's checks, and chords on beats. */
function valid(s: ChordSheet) {
  for (let i = 1; i < s.beats.length; i++) expect(s.beats[i]).toBeGreaterThan(s.beats[i - 1]);
  expect(s.beats.every((t) => t >= 0 && t <= s.duration_s)).toBe(true);
  for (const d of s.downbeats) expect(s.beats).toContain(d);
  expect(s.bar_offset).toBe(0);
  s.chords.forEach((c, i) => {
    expect(c.end).toBeGreaterThan(c.start);
    if (i > 0) expect(c.start).toBeCloseTo(s.chords[i - 1].end, 6);
    if (c.start > 0) expect(s.beats).toContain(c.start);
  });
  expect(s.chords[0].start).toBe(0);
  expect(s.chords[s.chords.length - 1].end).toBe(s.duration_s);
}

describe("tempo", () => {
  it("is worked out from the beats, as the backend does", () => {
    expect(estimateTempo(beats)).toBe(120);
    expect(estimateTempo([0, 0.6, 1.2, 1.8, 3.0])).toBe(100); // one missed beat is left out
    expect(estimateTempo([1])).toBeNull();
  });
});

describe("beats per bar", () => {
  it("draws bar lines every n beats from the first one", () => {
    const s = setBeatsPerBar(base, 3);
    valid(s);
    expect(s.beats_per_bar).toBe(3);
    expect(barLines(s)).toEqual([0, 3, 6, 9, 12, 15]);
    expect(starts(s)).toEqual(starts(base)); // the chords don't move
  });

  it("keeps a bar offset as it was shown", () => {
    const moved = moveBarLines(base, 1);
    expect(barLines(moved)).toEqual([1, 5, 9, 13]);
    expect(barLines(setBeatsPerBar(moved, 2))).toEqual([1, 3, 5, 7, 9, 11, 13, 15]);
  });

  it("gives a song without a meter bar lines from the first beat", () => {
    const s = setBeatsPerBar({ ...base, beats_per_bar: null, downbeats: [] }, 4);
    expect(barLines(s)).toEqual([0, 4, 8, 12]);
  });

  it("stays between 2 and 12", () => {
    expect(setBeatsPerBar(base, 1).beats_per_bar).toBe(2);
    expect(setBeatsPerBar(base, 13).beats_per_bar).toBe(12);
  });
});

describe("twice or half as many beats", () => {
  it("adds a beat between each two, and bars of the same length", () => {
    const s = doubleBeats(base);
    valid(s);
    expect(s.beats).toHaveLength(32);
    expect(s.beats.slice(0, 3)).toEqual([0.5, 0.75, 1]);
    expect(s.beats.at(-1)).toBe(8.25);
    // Not past the end of the song.
    expect(doubleBeats({ ...base, duration_s: 8.2 }).beats).toHaveLength(31);
    expect(s.tempo_bpm).toBe(240);
    expect(barLines(s)).toEqual([0, 4, 8, 12, 16, 20, 24, 28]);
    expect(starts(s)).toEqual(starts(base));
  });

  it("keeps every other beat, on the bar lines' side", () => {
    const s = halveBeats(base);
    valid(s);
    expect(s.beats).toEqual([0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5]);
    expect(s.tempo_bpm).toBe(60);
    expect(barLines(s)).toEqual([0, 4]);
    expect(starts(s)).toEqual(starts(base));
  });

  it("moves a chord on a dropped beat to the next beat", () => {
    const s = halveBeats({
      ...base,
      chords: [
        { start: 0, end: 1, label: "C:maj", confidence: 1, alts: [] },
        { start: 1, end: 9, label: "G:maj", confidence: 1, alts: [] },
      ],
    });
    valid(s);
    expect(starts(s)).toEqual([0, 1.5]);
  });

  it("undoes each other", () => {
    const back = halveBeats(doubleBeats(base));
    expect(back.beats).toEqual(base.beats);
    expect(barLines(back)).toEqual(barLines(base));
    expect(sameBeats(back, base)).toBe(true);
  });
});

describe("half a beat later", () => {
  it("moves the beats, the bar lines and the chords with them", () => {
    const s = shiftHalfBeat(base);
    valid(s);
    expect(s.beats.slice(0, 2)).toEqual([0.75, 1.25]);
    expect(s.beats).toHaveLength(16); // the last one still fits (8.25 < 9)
    expect(barLines(s)).toEqual(barLines(base));
    expect(starts(s)).toEqual([0, 0.75, 2.75, 4.75, 6.75]);
    expect(s.keys!.map((k) => k.start)).toEqual([0, 4.75]);
  });

  it("drops the last beat if it would be past the end", () => {
    const s = shiftHalfBeat({ ...base, duration_s: 8.2, keys: [], chords: [{ start: 0, end: 8.2, label: "C:maj", confidence: 1, alts: [] }] });
    valid(s);
    expect(s.beats).toHaveLength(15);
  });
});

describe("one beat at a time", () => {
  it("starts a bar on the chosen beat, keeping the bars before it", () => {
    const s = startBarAt(base, 9);
    valid(s);
    expect(barLines(s)).toEqual([0, 4, 8, 9, 13]);
    expect(startBarAt(s, 9)).toBe(s);
  });

  it("removes a beat: its bar gets shorter, the bars after stay", () => {
    const s = removeBeat(base, 5);
    valid(s);
    expect(s.beats).toHaveLength(15);
    expect(s.beats).not.toContain(3);
    expect(barLines(s)).toEqual([0, 4, 7, 11]);
    expect(s.downbeats).toEqual(base.downbeats);
  });

  it("moves a chord that changed on a removed beat to the next beat", () => {
    const s = removeBeat(base, 4); // 2.5, where G starts and a bar line is
    valid(s);
    expect(starts(s)).toEqual([0, 0.5, 3, 4.5, 6.5]);
    expect(s.downbeats).toContain(3);
  });

  it("adds a beat halfway to the next: its bar gets longer", () => {
    const s = addBeatAfter(base, 5);
    valid(s);
    expect(s.beats).toContain(3.25);
    expect(barLines(s)).toEqual([0, 4, 9, 13]);
    expect(s.downbeats).toEqual(base.downbeats);
  });

  it("adds a beat after the last one if there is room", () => {
    expect(addBeatAfter(base, 15).beats.at(-1)).toBe(8.5);
    expect(addBeatAfter({ ...base, duration_s: 8.4 }, 15).beats).toHaveLength(16);
  });

  it("adds a beat before the first one", () => {
    const s = addBeatBefore(base);
    valid(s);
    expect(s.beats[0]).toBe(0);
    expect(barLines(s)).toEqual([1, 5, 9, 13]);
    expect(addBeatBefore(s)).toBe(s); // no room before 0
  });
});

describe("comparing beats", () => {
  it("notices any change to the beats or the bar lines", () => {
    expect(sameBeats(base, { ...base })).toBe(true);
    expect(sameBeats(base, moveBarLines(base, 1))).toBe(false);
    expect(sameBeats(base, removeBeat(base, 3))).toBe(false);
    expect(sameBeats(base, setBeatsPerBar(base, 3))).toBe(false);
  });
});
