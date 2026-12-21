import { describe, expect, it } from "vitest";
import {
  addBeatAfter, addBeatBefore, barLength, barLines, barTempo, beatLengths, doubleBeats, estimateTempo, evenOut, evenOutAtTempo,
  halfBeatLater, halveBeats, moveBarLines, nudgeBeats, nudgeStep, removeBeats, sameBeats, setBarLength,
  spanTempo, startBarAt, tempoHint, unevenBeats, wholeSong, type Fix, type Span,
} from "./beats";
import { sheetBars } from "./sheet";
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

const all = (s: ChordSheet): Span => wholeSong(s);
/** A fix that changed something, checked against the invariants. */
function ok(r: Fix | null): Fix {
  expect(r).not.toBeNull();
  valid(r!.sheet);
  return r!;
}
const seg = (start: number, end: number, label: string) => ({ start, end, label, confidence: 0.8, alts: [] as [string, number][] });

// Bars 1-2 at 120 BPM, bar 3 found at half the speed (four beats a second apart), bar 4 at 120.
const slow: ChordSheet = {
  ...base,
  duration_s: 11,
  keys: [],
  beats: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5.5, 6.5, 7.5, 8.5, 9, 9.5, 10],
  downbeats: [0.5, 2.5, 4.5, 8.5],
  chords: [seg(0, 0.5, "N"), seg(0.5, 4.5, "C:maj"), seg(4.5, 6.5, "G:maj"), seg(6.5, 8.5, "D:maj"), seg(8.5, 11, "A:maj")],
};

// Bars 1-2 at 120 BPM, then two bars found at twice the speed, then a bar at 120.
const fast: ChordSheet = {
  ...base,
  keys: [],
  beats: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 4.75, 5, 5.25, 5.5, 5.75, 6, 6.25, 6.5, 7, 7.5, 8],
  downbeats: [0.5, 2.5, 4.5, 5.5, 6.5],
  chords: [seg(0, 0.5, "N"), seg(0.5, 4.5, "C:maj"), seg(4.5, 4.75, "G:maj"), seg(4.75, 6.5, "D:maj"), seg(6.5, 9, "A:maj")],
};

describe("tempo", () => {
  it("is worked out from the beats, as the backend does", () => {
    expect(estimateTempo(beats)).toBe(120);
    expect(estimateTempo([0, 0.6, 1.2, 1.8, 3.0])).toBe(100); // one missed beat is left out
    expect(estimateTempo([1])).toBeNull();
  });

  it("is known for a stretch and for each bar", () => {
    expect(spanTempo(beats, all(base))).toBeCloseTo(120);
    expect(spanTempo(slow.beats, { from: 8, to: 11 })).toBeCloseTo(60);
    expect(spanTempo(beats, { from: 15, to: 15 })).toBeNull(); // the last beat has no length
    expect(sheetBars(slow).map((b) => Math.round(barTempo(slow.beats, b)!))).toEqual([120, 120, 60, 120]);
    expect(beatLengths(beats)).toEqual(Array(16).fill(0.5));
  });

  it("hints at twice or half as many beats", () => {
    expect(tempoHint(slow, { from: 8, to: 11 })).toBe("half");
    expect(tempoHint(fast, { from: 8, to: 15 })).toBe("double");
    expect(tempoHint(base, { from: 4, to: 11 })).toBeNull();
    expect(tempoHint(slow, { from: 8, to: 10 })).toBeNull(); // too short to tell
  });

  it("finds the uneven beats", () => {
    expect(unevenBeats(beats).some(Boolean)).toBe(false);
    const wobbly = [...beats];
    wobbly[6] = 3.7;
    const u = unevenBeats(wobbly);
    expect(u[5]).toBe(true); // 3.0 to 3.7
    expect(u[6]).toBe(true); // 3.7 to 4.0
    expect(u.filter(Boolean)).toHaveLength(2);
    // A missed beat: the one before the gap.
    const missed = [...beats.slice(0, 6), ...beats.slice(7)];
    expect(unevenBeats(missed).map((u, i) => (u ? i : -1)).filter((i) => i >= 0)).toEqual([5]);
    // Where the tempo changes, no beat is uneven: each is like the beats on one side.
    expect(unevenBeats(slow.beats).some(Boolean)).toBe(false);
    expect(unevenBeats(fast.beats).some(Boolean)).toBe(false);
  });
});

