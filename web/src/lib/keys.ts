// Keys as regions of the song, and edits to them. A sheet keeps its key in `key` while the song
// stays in one key, and in `keys` (regions covering the song) once it changes key.
import { lastAtOrBefore, TIME_TOLERANCE } from "./sheet";
import { formatNote, parseNote } from "./theory";
import type { ChordSheet, KeyRegion, Mode } from "./types";

export const MAX_KEY_REGIONS = 100; // as in sheet.py

type KeySheet = Pick<ChordSheet, "key" | "keys" | "duration_s">;

/** The song's keys as regions covering it: its key regions, or one region in its key. */
export function keyRegions(sheet: KeySheet): KeyRegion[] {
  if (sheet.keys?.length) return sheet.keys;
  if (!sheet.key) return [];
  const { tonic, mode, confidence } = sheet.key;
  return [{ start: 0, end: sheet.duration_s, tonic, mode, confidence }];
}

/** The index of the region at time t (-1 if none). */
export function regionAt(regions: KeyRegion[], t: number): number {
  return regions.findIndex((k, i) => k.start - TIME_TOLERANCE <= t
    && (t < k.end - TIME_TOLERANCE / 2 || i === regions.length - 1));
}

const pcOf = (k: { tonic: string }) => {
  try {
    return parseNote(k.tonic);
  } catch {
    return -1;
  }
};

/** A sheet with these regions: one region is just the song's key; with more, the main key is the
 * one most of the song is in (as the analysis picks it). */
function withRegions(sheet: ChordSheet, regions: KeyRegion[]): ChordSheet {
  if (regions.length === 1) {
    const { tonic, mode, confidence } = regions[0];
    return { ...sheet, key: { tonic, mode, confidence }, keys: [] };
  }
  const time = new Map<string, number>();
  for (const r of regions) {
    const id = `${pcOf(r)}:${r.mode}`;
    time.set(id, (time.get(id) ?? 0) + r.end - r.start);
  }
  let main = regions[0];
  for (const r of regions) {
    if ((time.get(`${pcOf(r)}:${r.mode}`) ?? 0) > (time.get(`${pcOf(main)}:${main.mode}`) ?? 0) + 1e-9) main = r;
  }
  const same = regions.filter((r) => pcOf(r) === pcOf(main) && r.mode === main.mode);
  const confidence = Math.max(...same.map((r) => r.confidence));
  return { ...sheet, key: { tonic: main.tonic, mode: main.mode, confidence }, keys: regions };
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** Set the key of region i (tonic as a pitch class). The key counts as certain. */
export function setRegionKey(sheet: ChordSheet, i: number, tonic: number, mode: Mode): ChordSheet {
  const regions = keyRegions(sheet).map((r) => ({ ...r }));
  const r = regions[i];
  if (!r || (pcOf(r) === tonic && r.mode === mode && r.confidence === 1)) return sheet;
  regions[i] = { ...r, tonic: formatNote(tonic, tonic, mode, false), mode, confidence: 1 };
  return withRegions(sheet, regions);
}

/** Start a new key region at time t, in the key it was in (to be changed next). */
export function addKeyChange(sheet: ChordSheet, t: number): ChordSheet {
  const regions = keyRegions(sheet).map((r) => ({ ...r }));
  const i = regionAt(regions, t);
  if (i < 0 || regions.length >= MAX_KEY_REGIONS) return sheet;
  const r = regions[i];
  if (t - r.start <= TIME_TOLERANCE || r.end - t <= TIME_TOLERANCE) return sheet;
  regions.splice(i, 1, { ...r, end: round3(t) }, { ...r, start: round3(t), confidence: 1 });
  return withRegions(sheet, regions);
}

/** Remove the change into region i: the key before it carries on. */
export function removeKeyChange(sheet: ChordSheet, i: number): ChordSheet {
  const regions = keyRegions(sheet).map((r) => ({ ...r }));
  if (i <= 0 || i >= regions.length) return sheet;
  regions[i - 1].end = regions[i].end;
  regions.splice(i, 1);
  return withRegions(sheet, regions);
}

/** Move the change into region i to time t (between the changes around it). */
export function moveKeyChange(sheet: ChordSheet, i: number, t: number): ChordSheet {
  const regions = keyRegions(sheet).map((r) => ({ ...r }));
  if (i <= 0 || i >= regions.length) return sheet;
  const at = round3(t);
  if (Math.abs(at - regions[i].start) <= TIME_TOLERANCE) return sheet;
  if (at - regions[i - 1].start <= TIME_TOLERANCE || regions[i].end - at <= TIME_TOLERANCE) return sheet;
  regions[i - 1].end = at;
  regions[i].start = at;
  return withRegions(sheet, regions);
}

/** The time `steps` beats from t (a whole beat back first when t is between beats), or null past
 * either end. Without beats, a step is a second. */
export function stepBeats(beats: number[], t: number, steps: number, end: number): number | null {
  if (!beats.length) {
    const to = t + steps;
    return to < 0 || to > end ? null : to;
  }
  const i = lastAtOrBefore(beats, t + TIME_TOLERANCE); // the beat at or before t
  const on = i >= 0 && t - beats[i] <= TIME_TOLERANCE;
  const j = steps > 0 || on ? i + steps : i + 1 + steps;
  return j >= 0 && j < beats.length ? beats[j] : null;
}
