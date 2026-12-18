// Fixing the beat by hand. The usual beat-finding mistakes are: twice or half the real speed,
// beats on the "and" between the real ones, the wrong number of beats per bar, and the odd beat
// too many or too few. Each fix returns a new sheet; chords, keys and sections that changed on a
// beat move with that beat, so they stay on the grid. Bar lines are written out as downbeats
// (with no bar offset) so they survive every fix.
import { sheetBars, TIME_TOLERANCE, mergeRepeats } from "./sheet";
import type { ChordSheet } from "./types";

export const MIN_BEATS_PER_BAR = 2;
export const MAX_BEATS_PER_BAR = 12;

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** Beat indices where bars start (not the pickup). */
export function barLines(sheet: ChordSheet): number[] {
  return sheetBars(sheet).filter((b) => b.number > 0).map((b) => b.start);
}

/** Tempo as the backend works it out: 60 / the mean of the beat intervals within 15% of the
 * median. */
export function estimateTempo(beats: number[]): number | null {
  if (beats.length < 2) return null;
  const iv = beats.slice(1).map((b, i) => b - beats[i]);
  const sorted = [...iv].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const med = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  if (med <= 0) return null;
  const inliers = iv.filter((x) => Math.abs(x - med) <= 0.15 * med);
  const period = inliers.length ? inliers.reduce((a, b) => a + b, 0) / inliers.length : med;
  return Math.round((60 / period) * 10) / 10;
}

/** Bar lines every `n` beats from `from` up to `count` beats. */
function every(from: number, n: number, count: number): number[] {
  const out: number[] = [];
  for (let i = Math.max(0, from); i < count; i += n) out.push(i);
  return out;
}

/**
 * The sheet with new beats. `moved(i)` is where old beat i went (a time); chords, keys and
 * sections that changed on old beat i now change there. `lines` are the bar lines as indices
 * into the new beats.
 */
function rebuild(sheet: ChordSheet, beats: number[], moved: (i: number) => number, lines: number[],
  beatsPerBar: number | null): ChordSheet {
  const old = sheet.beats;
  const end = sheet.duration_s;
  const at = (t: number): number => {
    // A time on an old beat follows the beat; anything else (the start, the end) stays.
    let lo = 0;
    let hi = old.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (Math.abs(old[m] - t) <= TIME_TOLERANCE) return Math.min(end, Math.max(0, round3(moved(m))));
      if (old[m] < t) lo = m + 1;
      else hi = m - 1;
    }
    return t;
  };
  // Map each segment's edges and drop the ones that shrank to nothing. The moves keep beats in
  // order, so segments that touched still touch; a segment can only overlap the one before if
  // it had an edge between beats, and then it starts where that one ends.
  function remap<T extends { start: number; end: number }>(segs: T[]): T[] {
    const out: T[] = [];
    for (const s of segs) {
      const prev = out[out.length - 1];
      const start = prev ? Math.max(at(s.start), prev.end) : at(s.start);
      const stop = at(s.end);
      if (stop - start > TIME_TOLERANCE) out.push({ ...s, start, end: stop });
    }
    return out;
  }
  const kept = [...new Set(lines)].filter((i) => i >= 0 && i < beats.length).sort((a, b) => a - b);
  return {
    ...sheet,
    beats,
    downbeats: beatsPerBar ? kept.map((i) => beats[i]) : [],
    beats_per_bar: beatsPerBar,
    bar_offset: 0,
    tempo_bpm: estimateTempo(beats) ?? sheet.tempo_bpm,
    chords: mergeRepeats(remap(sheet.chords)),
    keys: sheet.keys ? remap(sheet.keys) : sheet.keys,
    sections: remap(sheet.sections),
  };
}

/** Beats per bar, from the first bar line on (from the first beat if there are no bar lines). */
export function setBeatsPerBar(sheet: ChordSheet, n: number): ChordSheet {
  const per = Math.max(MIN_BEATS_PER_BAR, Math.min(MAX_BEATS_PER_BAR, Math.round(n)));
  if (!sheet.beats.length || per === sheet.beats_per_bar) return sheet;
  const first = barLines(sheet)[0] ?? 0;
  return rebuild(sheet, sheet.beats, (i) => sheet.beats[i], every(first, per, sheet.beats.length), per);
}

/** A beat halfway between each two (the beat was found at half the speed). Bars keep their
 * number of beats, so there are twice as many. */
export function doubleBeats(sheet: ChordSheet): ChordSheet {
  const old = sheet.beats;
  if (old.length < 2) return sheet;
  const beats: number[] = [];
  old.forEach((b, i) => {
    beats.push(b);
    if (i + 1 < old.length) beats.push(round3((b + old[i + 1]) / 2));
  });
  // One more after the last beat, if the song goes on that long.
  const last = old[old.length - 1] + (old[old.length - 1] - old[old.length - 2]) / 2;
  if (last < sheet.duration_s - TIME_TOLERANCE) beats.push(round3(last));
  const per = sheet.beats_per_bar;
  const first = barLines(sheet)[0];
  return rebuild(sheet, beats, (i) => old[i], per && first !== undefined ? every(2 * first, per, beats.length) : [], per);
}