describe("beats per bar", () => {
  it("draws bar lines every n beats from the first one, for the whole song", () => {
    const { sheet: s } = ok(setBarLength(base, all(base), 3));
    expect(s.beats_per_bar).toBe(3);
    expect(barLines(s)).toEqual([0, 3, 6, 9, 12, 15]);
    expect(starts(s)).toEqual(starts(base)); // the chords don't move
  });

  it("keeps the bar lines as they were moved", () => {
    const { sheet: moved } = ok(moveBarLines(base, all(base), 1));
    expect(barLines(moved)).toEqual([1, 5, 9, 13]);
    expect(barLines(ok(setBarLength(moved, all(moved), 2)).sheet)).toEqual([1, 3, 5, 7, 9, 11, 13, 15]);
  });

  it("changes only the bars of a stretch, and the bar after it starts as before", () => {
    const { sheet: s, span } = ok(setBarLength(base, { from: 8, to: 13 }, 3));
    expect(barLines(s)).toEqual([0, 4, 8, 11, 14]);
    expect(s.beats_per_bar).toBe(4); // the song is still in 4
    expect(span).toEqual({ from: 8, to: 13 });
    expect(barLength(s, span)).toBe(3);
    expect(barLength(base, { from: 4, to: 7 })).toBe(4);
  });

  it("stays between 2 and 12, and needs bar lines", () => {
    expect(ok(setBarLength(base, all(base), 1)).sheet.beats_per_bar).toBe(2);
    expect(ok(setBarLength(base, all(base), 13)).sheet.beats_per_bar).toBe(12);
    expect(setBarLength(base, all(base), 4)).toBeNull();
    const noMeter = { ...base, beats_per_bar: null, downbeats: [] };
    expect(setBarLength(noMeter, all(noMeter), 4)).toBeNull();
    expect(barLength(noMeter, all(noMeter))).toBeNull();
  });

  it("gives a song without bar lines bars from a chosen beat", () => {
    const { sheet: s } = ok(startBarAt({ ...base, beats_per_bar: null, downbeats: [] }, 0));
    expect(s.beats_per_bar).toBe(4);
    expect(barLines(s)).toEqual([0, 4, 8, 12]);
  });
});

describe("bar lines", () => {
  it("move a beat within the stretch; the ones outside it stay", () => {
    expect(barLines(ok(moveBarLines(base, { from: 4, to: 15 }, 1)).sheet)).toEqual([0, 5, 9, 13]);
    expect(barLines(ok(moveBarLines(base, { from: 4, to: 7 }, -1)).sheet)).toEqual([0, 3, 8, 12]);
    expect(moveBarLines(base, { from: 5, to: 6 }, 1)).toBeNull(); // no bar line there
  });

  it("move for the whole song like a bar offset, and back", () => {
    const { sheet: early } = ok(moveBarLines(base, all(base), -1));
    expect(barLines(early)).toEqual([3, 7, 11, 15]); // a pickup of three beats
    const { sheet: back } = ok(moveBarLines(early, all(early), 1));
    expect(barLines(back)).toEqual([0, 4, 8, 12]);
  });
});

