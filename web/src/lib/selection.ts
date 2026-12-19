// What is selected for editing: one beat or a stretch of beats, the same in Chords and Beat mode.
// It is kept as times (where it started and where it ends now), which chord edits leave alone;
// a beat fix says which beats it covers afterwards (a Span), and the selection follows.
import type { Span } from "./beats";
import { beatIndex, gridBars, lastAtOrBefore, TIME_TOLERANCE, type Bar } from "./sheet";
import type { ChordSheet } from "./types";

export interface Sel {
  anchor: number; // where the selection started (Shift-click and Shift+arrows keep it)
  focus: number; // where it ends now
}

export const single = (t: number): Sel => ({ anchor: t, focus: t });
export const isSingle = (s: Sel) => Math.abs(s.anchor - s.focus) <= TIME_TOLERANCE;
export const selStart = (s: Sel) => Math.min(s.anchor, s.focus);

/** The beats selected, or null if the selection isn't on beats. */
export function spanOf(sheet: ChordSheet, sel: Sel): Span | null {
  const a = beatIndex(sheet, sel.anchor);
  const f = beatIndex(sheet, sel.focus);
  if (a < 0 || f < 0) return null;
  return { from: Math.min(a, f), to: Math.max(a, f) };
}

/** A selection of the beats in a span (from its first beat to its last). */
export function selOf(sheet: ChordSheet, span: Span): Sel {
  const n = sheet.beats.length;
  const from = Math.max(0, Math.min(n - 1, span.from));
  const to = Math.max(0, Math.min(n - 1, span.to));
  return { anchor: sheet.beats[from], focus: sheet.beats[to] };
}

/** Where a stretch ends in the song: at the beat after it, or the end of the song. */
export function spanEnd(sheet: ChordSheet, span: Span): number {
  return span.to + 1 < sheet.beats.length ? sheet.beats[span.to + 1] : sheet.duration_s;
}

/** The bar (an index into `bars`) that beat i is in. */
export function barAt(bars: Bar[], i: number): number {
  return Math.max(0, lastAtOrBefore(bars.map((b) => b.start), i));
}

/** Bars j to k (in either order), as a selection that starts at bar j. */
export function barsSel(sheet: ChordSheet, bars: Bar[], j: number, k: number): Sel {
  const a = bars[j];
  const b = bars[k];
  return k >= j
    ? { anchor: sheet.beats[a.start], focus: sheet.beats[b.end - 1] }
    : { anchor: sheet.beats[a.end - 1], focus: sheet.beats[b.start] };
}

export type Quick = "bar" | "bars8" | "end" | "all";

/** Quick ways to select on a touch screen, from the start of the selection. */
export function quickSel(sheet: ChordSheet, sel: Sel | null, kind: Quick): Sel | null {
  const n = sheet.beats.length;
  if (!n) return null;
  const { bars } = gridBars(sheet);
  const from = sel ? Math.max(0, beatIndex(sheet, selStart(sel))) : 0;
  if (kind === "all") return { anchor: sheet.beats[0], focus: sheet.beats[n - 1] };
  if (kind === "end") return { anchor: sheet.beats[from], focus: sheet.beats[n - 1] };
  const j = barAt(bars, from);
  return barsSel(sheet, bars, j, Math.min(bars.length - 1, j + (kind === "bars8" ? 7 : 0)));
}

/** The selection moved by beats or bars (a second or five without beats); with `extend`, only
 * its end moves. Null past either end of the song. */
export function stepSel(sheet: ChordSheet, sel: Sel, by: { beats?: number; bars?: number }, extend: boolean): Sel | null {
  const n = sheet.beats.length;
  if (!n) {
    const to = sel.focus + (by.beats ?? 0) + 5 * (by.bars ?? 0);
    return to < 0 || to > sheet.duration_s ? null : single(to);
  }
  const f = Math.max(0, lastAtOrBefore(sheet.beats, sel.focus + TIME_TOLERANCE));
  let j: number;
  if (by.bars) {
    const { bars } = gridBars(sheet);
    const b = barAt(bars, f);
    const nb = b + by.bars;
    if (nb < 0 || nb >= bars.length) return null;
    j = Math.min(bars[nb].start + (f - bars[b].start), bars[nb].end - 1);
  } else {
    j = f + (by.beats ?? 0);
    if (j < 0 || j >= n) return null;
  }
  const t = sheet.beats[j];
  return extend ? { anchor: sel.anchor, focus: t } : single(t);
}

/** Do the beats of a span make whole bars? */
export function wholeBars(sheet: ChordSheet, span: Span): boolean {
  const { bars, metered } = gridBars(sheet);
  if (!metered) return false;
  return bars[barAt(bars, span.from)].start === span.from && bars[barAt(bars, span.to)].end === span.to + 1;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What a span is, as a person counts it: "Bars 17–20 · 16 beats", "Bar 3, beat 2". */
export function describeSpan(sheet: ChordSheet, span: Span): string {
  const n = span.to - span.from + 1;
  const count = plural(n, "beat");
  if (span.from === 0 && span.to === sheet.beats.length - 1 && n > 1) return `Whole song · ${count}`;
  const { bars, metered } = gridBars(sheet);
  if (!metered || !bars.length) return n === 1 ? `Beat ${span.from + 1}` : `Beats ${span.from + 1}–${span.to + 1} · ${count}`;
  const bf = barAt(bars, span.from);
  const bt = barAt(bars, span.to);
  const name = (b: number) => (bars[b].number === 0 ? "the pickup" : `bar ${bars[b].number}`);
  const place = (i: number, b: number) => `${name(b)}, beat ${i - bars[b].start + 1}`;
  if (n === 1) return cap(place(span.from, bf));
  if (wholeBars(sheet, span)) {
    if (bf === bt) return `${cap(name(bf))} · ${count}`;
    if (bars[bf].number === 0) return `The pickup to bar ${bars[bt].number} · ${count}`;
    return `Bars ${bars[bf].number}–${bars[bt].number} · ${count}`;
  }
  return `${cap(place(span.from, bf))} to ${place(span.to, bt)} · ${count}`;
}

/** The stretch's length for a sentence: "2 bars" or "6 beats". */
export function spanLength(sheet: ChordSheet, span: Span): string {
  if (wholeBars(sheet, span)) {
    const { bars } = gridBars(sheet);
    return plural(barAt(bars, span.to) - barAt(bars, span.from) + 1, "bar");
  }
  return plural(span.to - span.from + 1, "beat");
}

/** "these 2 bars", or "this bar" (from spanLength). */
export function these(length: string): string {
  return length.startsWith("1 ") ? `this ${length.slice(2)}` : `these ${length}`;
}

/** "the next 2 bars", or "the next bar" (from spanLength). */
export function theNext(length: string): string {
  return `the next ${length.startsWith("1 ") ? length.slice(2) : length}`;
}
