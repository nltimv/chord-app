// Chord names as shown in the UI, following the same rules as the exports (export.py).
import { displayLabel, formatChord, formatKey, parseNote, shapeKey, type DisplayOptions } from "./theory";
import type { Key, Mode } from "./types";

export type Namer = (label: string) => string;

function tonicOf(key: Key | null): [number | null, Mode | null] {
  if (!key) return [null, null];
  try {
    return [parseNote(key.tonic), key.mode];
  } catch {
    return [null, null];
  }
}

/** A function from detected labels to the names to show (transposed, capo, simple). */
export function makeNamer(key: Key | null, o: DisplayOptions): Namer {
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

/** The key the song sounds in after transposing (capo doesn't change it). */
export function soundingKey(key: Key | null, transpose: number): string | null {
  const [tonic, mode] = tonicOf(key);
  if (tonic === null || mode === null) return null;
  return formatKey((((tonic + transpose) % 12) + 12) % 12, mode);
}
