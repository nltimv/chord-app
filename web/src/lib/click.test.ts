import { describe, expect, it } from "vitest";
import { beatsDue, firstBeatFrom } from "./click";

const beats = [0.5, 1, 1.5, 2, 2.5];

describe("click track", () => {
  it("starts from the beat at or after the song's time", () => {
    expect(firstBeatFrom(beats, 0)).toBe(0);
    expect(firstBeatFrom(beats, 1)).toBe(1);
    expect(firstBeatFrom(beats, 1.01)).toBe(2);
    expect(firstBeatFrom(beats, 9)).toBe(5);
  });

  it("schedules the beats due before the look-ahead ends, once", () => {
    expect(beatsDue(beats, 0, 0.6)).toEqual([0]);
    expect(beatsDue(beats, 1, 1.6)).toEqual([1, 2]);
    expect(beatsDue(beats, 3, 1.6)).toEqual([]);
    expect(beatsDue(beats, 4, 99)).toEqual([4]);
  });
});
