import { describe, expect, it } from "vitest";
import { exportFilename, exportUrl } from "./export";
import { pianoVoicing, fretShapes } from "./diagrams";
import {
  beatIndex, chordIndexAt, gridBars, lastAtOrBefore, moveChordStart, nudgeChord, placeOf,
  removeChange, setLabel, setRange, splitAt, uniqueLabels,
} from "./sheet";
import type { ChordSheet } from "./types";

const sheet: ChordSheet = {
  version: 1,
  duration_s: 10,
  tempo_bpm: 120,
  beats_per_bar: 4,
  bar_offset: 0,
  key: { tonic: "C", mode: "major", confidence: 0.8 },
  beats: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5],
  downbeats: [0.5, 2.5, 4.5],
  chords: [
    { start: 0, end: 0.5, label: "N", confidence: 0.9, alts: [] },
    { start: 0.5, end: 2.5, label: "C:maj", confidence: 0.8, alts: [["A:min", 0.1]] },
    { start: 2.5, end: 4.5, label: "G:maj", confidence: 0.4, alts: [["E:min", 0.3]] },
    { start: 4.5, end: 10, label: "A:min", confidence: 0.7, alts: [] },
  ],
  sections: [],
  made_with: { chords: "test", beats: null, separation: null, helper: null },
};

describe("current-chord lookup", () => {
  it("finds the chord sounding at a time", () => {
    expect(chordIndexAt(sheet.chords, 0)).toBe(0);
    expect(chordIndexAt(sheet.chords, 0.5)).toBe(1);
    expect(chordIndexAt(sheet.chords, 2.49)).toBe(1);
    expect(chordIndexAt(sheet.chords, 2.5)).toBe(2);
    expect(chordIndexAt(sheet.chords, 9.99)).toBe(3);
    expect(chordIndexAt(sheet.chords, 10.5)).toBe(-1);
  });
  it("finds the current beat", () => {
    expect(lastAtOrBefore(sheet.beats, 0.2)).toBe(-1);
    expect(lastAtOrBefore(sheet.beats, 1.2)).toBe(1);
    expect(lastAtOrBefore(sheet.beats, 100)).toBe(8);
  });
});

describe("bars", () => {
  it("groups beats into bars", () => {
    const { bars, metered } = gridBars(sheet);
    expect(metered).toBe(true);
    expect(bars.map((b) => [b.start, b.end, b.number])).toEqual([[0, 4, 1], [4, 8, 2], [8, 9, 3]]);
  });
  it("falls back to groups of four without a meter", () => {
    const { bars, metered } = gridBars({ ...sheet, beats_per_bar: null });
    expect(metered).toBe(false);
    expect(bars.length).toBe(3);
  });
});

describe("edits", () => {
  it("sets a label and keeps the old one as an alternative", () => {
    const s = setLabel(sheet, 2, "E:min");
    expect(s.chords[2].label).toBe("E:min");
    expect(s.chords[2].confidence).toBe(1);
    expect(s.chords[2].alts[0]).toEqual(["G:maj", 0.4]);
    expect(sheet.chords[2].label).toBe("G:maj"); // the original is untouched
  });
  it("merges with a neighbour that has the same label", () => {
    const s = setLabel(sheet, 2, "C:maj");
    expect(s.chords.length).toBe(3);
    expect(s.chords[1]).toMatchObject({ start: 0.5, end: 4.5, label: "C:maj" });
  });
  it("removes a change", () => {
    const s = removeChange(sheet, 2);
    expect(s.chords.map((c) => c.label)).toEqual(["N", "C:maj", "A:min"]);
    expect(s.chords[1].end).toBe(4.5);
    expect(removeChange(sheet, 0)).toBe(sheet);
  });
  it("splits a chord at a beat", () => {
    const s = splitAt(sheet, 3.5, "D:7");
    expect(s.chords.map((c) => [c.start, c.end, c.label])).toEqual([
      [0, 0.5, "N"], [0.5, 2.5, "C:maj"], [2.5, 3.5, "G:maj"], [3.5, 4.5, "D:7"], [4.5, 10, "A:min"],
    ]);
  });
  it("splitting at a chord's start just relabels it", () => {
    expect(splitAt(sheet, 2.5, "D:7").chords[2].label).toBe("D:7");
  });
  it("sets one chord for a stretch; the chord after it carries on", () => {
    const s = setRange(sheet, 1.5, 3.5, "D:7");
    expect(s.chords.map((c) => [c.start, c.end, c.label])).toEqual([
      [0, 0.5, "N"], [0.5, 1.5, "C:maj"], [1.5, 3.5, "D:7"], [3.5, 4.5, "G:maj"], [4.5, 10, "A:min"],
    ]);
    expect(s.chords[2]).toMatchObject({ confidence: 1, alts: [["C:maj", 0.8], ["A:min", 0.1]] });
    expect(setRange(sheet, 2.5, 4.5, "G:maj")).toBe(sheet); // already so
    expect(setRange(sheet, 0.5, 4.5, "C:maj").chords.map((c) => [c.start, c.end, c.label])).toEqual([
      [0, 0.5, "N"], [0.5, 4.5, "C:maj"], [4.5, 10, "A:min"],
    ]);
    expect(sheet.chords).toHaveLength(4); // the original is untouched
  });
  it("finds the beat at a time", () => {
    expect(beatIndex(sheet, 1)).toBe(1);
    expect(beatIndex(sheet, 1.2)).toBe(-1);
  });
  it("lists unique chords", () => {
    expect(uniqueLabels(["N", "C:maj", "G:maj", "C:maj", "X"])).toEqual(["C:maj", "G:maj"]);
  });
});

