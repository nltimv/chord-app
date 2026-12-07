// Chord shapes: guitar and ukulele from chords-db (MIT), piano computed from the chord tones.
import shapesData from "../data/shapes.json";
import { CHORD_TONES, parse, type Quality } from "./theory";

export interface Shape {
  frets: number[]; // -1 = not played, 0 = open, n = fret relative to baseFret
  fingers: number[];
  baseFret: number;
  barres: number[];
}

interface InstrumentData {
  strings: number;
  tuning: string[];
  chords: Record<string, Shape[]>;
}

const data = shapesData as { instruments: Record<"guitar" | "ukulele", InstrumentData> };

export function fretShapes(instrument: "guitar" | "ukulele", label: string): Shape[] {
  const c = parse(label);
  if (c.special !== null) return [];
  return data.instruments[instrument].chords[`${c.root}:${c.quality}`] ?? [];
}

export function stringCount(instrument: "guitar" | "ukulele"): number {
  return data.instruments[instrument].strings;
}

/** Piano keys to press, as semitones from the C below the root (0–23), lowest first. */
export function pianoVoicing(label: string): { keys: number[]; root: number; bass: number | null } {
  const c = parse(label);
  if (c.special !== null) return { keys: [], root: -1, bass: null };
  const root = c.root!;
  const keys = CHORD_TONES[c.quality as Quality].map((iv) => root + iv);
  const bass = c.bass !== null ? (root + c.bass) % 12 : null;
  return { keys, root, bass };
}

export const WHITE_PCS = [0, 2, 4, 5, 7, 9, 11];
export function isBlack(pc: number): boolean {
  return [1, 3, 6, 8, 10].includes(((pc % 12) + 12) % 12);
}
