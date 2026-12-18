// Bars, lookups and edits on a chord sheet. The bar rule matches compute_bars in sheet.py.
import { formatTime } from "./format";
import type { ChordSegment, ChordSheet } from "./types";

export const TIME_TOLERANCE = 1e-3;

export interface Bar {
  start: number; // first beat index
  end: number; // end beat index (exclusive)
  number: number; // 0 for a pickup
}

/** Index of the last item whose start time is <= t (binary search). -1 if none. */
export function lastAtOrBefore(times: ArrayLike<number>, t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

export function chordIndexAt(chords: ChordSegment[], t: number): number {
  let lo = 0;
  let hi = chords.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (chords[mid].start <= t + TIME_TOLERANCE) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (ans >= 0 && chords[ans].end > t + TIME_TOLERANCE / 2) return ans;
  return -1;
}

export function downbeatIndices(beats: number[], downbeats: number[]): number[] {
  const out: number[] = [];
  for (const t of downbeats) {
    const i = lastAtOrBefore(beats, t + TIME_TOLERANCE);
    if (i >= 0 && Math.abs(beats[i] - t) <= TIME_TOLERANCE) out.push(i);
  }
  return out;
}

export function computeBars(nBeats: number, downbeatIdx: number[], beatsPerBar: number | null,
  barOffset: number): Bar[] {
  if (!beatsPerBar || downbeatIdx.length === 0 || nBeats <= 0) return [];
  const starts = [...new Set(downbeatIdx.map((d) => d + barOffset))]
    .filter((s) => s >= 0 && s < nBeats)
    .sort((a, b) => a - b);
  if (starts.length === 0) return [];
  const bars: Bar[] = [];
  if (starts[0] > 0) bars.push({ start: 0, end: starts[0], number: 0 });
  starts.forEach((s, i) => {
    bars.push({ start: s, end: i + 1 < starts.length ? starts[i + 1] : nBeats, number: i + 1 });
  });
  return bars;
}

export function sheetBars(sheet: ChordSheet): Bar[] {
  return computeBars(sheet.beats.length, downbeatIndices(sheet.beats, sheet.downbeats),
    sheet.beats_per_bar, sheet.bar_offset);
}

/** Bars to show in the grid. Without a meter, beats are grouped in fours without numbers. */
export function gridBars(sheet: ChordSheet): { bars: Bar[]; metered: boolean } {
  const bars = sheetBars(sheet);
  if (bars.length) return { bars, metered: true };
  const n = sheet.beats.length;
  const out: Bar[] = [];
  for (let i = 0; i < n; i += 4) out.push({ start: i, end: Math.min(i + 4, n), number: i / 4 + 1 });
  return { bars: out, metered: false };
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

/** Where in the song time t is, as a person counts it: "bar 17", "bar 3, beat 2" or "1:05". */
export function placeOf(sheet: ChordSheet, t: number): string {
  const { bars, metered } = gridBars(sheet);
  const beat = lastAtOrBefore(sheet.beats, t + TIME_TOLERANCE);
  if (beat < 0 || !bars.length || Math.abs(sheet.beats[beat] - t) > TIME_TOLERANCE) return formatTime(t);
  if (!metered) return `beat ${beat + 1}`;
  const k = Math.max(0, lastAtOrBefore(bars.map((b) => sheet.beats[b.start]), t + TIME_TOLERANCE));
  const bar = bars[k].number === 0 ? "the pickup" : `bar ${bars[k].number}`;
  const inBar = beat - bars[k].start + 1;
  return inBar === 1 ? bar : `${bar}, beat ${inBar}`;
}

// ---------------------------------------------------------------------------------------------
// Edits. Each returns a new sheet; repeated neighbours are merged.

function clone(sheet: ChordSheet): ChordSheet {
  return { ...sheet, chords: sheet.chords.map((c) => ({ ...c, alts: [...c.alts] })) };
}

export function mergeRepeats(chords: ChordSegment[]): ChordSegment[] {
  const out: ChordSegment[] = [];
  for (const c of chords) {
    const prev = out[out.length - 1];
    if (prev && prev.label === c.label && Math.abs(prev.end - c.start) <= TIME_TOLERANCE) {
      const pd = prev.end - prev.start;
      const cd = c.end - c.start;
      prev.confidence = round3((prev.confidence * pd + c.confidence * cd) / Math.max(pd + cd, 1e-9));
      prev.end = c.end;
    } else out.push({ ...c, alts: [...c.alts] });
  }
  return out;
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/** Set chord i's label. The chosen label counts as certain; the old one becomes an alternative. */
export function setLabel(sheet: ChordSheet, i: number, label: string): ChordSheet {
  const s = clone(sheet);
  const c = s.chords[i];
  if (!c || c.label === label) return sheet;
  const alts = [[c.label, c.confidence] as [string, number], ...c.alts]
    .filter(([l]) => l !== label)
    .slice(0, 3);
  s.chords[i] = { ...c, label, confidence: 1, alts };
  s.chords = mergeRepeats(s.chords);
  return s;
}

/** Remove the change into chord i: it becomes part of the chord before it. */
export function removeChange(sheet: ChordSheet, i: number): ChordSheet {
  if (i <= 0 || i >= sheet.chords.length) return sheet;
  const s = clone(sheet);
  s.chords[i - 1].end = s.chords[i].end;
  s.chords.splice(i, 1);
  s.chords = mergeRepeats(s.chords);
  return s;
}

/** Start a new chord at time t (inside chord i), with the given label. */
export function splitAt(sheet: ChordSheet, t: number, label: string): ChordSheet {
  const i = chordIndexAt(sheet.chords, t);
  if (i < 0) return sheet;
  const c = sheet.chords[i];
  if (t - c.start <= TIME_TOLERANCE) return setLabel(sheet, i, label);
  if (c.end - t <= TIME_TOLERANCE) return sheet;
  const s = clone(sheet);
  const first = { ...c, end: round3(t), alts: [...c.alts] };
  const second = { ...c, start: round3(t), label, confidence: 1,
    alts: [[c.label, c.confidence] as [string, number], ...c.alts].filter(([l]) => l !== label).slice(0, 3) };
  s.chords.splice(i, 1, first, second);
  s.chords = mergeRepeats(s.chords);
  return s;
}

/** Move the change into chord i to time t: the chord before it now ends there, and chord i keeps
 * its end. Neither chord may disappear, and the first chord starts the song. */
export function moveChordStart(sheet: ChordSheet, i: number, t: number): ChordSheet {
  if (i <= 0 || i >= sheet.chords.length) return sheet;
  const at = round3(t);
  const prev = sheet.chords[i - 1];
  const c = sheet.chords[i];
  if (Math.abs(at - c.start) <= TIME_TOLERANCE) return sheet;
  if (at - prev.start <= TIME_TOLERANCE || c.end - at <= TIME_TOLERANCE) return sheet;
  const s = clone(sheet);
  s.chords[i - 1].end = at;
  s.chords[i].start = at;
  return s;
}

/** Start chord i `steps` beats earlier (negative) or later; seconds when there is no beat. */
export function nudgeChord(sheet: ChordSheet, i: number, steps: number): ChordSheet {
  const c = sheet.chords[i];
  if (!c) return sheet;
  const to = stepBeats(sheet.beats, c.start, steps, sheet.duration_s);
  return to === null ? sheet : moveChordStart(sheet, i, to);
}

/** One chord from `start` to `end` (a stretch of the song): the chords there give way to it, and
 * the chord sounding at `end` carries on from there. */
export function setRange(sheet: ChordSheet, start: number, end: number, label: string): ChordSheet {
  const a = round3(Math.max(0, start));
  const b = round3(Math.min(sheet.duration_s, end));
  if (b - a <= TIME_TOLERANCE) return sheet;
  const over = sheet.chords.filter((c) => c.end > a + TIME_TOLERANCE && c.start < b - TIME_TOLERANCE);
  if (!over.length || over.every((c) => c.label === label)) return sheet;
  const first = over[0];
  const fresh: ChordSegment = {
    start: a, end: b, label, confidence: 1,
    alts: [[first.label, first.confidence] as [string, number], ...first.alts].filter(([l]) => l !== label).slice(0, 3),
  };
  const before = sheet.chords.filter((c) => c.start < a - TIME_TOLERANCE)
    .map((c) => ({ ...c, end: Math.min(c.end, a), alts: [...c.alts] }));
  const after = sheet.chords.filter((c) => c.end > b + TIME_TOLERANCE)
    .map((c) => ({ ...c, start: Math.max(c.start, b), alts: [...c.alts] }));
  const out = [...before, fresh, ...after].filter((c) => c.end - c.start > TIME_TOLERANCE);
  return { ...sheet, chords: mergeRepeats(out) };
}

/** The index of the beat at time t, or -1 if t isn't on a beat. */
export function beatIndex(sheet: ChordSheet, t: number): number {
  const i = lastAtOrBefore(sheet.beats, t + TIME_TOLERANCE);
  return i >= 0 && Math.abs(sheet.beats[i] - t) <= TIME_TOLERANCE ? i : -1;
}

/** Unique chords in order of first appearance (for the diagram strip). */
export function uniqueLabels(labels: string[]): string[] {
  const out: string[] = [];
  for (const l of labels) if (l !== "N" && l !== "X" && !out.includes(l)) out.push(l);
  return out;
}
