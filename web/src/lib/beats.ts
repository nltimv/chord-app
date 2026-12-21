// Fixing the beat by hand. The usual beat-finding mistakes are: twice or half the real speed,
// beats on the "and" between the real ones, uneven beats where the music is steady, the wrong
// number of beats per bar, and the odd beat too many or too few. Often only part of a song is
// wrong, so every fix works on a stretch of beats (a Span; the whole song is just the longest
// one), and the beats before and after it stay where they are.
//
// Each fix returns the new sheet and the stretch it now covers, or null if it changes nothing.
// Chords, keys and sections that changed on a beat move with that beat, so they stay on the grid.
// Bar lines are written out as downbeats (with no bar offset) so they survive every fix.
import { sheetBars, TIME_TOLERANCE, mergeRepeats, type Bar } from "./sheet";
import type { ChordSheet } from "./types";

export const MIN_BEATS_PER_BAR = 2;
export const MAX_BEATS_PER_BAR = 12;

/** Beats from..to (indices, both included). */
export interface Span {
  from: number;
  to: number;
}

export interface Fix {
  sheet: ChordSheet;
  span: Span; // the stretch the fix covers now (to select afterwards)
}

/** Two beats closer together than this would be a mistake. */
const MIN_GAP_S = 0.05;
/** "A little": this share of a beat. */
const NUDGE = 0.1;
/** A beat is uneven when it is this much longer or shorter than the beats around it. */
const UNEVEN = 0.15;

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const clampPer = (n: number) => Math.max(MIN_BEATS_PER_BAR, Math.min(MAX_BEATS_PER_BAR, Math.round(n)));

function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The whole song as a stretch. */
export function wholeSong(sheet: ChordSheet): Span {
  return { from: 0, to: Math.max(0, sheet.beats.length - 1) };
}

/** The stretch within the song's beats (null if there are none). */
function fit(sheet: ChordSheet, span: Span): Span | null {
  const n = sheet.beats.length;
  if (!n) return null;
  const from = Math.max(0, Math.min(n - 1, Math.min(span.from, span.to)));
  const to = Math.max(0, Math.min(n - 1, Math.max(span.from, span.to)));
  return { from, to };
}

/** Beat indices where bars start (not the pickup). */
export function barLines(sheet: ChordSheet): number[] {
  return sheetBars(sheet).filter((b) => b.number > 0).map((b) => b.start);
}

/** Tempo as the backend works it out: 60 / the mean of the beat intervals within 15% of the
 * median. */
export function estimateTempo(beats: number[]): number | null {
  if (beats.length < 2) return null;
  const iv = beats.slice(1).map((b, i) => b - beats[i]);
  const med = median(iv);
  if (!(med > 0)) return null;
  const inliers = iv.filter((x) => Math.abs(x - med) <= 0.15 * med);
  const period = inliers.length ? inliers.reduce((a, b) => a + b, 0) / inliers.length : med;
  return Math.round((60 / period) * 10) / 10;
}

