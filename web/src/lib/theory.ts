// Chord labels and music-theory rules. The same rules are in src/chordlark/theory.py; both are
// tested against tests/fixtures/theory_cases.json.
import type { Mode } from "./types";

export const QUALITIES = [
  "maj", "min", "dim", "aug", "min6", "maj6", "min7", "minmaj7",
  "maj7", "7", "dim7", "hdim7", "sus2", "sus4",
] as const;
export type Quality = (typeof QUALITIES)[number];

export const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const NEUTRAL_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const NEUTRAL_MINOR_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];
const FLAT_MAJOR_TONICS = new Set([5, 10, 3, 8, 1, 6]);
const FLAT_MINOR_TONICS = new Set([2, 7, 0, 5, 10, 3]);
const NOTE_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const LETTERS = "CDEFGAB";

const DEGREE_SEMITONES: Record<string, number> = {
  "1": 0, b2: 1, "2": 2, "#2": 3, b3: 3, "3": 4, "4": 5, "#4": 6, b5: 6, "5": 7,
  "#5": 8, b6: 8, "6": 9, bb7: 9, b7: 10, "7": 11, b9: 1, "9": 2, "11": 5, "13": 9,
};
const SEMITONE_DEGREE = ["1", "b2", "2", "b3", "3", "4", "b5", "5", "b6", "6", "b7", "7"];

export const SUFFIX: Record<Quality, string> = {
  maj: "", min: "m", dim: "dim", aug: "aug", min6: "m6", maj6: "6", min7: "m7",
  minmaj7: "m(maj7)", maj7: "maj7", "7": "7", dim7: "dim7", hdim7: "m7b5", sus2: "sus2",
  sus4: "sus4",
};

/** Names for the chord-type picker, in a musician-friendly order. */
export const QUALITY_NAMES: [Quality, string][] = [
  ["maj", "major"], ["min", "minor"], ["7", "7"], ["maj7", "maj7"], ["min7", "m7"],
  ["sus4", "sus4"], ["sus2", "sus2"], ["maj6", "6"], ["min6", "m6"], ["dim", "dim"],
  ["aug", "aug"], ["dim7", "dim7"], ["hdim7", "m7♭5"], ["minmaj7", "m(maj7)"],
];

const SIMPLE_QUALITY: Record<Quality, Quality> = {
  maj: "maj", maj6: "maj", maj7: "maj", "7": "maj", sus2: "maj", sus4: "maj", aug: "maj",
  min: "min", min6: "min", min7: "min", minmaj7: "min", dim: "min", dim7: "min", hdim7: "min",
};

export const CHORD_TONES: Record<Quality, number[]> = {
  maj: [0, 4, 7], min: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], min6: [0, 3, 7, 9],
  maj6: [0, 4, 7, 9], min7: [0, 3, 7, 10], minmaj7: [0, 3, 7, 11], maj7: [0, 4, 7, 11],
  "7": [0, 4, 7, 10], dim7: [0, 3, 6, 9], hdim7: [0, 3, 6, 10], sus2: [0, 2, 7], sus4: [0, 5, 7],
};

const OPEN_SHAPES = new Set<string>();
for (const pc of [0, 9, 7, 4, 2]) for (const q of ["maj", "7", "maj7"]) OPEN_SHAPES.add(`${pc}:${q}`);
for (const pc of [9, 4, 2]) for (const q of ["min", "min7"]) OPEN_SHAPES.add(`${pc}:${q}`);
for (const s of ["9:sus2", "2:sus2", "9:sus4", "2:sus4", "4:sus4"]) OPEN_SHAPES.add(s);

export class ChordLabelError extends Error {}

export interface Chord {
  root: number | null; // pitch class, null for N and X
  quality: Quality | null;
  bass: number | null; // interval above the root, semitones
  special: "N" | "X" | null;
}

const NO_CHORD: Chord = { root: null, quality: null, bass: null, special: "N" };
const UNKNOWN: Chord = { root: null, quality: null, bass: null, special: "X" };

