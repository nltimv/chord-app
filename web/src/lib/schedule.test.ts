import { describe, expect, it } from "vitest";
import { due, firstFrom } from "./schedule";

const beats = [0.5, 1, 1.5, 2, 2.5];

describe("scheduling", () => {
  it("starts from the event at or after the song's time", () => {
    expect(firstFrom(beats, 0)).toBe(0);
    expect(firstFrom(beats, 1)).toBe(1);
    expect(firstFrom(beats, 1.01)).toBe(2);
    expect(firstFrom(beats, 9)).toBe(5);
  });

  it("schedules the events due before the look-ahead ends, once", () => {
    expect(due(beats, 0, 0.6)).toEqual([0]);
    expect(due(beats, 1, 1.6)).toEqual([1, 2]);
    expect(due(beats, 3, 1.6)).toEqual([]);
    expect(due(beats, 4, 99)).toEqual([4]);
  });
});