describe("export links", () => {
  it("builds the URL", () => {
    expect(exportUrl("abc", "chordpro", { transpose: -2, capo: 3, simple: true }))
      .toBe("/api/songs/abc/export?format=chordpro&transpose=-2&capo=3&simple=true");
  });
  it("makes the same file names as the server", () => {
    expect(exportFilename("../../etc/passwd", "txt")).toBe("etc_passwd.txt");
    expect(exportFilename("Héllo wörld?", "cho")).toBe("Héllo wörld.cho");
    expect(exportFilename("", "json")).toBe("song.json");
  });
});

describe("diagrams", () => {
  it("has guitar and ukulele shapes for every chord type", () => {
    expect(fretShapes("guitar", "C:maj")[0].frets).toEqual([-1, 3, 2, 0, 1, 0]);
    expect(fretShapes("ukulele", "C:maj")[0].frets).toEqual([0, 0, 0, 3]);
    expect(fretShapes("guitar", "N")).toEqual([]);
  });
  it("voices piano chords from the root", () => {
    expect(pianoVoicing("D:maj7").keys).toEqual([2, 6, 9, 13]);
    expect(pianoVoicing("C:maj/3").bass).toBe(4);
  });
});

describe("moving where a chord starts", () => {
  it("moves the change by a beat; the chord before gets shorter or longer", () => {
    const earlier = nudgeChord(sheet, 2, -1); // G from 2.5 to 2
    expect(earlier.chords.map((c) => [c.label, c.start, c.end])).toEqual([
      ["N", 0, 0.5], ["C:maj", 0.5, 2], ["G:maj", 2, 4.5], ["A:min", 4.5, 10],
    ]);
    const later = nudgeChord(sheet, 2, 1); // G from 2.5 to 3
    expect(later.chords[1].end).toBe(3);
    expect(later.chords[2]).toMatchObject({ start: 3, end: 4.5, label: "G:maj" });
    expect(sheet.chords[2].start).toBe(2.5); // the original is untouched
  });
  it("keeps every chord at least a beat long, and the first chord where it is", () => {
    expect(moveChordStart(sheet, 2, 0.5)).toBe(sheet); // C would disappear
    expect(moveChordStart(sheet, 2, 4.5)).toBe(sheet); // G would disappear
    expect(moveChordStart(sheet, 2, 2.5)).toBe(sheet); // no change
    expect(nudgeChord(sheet, 0, 1)).toBe(sheet);
    expect(nudgeChord(sheet, 9, 1)).toBe(sheet);
    // C starts at the first beat: one beat earlier there is none to go to.
    expect(nudgeChord(sheet, 1, -1)).toBe(sheet);
  });
  it("steps by seconds when there is no beat", () => {
    const noBeats = { ...sheet, beats: [], downbeats: [] };
    expect(nudgeChord(noBeats, 3, -1).chords[3].start).toBe(3.5);
  });
});

describe("places", () => {
  it("says where a time is as a person counts it", () => {
    expect(placeOf(sheet, 0.5)).toBe("bar 1");
    expect(placeOf(sheet, 1.5)).toBe("bar 1, beat 3");
    expect(placeOf(sheet, 2.5)).toBe("bar 2");
    expect(placeOf(sheet, 0.25)).toBe("0:00");
  });
});