describe("twice or half as many beats", () => {
  it("adds a beat between each two, and bars of the same length", () => {
    const { sheet: s, span } = ok(doubleBeats(base));
    expect(s.beats).toHaveLength(32);
    expect(span).toEqual({ from: 0, to: 31 });
    expect(s.beats.slice(0, 3)).toEqual([0.5, 0.75, 1]);
    expect(s.beats.at(-1)).toBe(8.25);
    // Not past the end of the song.
    expect(doubleBeats({ ...base, duration_s: 8.2 })!.sheet.beats).toHaveLength(31);
    expect(s.tempo_bpm).toBe(240);
    expect(barLines(s)).toEqual([0, 4, 8, 12, 16, 20, 24, 28]);
    expect(starts(s)).toEqual(starts(base));
  });

  it("doubles a stretch found at half the speed, leaving the rest as it was", () => {
    const { sheet: s, span } = ok(doubleBeats(slow, { from: 8, to: 11 }));
    expect(s.beats).toEqual([0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10]);
    expect(span).toEqual({ from: 8, to: 15 });
    expect(barLines(s)).toEqual([0, 4, 8, 12, 16]); // the slow bar is two bars now
    expect(starts(s)).toEqual(starts(slow));
    expect(s.tempo_bpm).toBe(120);
    expect(unevenBeats(s.beats).some(Boolean)).toBe(false);
  });

  it("keeps every other beat, on the bar lines' side", () => {
    const { sheet: s } = ok(halveBeats(base));
    expect(s.beats).toEqual([0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5]);
    expect(s.tempo_bpm).toBe(60);
    expect(barLines(s)).toEqual([0, 4]);
    expect(starts(s)).toEqual(starts(base));
  });

  it("halves a stretch found at twice the speed", () => {
    const { sheet: s, span } = ok(halveBeats(fast, { from: 8, to: 15 }));
    expect(s.beats).toEqual(base.beats);
    expect(span).toEqual({ from: 8, to: 11 });
    expect(barLines(s)).toEqual([0, 4, 8, 12]);
    // D changed on a beat that went (4.75): it changes on the next one.
    expect(starts(s)).toEqual([0, 0.5, 4.5, 5, 6.5]);
  });

  it("moves a chord on a dropped beat to the next beat", () => {
    const { sheet: s } = ok(halveBeats({
      ...base,
      chords: [
        { start: 0, end: 1, label: "C:maj", confidence: 1, alts: [] },
        { start: 1, end: 9, label: "G:maj", confidence: 1, alts: [] },
      ],
    }));
    expect(starts(s)).toEqual([0, 1.5]);
  });

  it("undo each other", () => {
    const back = ok(halveBeats(ok(doubleBeats(base)).sheet)).sheet;
    expect(back.beats).toEqual(base.beats);
    expect(barLines(back)).toEqual(barLines(base));
    expect(sameBeats(back, base)).toBe(true);
    const fixed = ok(halveBeats(ok(doubleBeats(slow, { from: 8, to: 11 })).sheet, { from: 8, to: 15 })).sheet;
    expect(sameBeats(fixed, slow)).toBe(true);
  });

  it("need a beat to work on", () => {
    expect(halveBeats(base, { from: 3, to: 3 })).toBeNull();
    expect(doubleBeats({ ...base, beats: [1], downbeats: [] })).toBeNull();
  });
});

