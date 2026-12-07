import { describe, expect, it } from "vitest";
import { fitChord, splitName } from "./fit";

const measure = (s: string) => s.length * 0.6; // every character 0.6 em

describe("fitting chord names", () => {
  it("splits before the bass, else after the root", () => {
    expect(splitName("Em7/G")).toEqual(["Em7", "/G"]);
    expect(splitName("C♯m(maj7)/G♯")).toEqual(["C♯m(maj7)", "/G♯"]);
    expect(splitName("C♯m(maj7)")).toEqual(["C♯", "m(maj7)"]);
    expect(splitName("Am7")).toEqual(["Am7"]); // too short to be worth a break
    expect(splitName("N.C.")).toEqual(["N.C."]);
  });

  it("keeps names that fit at full size", () => {
    expect(fitChord("Am", 100, 20, 11, measure)).toEqual({ size: 20, lines: ["Am"] });
  });

  it("shrinks a little before breaking the line", () => {
    // "Em7/G" is 3 em wide: 51 px gives 17 px, within 80% of 20.
    expect(fitChord("Em7/G", 51, 20, 11, measure)).toEqual({ size: 17, lines: ["Em7/G"] });
  });

  it("puts a long name on two lines when that keeps it bigger", () => {
    // One line: 7.2 em in 70 px would be 9.7 px; two lines ("C♯m(maj7)", 5.4 em) 12.9 px.
    expect(fitChord("C♯m(maj7)/G♯", 70, 18, 11, measure)).toEqual({ size: 12.5, lines: ["C♯m(maj7)", "/G♯"] });
    expect(fitChord("Em7/G", 36, 20, 11, measure)).toEqual({ size: 17, lines: ["Em7", "/G"] });
  });

  it("stays on one line at the minimum when it can't break", () => {
    expect(fitChord("Am7", 15, 18, 11, measure)).toEqual({ size: 11, lines: ["Am7"] });
    expect(fitChord("Em7/G", 36, 20, 11, measure, { lines: 1 })).toEqual({ size: 12, lines: ["Em7/G"] });
  });

  it("uses three lines for a long slash chord in a narrow cell", () => {
    // Two lines would need "C♯m(maj7)" (5.4 em) at 6.3 px in 34 px; three lines ("m(maj7)",
    // 4.2 em) give 8.1 px, so three lines at the minimum.
    expect(fitChord("C♯m(maj7)/G♯", 34, 18, 8, measure)).toEqual({ size: 8, lines: ["C♯", "m(maj7)", "/G♯"] });
    // In 50 px two lines would be 9.3 px, under the 10 px minimum; three lines give 11.9 px.
    expect(fitChord("C♯m(maj7)/G♯", 50, 18, 10, measure)).toEqual({ size: 11.5, lines: ["C♯", "m(maj7)", "/G♯"] });
  });
});
