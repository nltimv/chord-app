import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { computeBars } from "./sheet";
import {
  parseChordName,
  allLabels, displayLabel, formatChord, formatKey, isValidLabel, keySpelling, makeLabel, parseNote, shapeKey,
  type Spelling,
  simplifyLabel, suggestCapo, toLabel, parse, transposeLabel, formatTuning, offStandard, tuningCents,
} from "./theory";
import type { Mode } from "./types";

type KeySpec = { tonic: string; mode: Mode } | null;

interface Cases {
  format: { label: string; key: KeySpec; unicode: boolean; expected: string }[];
  invalid: string[];
  key_name: { tonic: number; mode: Mode; spelling?: Spelling; expected: string }[];
  key_spelling: { tonic: string; mode: Mode; expected: Spelling }[];
  transpose: { label: string; semitones: number; expected: string }[];
  simplify: { label: string; expected: string }[];
  capo: { chords: [string, number][]; capo: number; shapes: string[] }[];
  display: { label: string; transpose: number; capo: number; simple: boolean; key: KeySpec; expected: string }[];
  bars: { n_beats: number; downbeat_indices: number[]; beats_per_bar: number | null; bar_offset: number; expected: number[][] }[];
  tuning: { a4: number; cents: number; off_standard: boolean; text: string }[];
}

// The same cases as tests/test_theory.py.
const cases: Cases = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../tests/fixtures/theory_cases.json", import.meta.url)), "utf8"),
);

/** A key's tonic (pitch class), mode, and how it is written (C♯ or D♭ major). */
const key = (k: KeySpec): [number | null, Mode | null, Spelling] =>
  (k ? [parseNote(k.tonic), k.mode, keySpelling(k.tonic, k.mode)] : [null, null, null]);

describe("shared theory cases", () => {
  it.each(cases.format)("formats $label in $key", (c) => {
    const [t, m, sp] = key(c.key);
    expect(formatChord(c.label, t, m, c.unicode, sp)).toBe(c.expected);
  });

  it.each(cases.invalid)("rejects %s", (label) => {
    expect(isValidLabel(label)).toBe(false);
  });

  it.each(cases.key_name)("names key $expected", (c) => {
    expect(formatKey(c.tonic, c.mode, true, c.spelling ?? null)).toBe(c.expected);
  });

  it.each(cases.key_spelling)("writes $tonic $mode with $expected", (c) => {
    expect(keySpelling(c.tonic, c.mode)).toBe(c.expected);
  });

  it.each(cases.transpose)("transposes $label by $semitones", (c) => {
    expect(transposeLabel(c.label, c.semitones)).toBe(c.expected);
  });

  it.each(cases.simplify)("simplifies $label", (c) => {
    expect(simplifyLabel(c.label)).toBe(c.expected);
  });

  it.each(cases.capo)("suggests capo $capo", (c) => {
    const s = suggestCapo(c.chords);
    expect(s.capo).toBe(c.capo);
    expect(s.shapes).toEqual(c.shapes);
  });

  it.each(cases.display)("displays $label", (c) => {
    const o = { transpose: c.transpose, capo: c.capo, simple: c.simple };
    const [t, m, sp] = key(c.key);
    const [st, sm] = shapeKey(t, m, o);
    expect(formatChord(displayLabel(c.label, o), st, sm, true, sp)).toBe(c.expected);
  });

  it.each(cases.bars)("computes bars (offset $bar_offset)", (c) => {
    const got = computeBars(c.n_beats, c.downbeat_indices, c.beats_per_bar, c.bar_offset);
    expect(got.map((b) => [b.start, b.end, b.number])).toEqual(c.expected);
  });
});

describe("tuning", () => {
  it.each(cases.tuning)("A = $a4 Hz", (c) => {
    expect(tuningCents(c.a4)).toBe(c.cents);
    expect(offStandard(c.a4)).toBe(c.off_standard);
    expect(formatTuning(c.a4)).toBe(c.text);
  });

  it("is unknown in sheets from before it was kept", () => {
    expect(offStandard(null)).toBe(false);
    expect(offStandard(undefined)).toBe(false);
  });
});

describe("vocabulary", () => {
  it("round-trips every label", () => {
    const labels = allLabels();
    expect(labels.length).toBe(12 * 14 + 2);
    for (const l of labels) expect(toLabel(parse(l))).toBe(l);
  });
  it("makes labels with a bass note", () => {
    expect(makeLabel(9, "min")).toBe("A:min");
    expect(makeLabel(9, "min", 7)).toBe("A:min/b7");
    expect(makeLabel(2, "maj", 6)).toBe("D:maj/3");
    expect(makeLabel(-1, "maj", 3)).toBe("B:maj/3");
    expect(makeLabel(0, "maj", 12)).toBe("C:maj"); // the root itself: no slash
  });
  it("does not accept inherited property names", () => {
    expect(isValidLabel("C:toString")).toBe(false);
    expect(isValidLabel("C:maj/constructor")).toBe(false);
  });
});

describe("typed chord names", () => {
  const cases: [string, string | null][] = [
    ["C", "0 maj"], ["am", "9 min"], ["Am", "9 min"], ["A-", "9 min"], ["F#7", "6 7"],
    ["Bb", "10 maj"], ["bbm", "10 min"], ["B♭maj7", "10 maj7"], ["CM7", "0 maj7"], ["Cm7", "0 min7"],
    ["CMaj7", "0 maj7"], ["Cmin", "0 min"], ["Dsus", "2 sus4"], ["Dsus2", "2 sus2"], ["E6", "4 maj6"],
    ["Em6", "4 min6"], ["C°", "0 dim"], ["Co7", "0 dim7"], ["Bm7b5", "11 hdim7"], ["Bø", "11 hdim7"],
    ["Caug", "0 aug"], ["C+", "0 aug"], ["Cm(maj7)", "0 minmaj7"], ["CmM7", "0 minmaj7"],
    ["D/F#", "2 maj /6"], ["am/g", "9 min /7"], ["C/C", "0 maj"], [" G7 ", "7 7"],
    ["N", "N"], ["n.c.", "N"], ["NC", "N"],
    ["H", null], ["C9", null], ["Cadd9", null], ["C/H", null], ["/C", null], ["", null], ["Am7/", null],
  ];
  it.each(cases)("%s", (text, want) => {
    const c = parseChordName(text);
    const got = c === null ? null : c === "N" ? "N" : `${c.root} ${c.quality}${c.bass === null ? "" : ` /${c.bass}`}`;
    expect(got).toBe(want);
  });
});