describe("evening out", () => {
  const wobbly: ChordSheet = {
    ...base,
    beats: beats.map((t, i) => (i === 5 ? 3.15 : i === 6 ? 3.4 : i === 7 ? 4.1 : t)),
    chords: [seg(0, 0.5, "N"), seg(0.5, 3.4, "C:maj"), seg(3.4, 9, "G:maj")],
  };

  it("spaces the beats evenly between the first and the beat after the stretch", () => {
    const { sheet: s, span } = ok(evenOut(wobbly, { from: 4, to: 7 }));
    expect(s.beats).toEqual(base.beats);
    expect(span).toEqual({ from: 4, to: 7 });
    expect(starts(s)).toEqual([0, 0.5, 3.5]); // G stays on its beat
    expect(barLines(s)).toEqual([0, 4, 8, 12]);
    expect(evenOut(base, { from: 4, to: 7 })).toBeNull(); // already even
  });

  it("makes one more beat where one was missed", () => {
    const missed = ok(removeBeats(base, { from: 6, to: 6 })).sheet;
    expect(barLines(missed)).toEqual([0, 4, 7, 11]);
    const { sheet: s, span } = ok(evenOut(missed, { from: 4, to: 6 }, 4));
    expect(s.beats).toEqual(base.beats);
    expect(span).toEqual({ from: 4, to: 7 });
    expect(barLines(s)).toEqual([0, 4, 8, 12]);
  });

  it("uses the first and the last beat at the end of the song", () => {
    const end = { ...base, beats: beats.map((t, i) => (i === 14 ? 7.6 : t)) };
    expect(ok(evenOut(end, { from: 12, to: 15 })).sheet.beats).toEqual(base.beats);
    expect(evenOut(base, { from: 15, to: 15 }, 2)).toBeNull();
  });

  it("spaces the beats at a set tempo from the first one", () => {
    // Wobbly beats in a 120 BPM song: at 120, they're even again.
    const { sheet: s, span } = ok(evenOutAtTempo(wobbly, { from: 4, to: 7 }, 120));
    expect(s.beats).toEqual(base.beats);
    expect(span).toEqual({ from: 4, to: 7 });
    expect(starts(s)).toEqual([0, 0.5, 3.5]);
    expect(evenOutAtTempo(base, { from: 4, to: 7 }, 120)).toBeNull(); // already there
    expect(evenOutAtTempo(base, { from: 4, to: 7 }, 10)).toBeNull(); // too slow to be a beat
  });

  it("fits as many beats at the tempo as best fill the stretch, and keeps the beat after it", () => {
    // Bars 1–2 at 100 BPM: 4 s from the first beat to bar 3 holds about 6.7 beats of 0.6 s, so 7.
    const { sheet: s, span } = ok(evenOutAtTempo(base, { from: 0, to: 7 }, 100));
    expect(s.beats.slice(0, 8)).toEqual([0.5, 1.1, 1.7, 2.3, 2.9, 3.5, 4.1, 4.5]);
    expect(s.beats.slice(7)).toEqual(base.beats.slice(8)); // from bar 3 on, nothing moved
    expect(span).toEqual({ from: 0, to: 6 });
    expect(barLines(s)).toEqual([0, 3, 7, 11]); // bar 2 starts on the new beat nearest to 2.5 s
  });

  it("goes on at the tempo to about the last beat at the end of the song", () => {
    const { sheet: s } = ok(evenOutAtTempo(base, all(base), 125));
    expect(s.beats).toHaveLength(17); // 7.5 s from the first beat to the last is 15.6 beats of 0.48 s
    expect(s.beats[16]).toBeCloseTo(8.18, 3);
    expect(s.tempo_bpm).toBeCloseTo(125, 0);
  });
});

describe("moving beats", () => {
  it("moves a stretch a little; chords on its beats go with them", () => {
    expect(nudgeStep(base, { from: 4, to: 7 })).toBe(0.05);
    const { sheet: s } = ok(nudgeBeats(base, { from: 4, to: 7 }, 1));
    expect(s.beats.slice(3, 9)).toEqual([2, 2.55, 3.05, 3.55, 4.05, 4.5]);
    expect(starts(s)).toEqual([0, 0.5, 2.55, 4.5, 6.5]);
    expect(barLines(s)).toEqual(barLines(base));
    expect(ok(nudgeBeats(base, all(base), -1)).sheet.beats[0]).toBe(0.45);
  });

  it("doesn't move a beat onto its neighbour or out of the song", () => {
    const close = { ...base, beats: beats.map((t, i) => (i === 4 ? 2.97 : t)), chords: [seg(0, 9, "C:maj")], keys: [] };
    expect(nudgeBeats(close, { from: 4, to: 4 }, 1)).toBeNull();
    const early = { ...base, beats: [0.02, ...beats.slice(1)], chords: [seg(0, 9, "C:maj")], keys: [] };
    expect(nudgeBeats(early, { from: 0, to: 3 }, -1)).toBeNull();
  });

  it("moves the beats, the bar lines and the chords half a beat later", () => {
    const { sheet: s } = ok(halfBeatLater(base));
    expect(s.beats.slice(0, 2)).toEqual([0.75, 1.25]);
    expect(s.beats).toHaveLength(16); // the last one still fits (8.25 < 9)
    expect(barLines(s)).toEqual(barLines(base));
    expect(starts(s)).toEqual([0, 0.75, 2.75, 4.75, 6.75]);
    expect(s.keys!.map((k) => k.start)).toEqual([0, 4.75]);
  });

  it("moves just a stretch half a beat later", () => {
    const { sheet: s } = ok(halfBeatLater(base, { from: 4, to: 7 }));
    expect(s.beats.slice(3, 9)).toEqual([2, 2.75, 3.25, 3.75, 4.25, 4.5]);
    expect(starts(s)).toEqual([0, 0.5, 2.75, 4.5, 6.5]);
  });

  it("drops the last beat if it would be past the end", () => {
    const s = ok(halfBeatLater({ ...base, duration_s: 8.2, keys: [], chords: [{ start: 0, end: 8.2, label: "C:maj", confidence: 1, alts: [] }] })).sheet;
    expect(s.beats).toHaveLength(15);
  });
});

