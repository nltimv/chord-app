// Chord names as shown in the UI, following the same rules as the exports (export.py).
import {
  displayLabel, formatChord, formatKey, keySpelling, parseNote, shapeKey, type DisplayOptions, type Spelling,
} from "./theory";
import { keyRegions } from "./keys";
import type { ChordSheet, Key, Mode } from "./types";

/** The name to show for a label, spelled in the key at time t (the main key without t). */
export type Namer = (label: string, t?: number) => string;

type AnyKey = Pick<Key, "tonic" | "mode">;

const TOL = 1e-3;

/** A key's tonic (a pitch class), its mode, and how it's written (C♯ or D♭ major). */
function tonicOf(key: AnyKey | null): [number | null, Mode | null, Spelling] {
  if (!key) return [null, null, null];
  try {
    return [parseNote(key.tonic), key.mode, keySpelling(key.tonic, key.mode)];
  } catch {
    return [null, null, null];
  }
}

/** The key at time t: its key region where the key changes, otherwise the song's key. */
export function keyAt(sheet: Pick<ChordSheet, "key" | "keys">, t: number): AnyKey | null {
  for (const k of sheet.keys ?? []) {
    if (k.start - TOL <= t && t < k.end - TOL / 2) return k;
  }
  return sheet.key;
}

function namerFor(key: AnyKey | null, o: DisplayOptions): (label: string) => string {
  const [tonic, mode, spelling] = tonicOf(key);
  const [t, m] = shapeKey(tonic, mode, o);
  const cache = new Map<string, string>();
  return (label) => {
    let s = cache.get(label);
    if (s === undefined) {
      try {
        s = formatChord(displayLabel(label, o), t, m, true, spelling);
      } catch {
        s = "?";
      }
      cache.set(label, s);
    }
    return s;
  };
}

/** A function from detected labels to the names to show (transposed, capo, simple), spelled in
 * the key at the time it is given. */
export function makeNamer(sheet: Pick<ChordSheet, "key" | "keys"> | null, o: DisplayOptions): Namer {
  const main = namerFor(sheet?.key ?? null, o);
  const regions = sheet?.keys ?? [];
  if (!regions.length) return (label) => main(label);
  const byRegion = regions.map((k) => namerFor(k, o));
  return (label, t) => {
    if (t === undefined) return main(label);
    const i = regions.findIndex((k) => k.start - TOL <= t && t < k.end - TOL / 2);
    return (i >= 0 ? byRegion[i] : main)(label);
  };
}

/** The key the song sounds in after transposing (capo doesn't change it). */
export function soundingKey(key: AnyKey | null, transpose: number): string | null {
  const [tonic, mode, spelling] = tonicOf(key);
  if (tonic === null || mode === null) return null;
  return formatKey((((tonic + transpose) % 12) + 12) % 12, mode, true, spelling);
}

/** The song's keys in order, such as "A → B♭" (or just its key). */
export function soundingKeys(sheet: Pick<ChordSheet, "key" | "keys">, transpose: number): string | null {
  const regions = sheet.keys ?? [];
  if (!regions.length) return soundingKey(sheet.key, transpose);
  const names: string[] = [];
  for (const k of regions) {
    const n = soundingKey(k, transpose);
    if (n && names[names.length - 1] !== n) names.push(n);
  }
  return names.join(" → ") || null;
}

export interface KeyMark {
  index: number; // the key region (see keyRegions)
  t: number; // where it starts
  name: string; // its key, as it sounds
}

/** A mark for every key, the first one included: where it starts and its name. */
export function keyMarks(sheet: Pick<ChordSheet, "key" | "keys" | "duration_s">, transpose: number): KeyMark[] {
  return keyRegions(sheet).flatMap((k, index) => {
    const name = soundingKey(k, transpose);
    return name ? [{ index, t: k.start, name }] : [];
  });
}