export function parseNote(name: string): number {
  const n = name.replace(/♯/g, "#").replace(/♭/g, "b");
  const m = /^([A-G])((?:#|b)*)$/.exec(n);
  if (!m) throw new ChordLabelError(`Not a note name: ${name}`);
  let pc = NOTE_PC[m[1]];
  for (const acc of m[2]) pc += acc === "#" ? 1 : -1;
  return ((pc % 12) + 12) % 12;
}

export function parse(label: string): Chord {
  if (label === "N") return NO_CHORD;
  if (label === "X") return UNKNOWN;
  const slash = label.indexOf("/");
  const head = slash >= 0 ? label.slice(0, slash) : label;
  const bass = slash >= 0 ? label.slice(slash + 1) : "";
  const colon = head.indexOf(":");
  const rootS = colon >= 0 ? head.slice(0, colon) : head;
  const quality = colon >= 0 ? head.slice(colon + 1) : "maj";
  if (!Object.hasOwn(SUFFIX, quality)) throw new ChordLabelError(`Unknown chord type in ${label}`);
  const root = parseNote(rootS);
  let bassIv: number | null = null;
  if (slash >= 0) {
    if (!Object.hasOwn(DEGREE_SEMITONES, bass)) throw new ChordLabelError(`Unknown bass degree in ${label}`);
    bassIv = DEGREE_SEMITONES[bass] || null;
  }
  return { root, quality: quality as Quality, bass: bassIv, special: null };
}

export function isValidLabel(label: string): boolean {
  try {
    parse(label);
    return true;
  } catch {
    return false;
  }
}

export function toLabel(c: Chord): string {
  if (c.special) return c.special;
  let s = `${SHARP_NAMES[c.root!]}:${c.quality}`;
  if (c.bass !== null) s += "/" + SEMITONE_DEGREE[c.bass];
  return s;
}

/** A label from a root, a chord type and, for a slash chord, the bass note (pitch classes). */
export function makeLabel(root: number, quality: Quality, bass: number | null = null): string {
  const r = ((root % 12) + 12) % 12;
  const iv = bass === null ? 0 : (((bass - r) % 12) + 12) % 12;
  return `${SHARP_NAMES[r]}:${quality}` + (iv ? `/${SEMITONE_DEGREE[iv]}` : "");
}

/** Which way a key with two names is written: "#" (C♯ major), "b" (C♭ major), or null for its
 * usual name. */
export type Spelling = "#" | "b" | null;

// Each key's usual name, and the other name of the keys that have two (both up to 7 sharps or
// flats): C♯/D♭, F♯/G♭ and B/C♭ major; D♯/E♭, G♯/A♭ and A♯/B♭ minor.
const USUAL_TONICS: Record<Mode, string[]> = {
  major: ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"],
  minor: ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"],
};
const OTHER_TONICS: Record<Mode, Record<number, string>> = {
  major: { 1: "C#", 6: "F#", 11: "Cb" },
  minor: { 3: "D#", 8: "Ab", 10: "A#" },
};
const SCALE_STEPS: Record<Mode, number[]> = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
const ascii = (name: string) => name.replace(/♯/g, "#").replace(/♭/g, "b");

/** The other name of a key that has two (C♯ for D♭ major, C♭ for B major), or null. */
export function otherTonic(tonic: number, mode: Mode): string | null {
  return OTHER_TONICS[mode][((tonic % 12) + 12) % 12] ?? null;
}

/** A key's tonic as written: its usual name, or its other name if it has one and `spelling` asks
 * for it. */
export function tonicName(tonic: number, mode: Mode, spelling: Spelling = null): string {
  const pc = ((tonic % 12) + 12) % 12;
  const other = OTHER_TONICS[mode][pc];
  return other && spelling && other.endsWith(spelling) ? other : USUAL_TONICS[mode][pc];
}

/** How a key is written, from its tonic as stored: under its other name (C♯ major, C♭ major), with
 * that name's sharps or flats (also when transposed); under any other name, as usual. */
export function keySpelling(tonic: string, mode: Mode): Spelling {
  let pc: number;
  try {
    pc = parseNote(tonic);
  } catch {
    return null;
  }
  const name = ascii(tonic);
  return OTHER_TONICS[mode][pc] === name ? (name.endsWith("#") ? "#" : "b") : null;
}

const namesCache = new Map<string, string[]>();

/** The names of the 12 pitch classes in a key: its scale as written in it (C♯ major has E♯ and
 * B♯, C♭ major F♭ and C♭), the other notes with the key's sharps or flats. */
export function noteNames(tonic: number | null, mode: Mode | null, spelling: Spelling = null): string[] {
  if (tonic === null || mode === null) return NEUTRAL_NAMES;
  const id = `${tonic}:${mode}:${spelling}`;
  const hit = namesCache.get(id);
  if (hit) return hit;
  const name = tonicName(tonic, mode, spelling);
  let base: string[];
  if (mode === "major" && tonic === 0) base = NEUTRAL_NAMES;
  else if (mode === "minor" && tonic === 9) base = NEUTRAL_MINOR_NAMES;
  else {
    const flats = name.includes("b")
      || (name.length === 1 && (mode === "major" ? FLAT_MAJOR_TONICS : FLAT_MINOR_TONICS).has(tonic));
    base = flats ? FLAT_NAMES : SHARP_NAMES;
  }
  const names = [...base];
  const first = LETTERS.indexOf(name[0]);
  SCALE_STEPS[mode].forEach((step, i) => {
    const pc = (tonic + step) % 12;
    const letter = LETTERS[(first + i) % 7];
    const diff = (((pc - NOTE_PC[letter]) % 12) + 12) % 12;
    if (diff === 0) names[pc] = letter;
    else if (diff === 1) names[pc] = letter + "#";
    else if (diff === 11) names[pc] = letter + "b";
  });
  namesCache.set(id, names);
  return names;
}

function accidentals(s: string, unicode: boolean): string {
  return unicode ? s.replace(/#/g, "♯").replace(/b/g, "♭") : s;
}

export function formatNote(pc: number, tonic: number | null = null, mode: Mode | null = null,
  unicode = true, spelling: Spelling = null): string {
  return accidentals(noteNames(tonic, mode, spelling)[((pc % 12) + 12) % 12], unicode);
}

// Letter steps from the root for each bass interval (semitones), as its degree is written.
const BASS_LETTER_STEPS = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6];
const AWKWARD = new Set(["Fb", "Cb", "E#", "B#"]);

/** The bass note of a slash chord, spelled from its root: the fifth of C♯ is G♯, not A♭. Notes
 * that would need a double accidental, or F♭, C♭, E♯, B♯, use the key's spelling. */
export function spellBass(rootName: string, bass: number, names: string[]): string {
  const rootPc = parseNote(rootName);
  const target = (rootPc + bass) % 12;
  const letter = LETTERS[(LETTERS.indexOf(rootName[0]) + BASS_LETTER_STEPS[bass % 12]) % 7];
  const diff = (((target - NOTE_PC[letter]) % 12) + 12) % 12;
  const name = diff === 0 ? letter : diff === 1 ? letter + "#" : diff === 11 ? letter + "b" : null;
  return name === null || AWKWARD.has(name) ? names[target] : name;
}

export function formatChord(label: string, tonic: number | null = null, mode: Mode | null = null,
  unicode = true, spelling: Spelling = null): string {
  const c = parse(label);
  if (c.special === "N") return "N.C.";
  if (c.special === "X") return "?";
  const names = noteNames(tonic, mode, spelling);
  let root = names[c.root!];
  let suffix = SUFFIX[c.quality!];
  if (unicode) {
    root = accidentals(root, true);
    suffix = suffix.replace("b5", "♭5");
  }
  let s = root + suffix;
  if (c.bass !== null) s += "/" + accidentals(spellBass(names[c.root!], c.bass, names), unicode);
  return s;
}

export function formatKey(tonic: number, mode: Mode, unicode = true, spelling: Spelling = null): string {
  return accidentals(tonicName(tonic, mode, spelling), unicode) + (mode === "minor" ? "m" : "");
}

export function transposeChord(c: Chord, semitones: number): Chord {
  if (c.special) return c;
  return { ...c, root: (((c.root! + semitones) % 12) + 12) % 12 };
}

export function transposeLabel(label: string, semitones: number): string {
  return toLabel(transposeChord(parse(label), semitones));
}

/** Major or minor, without a bass note (D/F♯ → D, Am7/G → Am). */
export function simplifyChord(c: Chord): Chord {
  if (c.special) return c;
  return { root: c.root, quality: SIMPLE_QUALITY[c.quality!], bass: null, special: null };
}

export function simplifyLabel(label: string): string {
  return toLabel(simplifyChord(parse(label)));
}

export interface CapoSuggestion {
  capo: number;
  score: number;
  shapes: string[];
}

export function suggestCapo(chords: [string, number][], maxCapo = 9): CapoSuggestion {
  const parsed = chords.map(([l, d]) => [parse(l), d] as [Chord, number]);
  const total = parsed.reduce((s, [c, d]) => s + (c.special === null && d > 0 ? d : 0), 0);
  let best = { capo: 0, score: 0 };
  let bestScore = -1;
  for (let capo = 0; capo <= maxCapo; capo++) {
    let open = 0;
    for (const [c, d] of parsed) {
      if (c.special === null && d > 0) {
        const s = transposeChord(c, -capo);
        if (OPEN_SHAPES.has(`${s.root}:${s.quality}`)) open += d;
      }
    }
    const score = total > 0 ? open / total : 0;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = { capo, score: Math.round(score * 10000) / 10000 };
    }
  }
  const shapes: string[] = [];
  for (const [c] of parsed) {
    if (c.special === null) {
      const l = toLabel(transposeChord(c, -best.capo));
      if (!shapes.includes(l)) shapes.push(l);
    }
  }
  return { ...best, shapes };
}

export interface DisplayOptions {
  transpose: number;
  capo: number;
  simple: boolean;
}

/** The Harte label to show for a detected label: transposed, simplified, minus the capo. */
export function displayLabel(label: string, o: DisplayOptions): string {
  let c = parse(label);
  if (o.simple) c = simplifyChord(c);
  return toLabel(transposeChord(c, o.transpose - o.capo));
}

/** The key that displayed chord names are spelled in. */
export function shapeKey(tonic: number | null, mode: Mode | null, o: DisplayOptions):
  [number | null, Mode | null] {
  if (tonic === null || mode === null) return [null, null];
  return [(((tonic + o.transpose - o.capo) % 12) + 12) % 12, mode];
}

export function allLabels(): string[] {
  const out: string[] = [];
  for (let r = 0; r < 12; r++) for (const q of QUALITIES) out.push(`${SHARP_NAMES[r]}:${q}`);
  return [...out, "N", "X"];
}

// ---------------------------------------------------------------------------------------------
// Chord names as people type them: "Am", "F#7", "Bbmaj7", "D/F#", "C°", "N" for no chord.

/** Chord types people type, for the types Chordlark knows. Looked up as typed first ("M7" is
 * maj7, "m7" is minor 7), then in lower case ("Maj7", "MIN"). */
const TYPED_SUFFIX: Record<string, Quality> = {
  "": "maj", maj: "maj", major: "maj", M: "maj",
  m: "min", min: "min", minor: "min", "-": "min",
  "7": "7", dom7: "7",
  maj7: "maj7", M7: "maj7", ma7: "maj7", "Δ": "maj7", "Δ7": "maj7",
  m7: "min7", min7: "min7", "-7": "min7",
  "6": "maj6", maj6: "maj6", M6: "maj6",
  m6: "min6", min6: "min6", "-6": "min6",
  sus4: "sus4", sus: "sus4", sus2: "sus2",
  dim: "dim", "°": "dim", o: "dim",
  aug: "aug", "+": "aug", "+5": "aug", "#5": "aug",
  dim7: "dim7", "°7": "dim7", o7: "dim7",
  m7b5: "hdim7", min7b5: "hdim7", "-7b5": "hdim7", "ø": "hdim7", "ø7": "hdim7", hdim7: "hdim7",
  "m(maj7)": "minmaj7", mmaj7: "minmaj7", mM7: "minmaj7", "m(M7)": "minmaj7", minmaj7: "minmaj7",
  "-maj7": "minmaj7", "-M7": "minmaj7",
};

export type TypedChord = { root: number; quality: Quality; bass: number | null } | "N";

/** A chord name as typed, as pitch classes (as written: transposing is up to the caller), or null
 * if it isn't a chord Chordlark knows. */
export function parseChordName(text: string): TypedChord | null {
  const s = text.trim().replace(/\s+/g, "").replace(/♯/g, "#").replace(/♭/g, "b");
  if (!s) return null;
  if (/^(n|nc|n\.c\.?|none|nochord)$/i.test(s)) return "N";
  const slash = s.lastIndexOf("/");
  const head = slash > 0 ? s.slice(0, slash) : s;
  const bassText = slash > 0 ? s.slice(slash + 1) : null;
  const m = /^([A-Ga-g])([#b]*)(.*)$/.exec(head);
  if (!m) return null;
  const note = (letter: string, acc: string) => {
    let pc = NOTE_PC[letter.toUpperCase()];
    for (const a of acc) pc += a === "#" ? 1 : -1;
    return ((pc % 12) + 12) % 12;
  };
  const suffix = m[3];
  const quality = Object.hasOwn(TYPED_SUFFIX, suffix) ? TYPED_SUFFIX[suffix]
    : Object.hasOwn(TYPED_SUFFIX, suffix.toLowerCase()) ? TYPED_SUFFIX[suffix.toLowerCase()] : null;
  if (!quality) return null;
  let bass: number | null = null;
  if (bassText !== null) {
    const b = /^([A-Ga-g])([#b]*)$/.exec(bassText);
    if (!b) return null;
    bass = note(b[1], b[2]);
  }
  const root = note(m[1], m[2]);
  return { root, quality, bass: bass === root ? null : bass };
}

// Tuning: what A above middle C is tuned to. Standard pitch is A = 440 Hz; some recordings are a
// little higher or lower (A = 432 Hz, old tapes running fast, a band that tuned to a piano).
export const STANDARD_A4_HZ = 440;
// From this many cents (hundredths of a semitone) off, an instrument tuned to A = 440 Hz is
// heard to be out of tune with the recording.
export const OFF_STANDARD_CENTS = 10;

/** How far A = `a4` Hz is from A = 440 Hz, in cents (negative: flat). */
export function tuningCents(a4: number): number {
  return Math.round(1200 * Math.log2(a4 / STANDARD_A4_HZ));
}

/** Whether a recording tuned to A = `a4` Hz is out of tune with standard pitch. */
export function offStandard(a4: number | null | undefined): a4 is number {
  return a4 != null && Math.abs(tuningCents(a4)) >= OFF_STANDARD_CENTS;
}

export function formatTuning(a4: number): string {
  return `A = ${Math.round(a4)} Hz`;
}
