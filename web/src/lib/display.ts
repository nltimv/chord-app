// Chord names as shown in the UI, following the same rules as the exports (export.py).
import { displayLabel, formatChord, formatKey, parseNote, shapeKey, type DisplayOptions } from "./theory";
import type { ChordSheet, Key, KeyRegion, Mode } from "./types";

/** The name to show for a label, spelled in the key at time t (the main key without t). */
export type Namer = (label: string, t?: number) => string;

type AnyKey = Pick<Key, "tonic" | "mode">;

const TOL = 1e-3;

function tonicOf(key: AnyKey | null): [number | null, Mode | null] {
  if (!key) return [null, null];
  try {
    return [parseNote(key.tonic), key.mode];
  } catch {
    return [null, null];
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
  const [tonic, mode] = tonicOf(key);
  const [t, m] = shapeKey(tonic, mode, o);
  const cache = new Map<string, string>();
  return (label) => {
    let s = cache.get(label);
    if (s === undefined) {
      try {
        s = formatChord(displayLabel(label, o), t, m, true);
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
  const [tonic, mode] = tonicOf(key);
  if (tonic === null || mode === null) return null;
  return formatKey((((tonic + transpose) % 12) + 12) % 12, mode);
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

export interface KeyChange {
  t: number;
  name: string; // the new key, as it sounds
}

/** Where the key changes (not the start of the song), with the new key. */
export function keyChanges(keys: KeyRegion[] | undefined, transpose: number): KeyChange[] {
  const out: KeyChange[] = [];
  let prev: string | null = null;
  for (const k of keys ?? []) {
    const name = soundingKey(k, transpose);
    if (name && prev !== null && name !== prev) out.push({ t: k.start, name });
    if (name) prev = name;
  }
  return out;
}