/** Bar lines every `n` beats from `from` up to (not including) `end`. */
function every(from: number, n: number, end: number): number[] {
  const out: number[] = [];
  for (let i = Math.max(0, from); i < end; i += n) out.push(i);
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

/** The bar lines before, inside and after a stretch. */
function linesAround(sheet: ChordSheet, s: Span) {
  const lines = barLines(sheet);
  return {
    before: lines.filter((i) => i < s.from),
    inside: lines.filter((i) => i >= s.from && i <= s.to),
    after: lines.filter((i) => i > s.to),
  };
}

const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** A beat halfway between each two in the stretch (it was found at half the speed). Bars keep
 * their number of beats, laid out from the first bar line in the stretch, so it gets twice as
 * many bars; the bars after it stay as they were. */
export function doubleBeats(sheet: ChordSheet, span: Span = wholeSong(sheet)): Fix | null {
  const old = sheet.beats;
  const n = old.length;
  const s = fit(sheet, span);
  if (!s || n < 2) return null;
  const beats = old.slice(0, s.from);
  for (let k = s.from; k <= s.to; k++) {
    beats.push(old[k]);
    // The last beat of the song gets one after it, if the song goes on that long.
    const mid = k + 1 < n ? (old[k] + old[k + 1]) / 2 : old[k] + (old[k] - old[k - 1]) / 2;
    if (k + 1 < n || mid < sheet.duration_s - TIME_TOLERANCE) beats.push(round3(mid));
  }
  const to = beats.length - 1;
  const added = to - s.to;
  if (!added) return null;
  beats.push(...old.slice(s.to + 1));
  const per = sheet.beats_per_bar;
  const { before, inside, after } = linesAround(sheet, s);
  const mid = per && inside.length ? every(s.from + 2 * (inside[0] - s.from), per, to + 1) : [];
  const lines = [...before, ...mid, ...after.map((i) => i + added)];
  return { sheet: rebuild(sheet, beats, (i) => old[i], lines, per), span: { from: s.from, to } };
}

/** Every other beat in the stretch (it was found at twice the speed): the ones on the side of
 * its first bar line. Bars keep their number of beats, so it gets half as many bars. A chord that
 * changed on a dropped beat changes on the next beat. */
export function halveBeats(sheet: ChordSheet, span: Span = wholeSong(sheet)): Fix | null {
  const old = sheet.beats;
  const n = old.length;
  const s = fit(sheet, span);
  if (!s || s.to - s.from < 1) return null;
  const { before, inside, after } = linesAround(sheet, s);
  const parity = ((inside[0] ?? s.from) - s.from) % 2;
  const dropped = (i: number) => i >= s.from && i <= s.to && (i - s.from) % 2 !== parity;
  const beats = old.filter((_, i) => !dropped(i));
  if (beats.length < 2) return null;
  const removed = n - beats.length;
  const moved = (i: number) => (!dropped(i) ? old[i] : i + 1 < n ? old[i + 1] : old[i - 1]);
  const to = s.to - removed;
  const per = sheet.beats_per_bar;
  const mid = per && inside.length ? every(s.from + ((inside[0] - s.from - parity) >> 1), per, to + 1) : [];
  const lines = [...before, ...mid, ...after.map((i) => i - removed)];
  return { sheet: rebuild(sheet, beats, moved, lines, per), span: { from: s.from, to } };
}

/** The most beats "Even out" may make of a stretch. */
export function maxEvenCount(sheet: ChordSheet, span: Span): number {
  const s = fit(sheet, span);
  if (!s) return 1;
  const old = sheet.beats;
  const length = s.to + 1 < old.length ? old[s.to + 1] - old[s.from] : old[s.to] - old[s.from];
  const extra = s.to + 1 < old.length ? 0 : 1;
  return Math.max(1, Math.floor(length / (MIN_GAP_S * 2)) + extra);
}

/**
 * The beats in the stretch spaced evenly (they wobble where the music is steady). The first beat
 * and the beat after the stretch stay where they are (at the end of the song: the first and the
 * last beat), and the beats between are spread evenly, `count` of them (as many as there were,
 * unless another number is given: for a beat too many or too few). Bar lines and chords stay on
 * their beats; with a different number of beats, on the new beat nearest to where they were.
 */
export function evenOut(sheet: ChordSheet, span: Span, count?: number): Fix | null {
  const old = sheet.beats;
  const n = old.length;
  const s = fit(sheet, span);
  if (!s) return null;
  const had = s.to - s.from + 1;
  const want = Math.round(count ?? had);
  if (want < 1 || want > maxEvenCount(sheet, s)) return null;
  const a = old[s.from];
  const fresh: number[] = [];
  if (s.to + 1 < n) {
    const step = (old[s.to + 1] - a) / want;
    for (let k = 0; k < want; k++) fresh.push(round3(a + k * step));
  } else {
    if (want < 2 || s.to === s.from) return null;
    const step = (old[s.to] - a) / (want - 1);
    for (let k = 0; k < want; k++) fresh.push(round3(a + k * step));
  }
  return replaceStretch(sheet, s, fresh);
}

/** The slowest and fastest tempo to even out at (BPM). */
export const MIN_BPM = 20;
export const MAX_BPM = 300;

/**
 * The beats in the stretch at exactly `bpm`, from its first beat: for a song played to a steady
 * tempo whose beats were found a little off. Where a beat follows the stretch it stays where it is,
 * and the stretch gets as many beats as fit best before it (so only its last beat may be a little
 * longer or shorter); at the end of the song, the beats go on to about where the last one was.
 * Bar lines and chords go with their beats, as for `evenOut`.
 */
export function evenOutAtTempo(sheet: ChordSheet, span: Span, bpm: number): Fix | null {
  const old = sheet.beats;
  const s = fit(sheet, span);
  if (!s || !(bpm >= MIN_BPM && bpm <= MAX_BPM)) return null;
  const step = 60 / bpm;
  const a = old[s.from];
  let count: number;
  if (s.to + 1 < old.length) {
    count = Math.max(1, Math.round((old[s.to + 1] - a) / step));
    // The last beat must not come too close to the one after the stretch.
    while (count > 1 && old[s.to + 1] - (a + (count - 1) * step) < MIN_GAP_S * 2) count--;
  } else {
    count = Math.floor((old[s.to] - a) / step + 0.5) + 1;
    while (count > 1 && a + (count - 1) * step >= sheet.duration_s - TIME_TOLERANCE) count--;
  }
  const fresh = Array.from({ length: count }, (_, k) => round3(a + k * step));
  return replaceStretch(sheet, s, fresh);
}

/** The stretch's beats replaced by `fresh` (in order, from its first beat). Bar lines and chords
 * stay on their beats: by position when there are as many beats as before, else on the new beat
 * nearest to where they were. Null when nothing would change. */
function replaceStretch(sheet: ChordSheet, s: Span, fresh: number[]): Fix | null {
  const old = sheet.beats;
  const had = s.to - s.from + 1;
  const want = fresh.length;
  if (want === had && fresh.every((t, k) => Math.abs(t - old[s.from + k]) <= TIME_TOLERANCE)) return null;
  const nearest = (t: number) => {
    let best = 0;
    for (let k = 1; k < fresh.length; k++) if (Math.abs(fresh[k] - t) < Math.abs(fresh[best] - t)) best = k;
    return best;
  };
  // Where old beat i (in the stretch) is now, as an index into `fresh`.
  const place = (i: number) => (want === had ? i - s.from : nearest(old[i]));
  const beats = [...old.slice(0, s.from), ...fresh, ...old.slice(s.to + 1)];
  const moved = (i: number) => (i >= s.from && i <= s.to ? fresh[place(i)] : old[i]);
  const delta = want - had;
  const { before, inside, after } = linesAround(sheet, s);
  const lines = [...before, ...inside.map((i) => s.from + place(i)), ...after.map((i) => i + delta)];
  return { sheet: rebuild(sheet, beats, moved, lines, sheet.beats_per_bar), span: { from: s.from, to: s.from + want - 1 } };
}

/** How far "a little" moves the beats in a stretch: a tenth of a beat there (in seconds). */
export function nudgeStep(sheet: ChordSheet, span: Span): number {
  const s = fit(sheet, span);
  const old = sheet.beats;
  if (!s || old.length < 2) return 0;
  const iv: number[] = [];
  for (let i = Math.max(0, s.from - 1); i <= Math.min(old.length - 2, s.to); i++) iv.push(old[i + 1] - old[i]);
  return Math.max(0.01, round3(median(iv) * NUDGE));
}

/** The beats in the stretch a little earlier (dir -1) or later (+1); the beats around it stay.
 * Null where they would come too close to a beat outside it. */
export function nudgeBeats(sheet: ChordSheet, span: Span, dir: -1 | 1): Fix | null {
  const old = sheet.beats;
  const s = fit(sheet, span);
  if (!s) return null;
  const step = dir * nudgeStep(sheet, s);
  if (!step) return null;
  const first = old[s.from] + step;
  const last = old[s.to] + step;
  if (first < 0 || (s.from > 0 && first - old[s.from - 1] < MIN_GAP_S)) return null;
  if (last > sheet.duration_s - MIN_GAP_S || (s.to + 1 < old.length && old[s.to + 1] - last < MIN_GAP_S)) return null;
  const beats = old.map((t, i) => (i >= s.from && i <= s.to ? round3(t + step) : t));
  return { sheet: rebuild(sheet, beats, (i) => beats[i], barLines(sheet), sheet.beats_per_bar), span: s };
}

/** The beats in the stretch half a beat later (they were found on the "and"). Bar lines stay on
 * the same beats. The last beat of the song goes if there is no room for it. */
export function halfBeatLater(sheet: ChordSheet, span: Span = wholeSong(sheet)): Fix | null {
  const old = sheet.beats;
  const n = old.length;
  const s = fit(sheet, span);
  if (!s || n < 2) return null;
  const beats: number[] = [];
  old.forEach((t, i) => {
    if (i < s.from || i > s.to) beats.push(t);
    else if (i + 1 < n) beats.push(round3((t + old[i + 1]) / 2));
    else {
      const mid = t + (t - old[i - 1]) / 2;
      if (mid < sheet.duration_s - TIME_TOLERANCE) beats.push(round3(mid));
    }
  });
  const to = Math.min(s.to, beats.length - 1);
  if (to < s.from || beats.length < 2) return null;
  const moved = (i: number) => beats[Math.min(i, beats.length - 1)];
  return { sheet: rebuild(sheet, beats, moved, barLines(sheet), sheet.beats_per_bar), span: { from: s.from, to } };
}

/** The number of beats in the bars of a stretch: the first bar that starts in it (or the one it
 * starts in). Null without bar lines. */
export function barLength(sheet: ChordSheet, span: Span): number | null {
  const s = fit(sheet, span);
  if (!s || !sheet.beats_per_bar) return null;
  const bars = sheetBars(sheet).filter((b) => b.number > 0);
  if (!bars.length) return null;
  const first = bars.find((b) => b.start >= s.from && b.start <= s.to) ??
    bars.find((b) => b.start <= s.from && s.from < b.end);
  return first ? first.end - first.start : sheet.beats_per_bar;
}

/**
 * Bars of `n` beats in the stretch, from its first bar line (or its first beat), and a bar line on
 * the beat after it, so the bars after it stay as they were. For the whole song this is the
 * song's beats per bar. Needs bar lines (see startBarAt for a song without them).
 */
export function setBarLength(sheet: ChordSheet, span: Span, n: number): Fix | null {
  const s = fit(sheet, span);
  const lines = barLines(sheet);
  if (!s || !sheet.beats_per_bar || !lines.length) return null;
  const per = clampPer(n);
  const count = sheet.beats.length;
  const whole = s.from === 0 && s.to === count - 1;
  let next: number[];
  let songPer = sheet.beats_per_bar;
  if (whole) {
    next = every(lines[0], per, count);
    songPer = per;
  } else {
    const { before, inside, after } = linesAround(sheet, s);
    const mid = every(inside[0] ?? s.from, per, s.to + 1);
    next = [...before, ...mid, ...(s.to + 1 < count ? [s.to + 1] : []), ...after];
    next = [...new Set(next)].sort((a, b) => a - b);
  }
  if (sameList(next, lines) && songPer === sheet.beats_per_bar) return null;
  return { sheet: rebuild(sheet, sheet.beats, (i) => sheet.beats[i], next, songPer), span: s };
}

/** The bar lines in the stretch a beat earlier (-1) or later (+1); the ones outside it stay. For
 * a stretch at the start or the end of the song, bars are added where the move leaves room. */
export function moveBarLines(sheet: ChordSheet, span: Span, delta: -1 | 1): Fix | null {
  const s = fit(sheet, span);
  const per = sheet.beats_per_bar;
  if (!s || !per) return null;
  const count = sheet.beats.length;
  const { before, inside, after } = linesAround(sheet, s);
  if (!inside.length) return null;
  let next = [...new Set([...before, ...inside.map((i) => i + delta), ...after])]
    .filter((i) => i >= 0 && i < count).sort((a, b) => a - b);
  if (!next.length) return null;
  // A pickup as long as a bar becomes a bar; so does a last bar twice as long as one.
  if (s.from === 0) while (next[0] >= per) next = [next[0] - per, ...next];
  if (s.to === count - 1) while (count - next[next.length - 1] > per) next = [...next, next[next.length - 1] + per];
  const lines = barLines(sheet);
  if (sameList(next, lines)) return null;
  return { sheet: rebuild(sheet, sheet.beats, (i) => sheet.beats[i], next, per), span: s };
}

/** A bar starts at beat k, and every `beats_per_bar` beats after it (4 in a song without bar
 * lines); bars before it stay. */
export function startBarAt(sheet: ChordSheet, k: number): Fix | null {
  if (k < 0 || k >= sheet.beats.length) return null;
  const per = sheet.beats_per_bar ?? 4;
  const lines = barLines(sheet);
  if (sheet.beats_per_bar && lines.includes(k)) return null;
  const before = sheet.beats_per_bar ? lines.filter((i) => i < k) : [];
  return {
    sheet: rebuild(sheet, sheet.beats, (i) => sheet.beats[i], [...before, ...every(k, per, sheet.beats.length)], per),
    span: { from: k, to: k },
  };
}

/** Remove the beats in the stretch (found where there are none). Their bar gets shorter; a chord
 * or a bar that started on one of them starts on the next beat. */
export function removeBeats(sheet: ChordSheet, span: Span): Fix | null {
  const old = sheet.beats;
  const n = old.length;
  const s = fit(sheet, span);
  if (!s) return null;
  const gone = s.to - s.from + 1;
  if (n - gone < 2) return null;
  const beats = [...old.slice(0, s.from), ...old.slice(s.to + 1)];
  const inStretch = (i: number) => i >= s.from && i <= s.to;
  const moved = (i: number) => (!inStretch(i) ? old[i] : s.to + 1 < n ? old[s.to + 1] : old[s.from - 1]);
  const { before, inside, after } = linesAround(sheet, s);
  const lines = [...before, ...(inside.length ? [s.from] : []), ...after.map((i) => i - gone)];
  const k = Math.min(s.from, beats.length - 1);
  return { sheet: rebuild(sheet, beats, moved, lines, sheet.beats_per_bar), span: { from: k, to: k } };
}

/** Add a beat halfway between beat k and the next (a beat that was missed); after the last
 * beat, one beat-length after it. Its bar gets a beat longer. */
export function addBeatAfter(sheet: ChordSheet, k: number): Fix | null {
  const old = sheet.beats;
  if (k < 0 || k >= old.length) return null;
  let t: number;
  if (k + 1 < old.length) t = (old[k] + old[k + 1]) / 2;
  else if (k > 0) t = old[k] + (old[k] - old[k - 1]);
  else return null;
  t = round3(t);
  if (t - old[k] <= TIME_TOLERANCE || t >= sheet.duration_s - TIME_TOLERANCE) return null;
  if (k + 1 < old.length && old[k + 1] - t <= TIME_TOLERANCE) return null;
  const beats = [...old.slice(0, k + 1), t, ...old.slice(k + 1)];
  const lines = barLines(sheet).map((i) => (i > k ? i + 1 : i));
  return { sheet: rebuild(sheet, beats, (i) => old[i], lines, sheet.beats_per_bar), span: { from: k, to: k } };
}

/** Add a beat one beat-length before the first (a song whose first beats were missed). */
export function addBeatBefore(sheet: ChordSheet): Fix | null {
  const old = sheet.beats;
  if (old.length < 2) return null;
  const t = round3(old[0] - (old[1] - old[0]));
  if (t < 0) return null;
  const beats = [t, ...old];
  const lines = barLines(sheet).map((i) => i + 1);
  return { sheet: rebuild(sheet, beats, (i) => old[i], lines, sheet.beats_per_bar), span: { from: 1, to: 1 } };
}

/** Do two sheets have the same beats and bar lines? */
export function sameBeats(a: ChordSheet, b: ChordSheet): boolean {
  const near = (x: number[], y: number[]) => x.length === y.length && x.every((t, i) => Math.abs(t - y[i]) <= TIME_TOLERANCE);
  return near(a.beats, b.beats) && a.beats_per_bar === b.beats_per_bar &&
    near(barLines(a).map((i) => a.beats[i]), barLines(b).map((i) => b.beats[i]));
}

// ---------------------------------------------------------------------------------------------
// Seeing the beat: how long each beat is, the tempo, and the beats that stand out.

/** How long each beat lasts, to the next one (the last beat: as long as the one before). */
export function beatLengths(beats: number[]): number[] {
  const n = beats.length;
  if (n < 2) return beats.map(() => 1);
  const out = beats.slice(1).map((b, i) => b - beats[i]);
  out.push(out[n - 2]);
  return out;
}

/** Beats more than 15% longer or shorter than the beats on each side of them (the three before
 * and the three after): one that wobbles, or one missed or found where there is none. Where the
 * tempo changes, even for just a bar, a beat is like the beats on one side of it, so it isn't
 * marked: the tempo line shows that instead. */
export function unevenBeats(beats: number[]): boolean[] {
  const iv = beats.slice(1).map((b, i) => b - beats[i]);
  const off = (x: number, side: number[]) => {
    const med = median(side);
    return Math.abs(x - med) > UNEVEN * med;
  };
  return beats.map((_, i) => {
    if (i >= iv.length) return false;
    // Near the start or the end, one side may be short, or empty.
    const sides = [iv.slice(Math.max(0, i - 3), i), iv.slice(i + 1, i + 4)].filter((side) => side.length);
    return sides.flat().length >= 2 && sides.every((side) => off(iv[i], side));
  });
}

/** The tempo of a stretch (BPM, from its median beat), or null for a single last beat. */
export function spanTempo(beats: number[], span: Span): number | null {
  const iv: number[] = [];
  for (let i = span.from; i <= Math.min(span.to, beats.length - 2); i++) iv.push(beats[i + 1] - beats[i]);
  const med = median(iv);
  return med > 0 ? 60 / med : null;
}

/** The tempo of one bar (BPM, from its mean beat, counting the beat after it). */
export function barTempo(beats: number[], bar: Bar): number | null {
  const end = Math.min(bar.end, beats.length - 1);
  if (end <= bar.start) return spanTempo(beats, { from: Math.max(0, bar.start - 1), to: bar.start - 1 });
  return 60 / ((beats[end] - beats[bar.start]) / (end - bar.start));
}

/** "half" or "double" when a stretch of at least four beats runs at about half or twice the
 * song's tempo. */
export function tempoHint(sheet: ChordSheet, span: Span): "half" | "double" | null {
  const s = fit(sheet, span);
  if (!s || s.to - s.from < 3) return null;
  const song = estimateTempo(sheet.beats);
  const here = spanTempo(sheet.beats, s);
  if (!song || !here) return null;
  const r = here / song;
  if (r > 0.44 && r < 0.57) return "half";
  if (r > 1.75 && r < 2.25) return "double";
  return null;
}
