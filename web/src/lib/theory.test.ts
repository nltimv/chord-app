import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { computeBars } from "./sheet";
import {
  allLabels, displayLabel, formatChord, formatKey, isValidLabel, makeLabel, parseNote, shapeKey,
  simplifyLabel, suggestCapo, toLabel, parse, transposeLabel,
} from "./theory";
import type { Mode } from "./types";

type KeySpec = { tonic: string; mode: Mode } | null;

interface Cases {
  format: { label: string; key: KeySpec; unicode: boolean; expected: string }[];
  invalid: string[];
  key_name: { tonic: number; mode: Mode; expected: string }[];
  transpose: { label: string; semitones: number; expected: string }[];
  simplify: { label: string; expected: string }[];
  capo: { chords: [string, number][]; capo: number; shapes: string[] }[];
  display: { label: string; transpose: number; capo: number; simple: boolean; key: KeySpec; expected: string }[];
  bars: { n_beats: number; downbeat_indices: number[]; beats_per_bar: number | null; bar_offset: number; expected: number[][] }[];
}

// The same cases as tests/test_theory.py.
const cases: Cases = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../tests/fixtures/theory_cases.json", import.meta.url)), "utf8"),
);

const key = (k: KeySpec): [number | null, Mode | null] => (k ? [parseNote(k.tonic), k.mode] : [null, null]);

describe("shared theory cases", () => {
  it.each(cases.format)("formats $label in $key", (c) => {
    const [t, m] = key(c.key);
    expect(formatChord(c.label, t, m, c.unicode)).toBe(c.expected);
  });

  it.each(cases.invalid)("rejects %s", (label) => {
    expect(isValidLabel(label)).toBe(false);
  });

  it.each(cases.key_name)("names key $expected", (c) => {
    expect(formatKey(c.tonic, c.mode)).toBe(c.expected);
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
    const [t, m] = key(c.key);
    const [st, sm] = shapeKey(t, m, o);
    expect(formatChord(displayLabel(c.label, o), st, sm)).toBe(c.expected);
  });

  it.each(cases.bars)("computes bars (offset $bar_offset)", (c) => {
    const got = computeBars(c.n_beats, c.downbeat_indices, c.beats_per_bar, c.bar_offset);
    expect(got.map((b) => [b.start, b.end, b.number])).toEqual(c.expected);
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
