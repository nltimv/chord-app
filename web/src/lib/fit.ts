// Fitting chord names into the space they have (a beat cell in the bar grid, a block in the
// timeline): a little smaller first, then on two lines, and only cut short as a last resort.

/** Width of the text in px when set at a font size of 1px. */
export type Measure = (text: string) => number;

export interface Fit {
  size: number; // font size in px
  lines: string[]; // one or two lines
}

const ROOT = /^[A-G][♯♭#b]?/;

/** Where a chord name may break: before the bass ("Em7" / "/G"), else after the root. */
export function splitName(name: string): string[] {
  const slash = name.lastIndexOf("/");
  if (slash > 0) return [name.slice(0, slash), name.slice(slash)];
  const m = ROOT.exec(name);
  if (m && name.length - m[0].length >= 3) return [m[0], name.slice(m[0].length)];
  return [name];
}

/**
 * Font size and lines for `name` in `width` px. One line at `max` if it fits; one line down to
 * `shrink` × max; otherwise two lines (or, for a long slash chord, three: root, type, bass) if
 * that gives a bigger font, at most `twoLineMax` (`threeLineMax`); never below `min`, where the
 * text is cut short with an ellipsis.
 */
export function fitChord(name: string, width: number, max: number, min: number, measure: Measure,
  { shrink = 0.8, twoLineMax = max * 0.85, threeLineMax = 12, lines = 3 } = {}): Fit {
  const round = (x: number) => Math.floor(x * 2) / 2;
  const fits = (parts: string[]) => width / Math.max(...parts.map(measure), 1e-6);
  const one = fits([name]);
  if (one >= max) return { size: max, lines: [name] };
  if (one >= shrink * max || lines < 2) return { size: round(Math.max(min, one)), lines: [name] };
  let best: Fit = { size: one, lines: [name] };
  const two = splitName(name);
  if (two.length === 2) {
    const size = Math.min(twoLineMax, fits(two));
    if (size > best.size) best = { size, lines: two };
    const head = splitName(two[0]);
    if (lines >= 3 && size < min && two[1].startsWith("/") && head.length === 2) {
      const three = [...head, two[1]];
      const size3 = Math.min(threeLineMax, fits(three));
      if (size3 > best.size) best = { size: size3, lines: three };
    }
  }
  return { size: round(Math.max(min, best.size)), lines: best.lines };
}

let ctx: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();

/** Measure text in the chord font (semibold), with a canvas. */
export const measureChord: Measure = (text) => {
  let w = widths.get(text);
  if (w !== undefined) return w;
  if (ctx === undefined) {
    ctx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (ctx) {
      const family = getComputedStyle(document.documentElement).getPropertyValue("--font-chord").trim();
      ctx.font = `600 100px ${family || "system-ui, sans-serif"}`;
    }
  }
  // The canvas ignores the chord font's tabular figures and measures about 3% narrower than the
  // page renders, hence the margin. Without a canvas, a rough average for this font.
  w = ctx ? (ctx.measureText(text).width / 100) * 1.05 : text.length * 0.65;
  widths.set(text, w);
  return w;
};