/** Every other beat (the beat was found at twice the speed): the ones on the first bar line's
 * side. Bars keep their number of beats, so there are half as many. */
export function halveBeats(sheet: ChordSheet): ChordSheet {
  const old = sheet.beats;
  if (old.length < 4) return sheet;
  const first = barLines(sheet)[0];
  const parity = (first ?? 0) % 2;
  const beats = old.filter((_, i) => i % 2 === parity);
  // A change on a dropped beat moves to the next beat that stays (or the one before, at the end).
  const moved = (i: number) => (i % 2 === parity ? old[i] : i + 1 < old.length ? old[i + 1] : old[i - 1]);
  const per = sheet.beats_per_bar;
  return rebuild(sheet, beats, moved,
    per && first !== undefined ? every((first - parity) / 2, per, beats.length) : [], per);
}

/** Every beat half a beat later (the beat was found on the "and"). Bar lines stay on the same
 * beats. The last beat goes if there is no room for it. */
export function shiftHalfBeat(sheet: ChordSheet): ChordSheet {
  const old = sheet.beats;
  if (old.length < 2) return sheet;
  const beats = old.slice(0, -1).map((b, i) => round3((b + old[i + 1]) / 2));
  const last = old[old.length - 1] + (old[old.length - 1] - old[old.length - 2]) / 2;
  if (last < sheet.duration_s - TIME_TOLERANCE) beats.push(round3(last));
  const moved = (i: number) => beats[Math.min(i, beats.length - 1)];
  return rebuild(sheet, beats, moved, barLines(sheet), sheet.beats_per_bar);
}

/** A bar starts at beat k, and every `beats_per_bar` beats after it; bars before it stay. */
export function startBarAt(sheet: ChordSheet, k: number): ChordSheet {
  if (k < 0 || k >= sheet.beats.length) return sheet;
  const per = sheet.beats_per_bar ?? 4;
  const lines = barLines(sheet);
  if (sheet.beats_per_bar && lines.includes(k)) return sheet;
  const before = sheet.beats_per_bar ? lines.filter((i) => i < k) : [];
  return rebuild(sheet, sheet.beats, (i) => sheet.beats[i], [...before, ...every(k, per, sheet.beats.length)], per);
}

/** Remove beat k (a beat found where there is none). Its bar gets a beat shorter; a chord that
 * changed on it changes on the next beat. */
export function removeBeat(sheet: ChordSheet, k: number): ChordSheet {
  const old = sheet.beats;
  if (k < 0 || k >= old.length || old.length <= 2) return sheet;
  const beats = old.filter((_, i) => i !== k);
  const moved = (i: number) => (i !== k ? old[i] : k + 1 < old.length ? old[k + 1] : old[k - 1]);
  const lines = barLines(sheet).map((i) => (i > k ? i - 1 : i)).filter((i) => i < beats.length);
  return rebuild(sheet, beats, moved, lines, sheet.beats_per_bar);
}

/** Add a beat halfway between beat k and the next (a beat that was missed); after the last
 * beat, one beat-length after it. Its bar gets a beat longer. */
export function addBeatAfter(sheet: ChordSheet, k: number): ChordSheet {
  const old = sheet.beats;
  if (k < 0 || k >= old.length) return sheet;
  let t: number;
  if (k + 1 < old.length) t = (old[k] + old[k + 1]) / 2;
  else if (k > 0) t = old[k] + (old[k] - old[k - 1]);
  else return sheet;
  t = round3(t);
  if (t - old[k] <= TIME_TOLERANCE || t >= sheet.duration_s - TIME_TOLERANCE) return sheet;
  if (k + 1 < old.length && old[k + 1] - t <= TIME_TOLERANCE) return sheet;
  const beats = [...old.slice(0, k + 1), t, ...old.slice(k + 1)];
  const lines = barLines(sheet).map((i) => (i > k ? i + 1 : i));
  return rebuild(sheet, beats, (i) => old[i], lines, sheet.beats_per_bar);
}

/** Add a beat one beat-length before the first (a song whose first beats were missed). */
export function addBeatBefore(sheet: ChordSheet): ChordSheet {
  const old = sheet.beats;
  if (old.length < 2) return sheet;
  const t = round3(old[0] - (old[1] - old[0]));
  if (t < 0) return sheet;
  const beats = [t, ...old];
  const lines = barLines(sheet).map((i) => i + 1);
  return rebuild(sheet, beats, (i) => old[i], lines, sheet.beats_per_bar);
}

/** Do two sheets have the same beats and bar lines? */
export function sameBeats(a: ChordSheet, b: ChordSheet): boolean {
  const near = (x: number[], y: number[]) => x.length === y.length && x.every((t, i) => Math.abs(t - y[i]) <= TIME_TOLERANCE);
  return near(a.beats, b.beats) && a.beats_per_bar === b.beats_per_bar &&
    near(barLines(a).map((i) => a.beats[i]), barLines(b).map((i) => b.beats[i]));
}