describe("one beat at a time", () => {
  it("starts a bar on the chosen beat, keeping the bars before it", () => {
    const { sheet: s } = ok(startBarAt(base, 9));
    expect(barLines(s)).toEqual([0, 4, 8, 9, 13]);
    expect(startBarAt(s, 9)).toBeNull();
  });

  it("removes a beat: its bar gets shorter, the bars after stay", () => {
    const { sheet: s, span } = ok(removeBeats(base, { from: 5, to: 5 }));
    expect(s.beats).toHaveLength(15);
    expect(s.beats).not.toContain(3);
    expect(barLines(s)).toEqual([0, 4, 7, 11]);
    expect(s.downbeats).toEqual(base.downbeats);
    expect(span).toEqual({ from: 5, to: 5 });
  });

  it("moves a chord that changed on a removed beat to the next beat", () => {
    const { sheet: s } = ok(removeBeats(base, { from: 4, to: 4 })); // 2.5, where G starts and a bar line is
    expect(starts(s)).toEqual([0, 0.5, 3, 4.5, 6.5]);
    expect(s.downbeats).toContain(3);
  });

  it("removes a stretch of beats", () => {
    const { sheet: s } = ok(removeBeats(base, { from: 4, to: 5 }));
    expect(s.beats).toHaveLength(14);
    expect(starts(s)).toEqual([0, 0.5, 3.5, 4.5, 6.5]);
    expect(barLines(s)).toEqual([0, 4, 6, 10]);
    expect(removeBeats(base, { from: 1, to: 15 })).toBeNull(); // a song keeps two beats
  });

  it("adds a beat halfway to the next: its bar gets longer", () => {
    const { sheet: s } = ok(addBeatAfter(base, 5));
    expect(s.beats).toContain(3.25);
    expect(barLines(s)).toEqual([0, 4, 9, 13]);
    expect(s.downbeats).toEqual(base.downbeats);
  });

  it("adds a beat after the last one if there is room", () => {
    expect(ok(addBeatAfter(base, 15)).sheet.beats.at(-1)).toBe(8.5);
    expect(addBeatAfter({ ...base, duration_s: 8.4 }, 15)).toBeNull();
  });

  it("adds a beat before the first one", () => {
    const { sheet: s, span } = ok(addBeatBefore(base));
    expect(s.beats[0]).toBe(0);
    expect(span).toEqual({ from: 1, to: 1 }); // the same beat as before
    expect(barLines(s)).toEqual([1, 5, 9, 13]);
    expect(addBeatBefore(s)).toBeNull(); // no room before 0
  });
});

describe("comparing beats", () => {
  it("notices any change to the beats or the bar lines", () => {
    expect(sameBeats(base, { ...base })).toBe(true);
    expect(sameBeats(base, ok(moveBarLines(base, all(base), 1)).sheet)).toBe(false);
    expect(sameBeats(base, ok(removeBeats(base, { from: 3, to: 3 })).sheet)).toBe(false);
    expect(sameBeats(base, ok(setBarLength(base, all(base), 3)).sheet)).toBe(false);
  });
});
