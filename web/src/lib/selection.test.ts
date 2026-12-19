import { describe, expect, it } from "vitest";
import {
  barsSel, describeSpan, isSingle, quickSel, selOf, single, spanEnd, spanLength, spanOf, stepSel, theNext, these, wholeBars,
} from "./selection";
import type { ChordSheet } from "./types";

// 4/4 at 120 BPM: 16 beats from 0.5 s, four bars.
const beats = Array.from({ length: 16 }, (_, i) => 0.5 + i * 0.5);
const sheet: ChordSheet = {
  version: 1,
  duration_s: 9,
  tempo_bpm: 120,
  beats_per_bar: 4,
  bar_offset: 0,
  key: null,
  beats,
  downbeats: [0.5, 2.5, 4.5, 6.5],
  chords: [{ start: 0, end: 9, label: "C:maj", confidence: 1, alts: [] }],
  sections: [],
  made_with: { chords: null, beats: null, separation: null, helper: null },
};

describe("selections", () => {
  it("turn into beats and back", () => {
    const sel = { anchor: 4, focus: 2.5 }; // made from right to left
    expect(spanOf(sheet, sel)).toEqual({ from: 4, to: 7 });
    expect(selOf(sheet, { from: 4, to: 7 })).toEqual({ anchor: 2.5, focus: 4 });
    expect(spanOf(sheet, single(2.6))).toBeNull(); // not on a beat
    expect(isSingle(single(3))).toBe(true);
    expect(spanEnd(sheet, { from: 4, to: 7 })).toBe(4.5);
    expect(spanEnd(sheet, { from: 12, to: 15 })).toBe(9);
  });

  it("move by a beat or a bar, or grow", () => {
    expect(stepSel(sheet, single(3), { beats: 1 }, false)).toEqual(single(3.5));
    expect(stepSel(sheet, single(3), { beats: 1 }, true)).toEqual({ anchor: 3, focus: 3.5 });
    expect(stepSel(sheet, single(3), { bars: 1 }, false)).toEqual(single(5)); // beat 2 of the next bar
    expect(stepSel(sheet, single(8), { beats: 1 }, false)).toBeNull();
    expect(stepSel(sheet, single(1), { bars: -1 }, false)).toBeNull();
    // Without beats: by seconds.
    expect(stepSel({ ...sheet, beats: [], downbeats: [] }, single(3), { bars: 1 }, false)).toEqual(single(8));
  });

  it("select whole bars, also backwards", () => {
    expect(barsSel(sheet, [{ start: 4, end: 8, number: 2 }, { start: 8, end: 12, number: 3 }], 0, 1)).toEqual({ anchor: 2.5, focus: 6 });
    expect(barsSel(sheet, [{ start: 4, end: 8, number: 2 }, { start: 8, end: 12, number: 3 }], 1, 0)).toEqual({ anchor: 6, focus: 2.5 });
  });

  it("have quick choices for touch screens", () => {
    const at = single(3); // bar 2, beat 2
    expect(quickSel(sheet, at, "bar")).toEqual({ anchor: 2.5, focus: 4 });
    expect(quickSel(sheet, at, "bars8")).toEqual({ anchor: 2.5, focus: 8 }); // only three bars are left
    expect(quickSel(sheet, at, "end")).toEqual({ anchor: 3, focus: 8 });
    expect(quickSel(sheet, null, "all")).toEqual({ anchor: 0.5, focus: 8 });
  });

  it("are described as a person counts", () => {
    expect(describeSpan(sheet, { from: 4, to: 7 })).toBe("Bar 2 · 4 beats");
    expect(describeSpan(sheet, { from: 4, to: 11 })).toBe("Bars 2–3 · 8 beats");
    expect(describeSpan(sheet, { from: 5, to: 5 })).toBe("Bar 2, beat 2");
    expect(describeSpan(sheet, { from: 5, to: 9 })).toBe("Bar 2, beat 2 to bar 3, beat 2 · 5 beats");
    expect(describeSpan(sheet, { from: 0, to: 15 })).toBe("Whole song · 16 beats");
    expect(describeSpan({ ...sheet, beats_per_bar: null }, { from: 2, to: 5 })).toBe("Beats 3–6 · 4 beats");
    const pickup = { ...sheet, downbeats: [1.5, 3.5, 5.5, 7.5] };
    expect(describeSpan(pickup, { from: 0, to: 5 })).toBe("The pickup to bar 1 · 6 beats");
    expect(wholeBars(sheet, { from: 4, to: 11 })).toBe(true);
    expect(wholeBars(sheet, { from: 4, to: 10 })).toBe(false);
    expect(spanLength(sheet, { from: 4, to: 11 })).toBe("2 bars");
    expect(spanLength(sheet, { from: 4, to: 6 })).toBe("3 beats");
    expect(spanLength(sheet, { from: 4, to: 7 })).toBe("1 bar");
    expect(these("2 bars")).toBe("these 2 bars");
    expect(these("1 bar")).toBe("this bar");
    expect(theNext("3 beats")).toBe("the next 3 beats");
    expect(theNext("1 bar")).toBe("the next bar");
  });
});
