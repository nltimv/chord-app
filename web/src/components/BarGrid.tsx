// The bar grid: one cell per beat, bars numbered, the current beat lit. It follows playback and
// stops following when the person scrolls; "Back to now" turns following on again.
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useClock, type Clock } from "../lib/clock";
import type { KeyMark, Namer } from "../lib/display";
import { fitChord, measureChord } from "../lib/fit";
import { chordIndexAt, gridBars, lastAtOrBefore, TIME_TOLERANCE, type Bar } from "../lib/sheet";
import type { ChordSheet } from "../lib/types";
import type { Selection } from "./ChordEditor";

interface Cell {
  beat: number;
  chord: number; // index into sheet.chords, -1 for none
  name: string | null; // shown where the chord changes and at the start of each bar
  span: number; // beats the name may use (to the next change in this bar)
  unsure: boolean;
}

interface Props {
  sheet: ChordSheet;
  namer: Namer;
  keys: KeyMark[];
  selectedKey: number | null;
  onPickKey: ((index: number) => void) | null; // null: keys can't be changed (Edit mode is off)
  clock: Clock;
  lowConfidence: number;
  selection: Selection | null;
  onPick: (t: number) => void;
  following: boolean;
  stickyRef: RefObject<HTMLElement | null>;
}

export default function BarGrid({
  sheet, namer, keys, selectedKey, onPickKey, clock, lowConfidence, selection, onPick, following, stickyRef,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const { bars, metered } = useMemo(() => gridBars(sheet), [sheet]);
  const cells = useMemo(() => {
    const out: Cell[][] = [];
    let prev = -2;
    for (const b of bars) {
      const row: Cell[] = [];
      for (let i = b.start; i < b.end; i++) {
        const ci = chordIndexAt(sheet.chords, sheet.beats[i]);
        const label = ci >= 0 ? sheet.chords[ci].label : "N";
        const show = i === b.start || ci !== prev;
        row.push({
          beat: i, chord: ci, name: show ? namer(label, sheet.beats[i]) : null, span: 1,
          unsure: ci >= 0 && sheet.chords[ci].confidence < lowConfidence,
        });
        prev = ci;
      }
      for (let k = row.length - 1, run = 0; k >= 0; k--) {
        run++;
        if (row[k].name !== null) {
          row[k].span = run;
          run = 0;
        }
      }
      out.push(row);
    }
    return out;
  }, [bars, sheet, namer, lowConfidence]);

  // Each key above the bar it starts in (the first key above the first bar).
  const barKeys = useMemo(() => {
    const starts = bars.map((b) => sheet.beats[b.start]);
    const out = new Map<number, KeyMark[]>();
    for (const m of keys) {
      const k = Math.max(0, lastAtOrBefore(starts, m.t + 1e-3));
      if (k < bars.length) out.set(k, [...(out.get(k) ?? []), m]);
    }
    return out;
  }, [keys, bars, sheet.beats]);

  const beatBar = useMemo(() => {
    const m = new Int32Array(sheet.beats.length).fill(-1);
    bars.forEach((b, k) => { for (let i = b.start; i < b.end; i++) m[i] = k; });
    return m;
  }, [bars, sheet.beats.length]);

  // Every bar is equally wide: measure one, so chord names can be fitted to their cells.
  const [barWidth, setBarWidth] = useState(0);
  const [maxSize, setMaxSize] = useState(18);
  useEffect(() => {
    const first = container.current?.querySelector<HTMLElement>("[data-cells]");
    if (!first) return;
    const measure = () => {
      setBarWidth(first.clientWidth);
      setMaxSize(window.matchMedia("(min-width: 640px)").matches ? 20 : 18);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(first);
    return () => ro.disconnect();
  }, [bars.length]);

  const activeBeat = useClock(clock, (c) => lastAtOrBefore(sheet.beats, c.time + 0.02));
  const activeBar = activeBeat >= 0 ? beatBar[activeBeat] : -1;

  // Keep the current bar in view while following.
  useEffect(() => {
    if (!following || activeBar < 0) return;
    const el = container.current?.querySelector<HTMLElement>(`[data-bar="${activeBar}"]`);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const topLimit = (stickyRef.current?.getBoundingClientRect().bottom ?? 0) + 8;
    if (r.top < topLimit || r.bottom > window.innerHeight - 96) {
      window.scrollBy({ top: r.top - topLimit - 8, behavior: "smooth" });
    }
  }, [activeBar, following, stickyRef]);

  const edgeBefore = sheet.beats.length
    ? sheet.chords.filter((c) => c.end <= sheet.beats[0] + 1e-3 && c.label !== "N") : [];

  return (
    <div ref={container}>
      {!metered && (
        <p className="mb-2 text-sm text-stone-500">
          The beat was found, but not where bars start, so beats are shown in groups of four.
        </p>
      )}
      {edgeBefore.length > 0 && (
        <p className="mb-2 text-sm text-stone-500">
          Before the first beat: <span className="chord-font font-semibold">{edgeBefore.map((c) => namer(c.label, c.start)).join(" ")}</span>
        </p>
      )}
      <div className="grid grid-cols-2 gap-x-1.5 gap-y-3 sm:grid-cols-4" data-testid="bar-grid">
        {bars.map((b, k) => (
          <BarView key={k} index={k} bar={b} cells={cells[k]} metered={metered} width={barWidth} maxSize={maxSize}
            keys={barKeys.get(k)} selectedKey={selectedKey} onPickKey={onPickKey}
            activeBeat={k === activeBar ? activeBeat : -1} selection={selection} onPick={onPick} beats={sheet.beats} />
        ))}
      </div>
    </div>
  );
}

// Space a chord name leaves free in its cells: its left offset, the cell border and a little room
// on the right.
const NAME_INSET = 12;
const MIN_SIZE = 10;

const BarView = memo(function BarView({
  index, bar, cells, metered, width, maxSize, keys, selectedKey, onPickKey, activeBeat, selection, onPick, beats,
}: {
  index: number; bar: Bar; cells: Cell[]; metered: boolean; width: number; maxSize: number;
  keys?: KeyMark[]; selectedKey: number | null; onPickKey: ((index: number) => void) | null; activeBeat: number;
  selection: Selection | null; onPick: (t: number) => void; beats: number[];
}) {
  const active = activeBeat >= 0;
  const cellWidth = width / Math.max(1, cells.length);
  return (
    <div data-bar={index} className="scroll-target print-avoid-break min-w-0">
      <div className="flex h-5 items-center gap-1.5 whitespace-nowrap pl-1 text-[10px] leading-4 text-stone-400 tabular-nums">
        {metered ? (bar.number === 0 ? "pickup" : bar.number) : ""}
        {keys?.map((m) => <KeyButton key={m.index} mark={m} selected={m.index === selectedKey} onPick={onPickKey} />)}
      </div>
      <div data-cells className={`print-plain grid overflow-hidden rounded-lg border ${active
        ? "border-lark-400 bg-lark-50/70 dark:border-lark-700 dark:bg-lark-950/40"
        : "border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900"}`}
        style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}>
        {cells.map((c, i) => {
          const isNow = c.beat === activeBeat;
          // The chosen beat, and the rest of its chord that an edit changes.
          const inSel = selection !== null && c.chord === selection.chord;
          const isPicked = inSel && Math.abs(beats[c.beat] - selection.t) <= TIME_TOLERANCE;
          const changes = inSel && beats[c.beat] >= selection.t - TIME_TOLERANCE;
          return (
            <button key={c.beat} data-space-plays data-beat={c.beat} data-now={isNow || undefined}
              data-selected={isPicked || undefined} onClick={() => onPick(beats[c.beat])}
              aria-label={`${metered ? `Bar ${bar.number || "pickup"}, beat ${i + 1}` : `Beat ${c.beat + 1}`}${c.name ? `: ${c.name}` : ""}`}
              className={`relative h-14 min-w-0 text-left transition-colors ${i > 0 ? "border-l border-stone-100 dark:border-stone-800/70" : ""} ${isPicked
                ? "ring-2 ring-inset ring-glow-500" : ""} ${changes
                ? "bg-glow-200/50 dark:bg-amber-900/40"
                : inSel ? "bg-glow-100/40 dark:bg-amber-950/30"
                  : isNow ? "bg-lark-100 dark:bg-lark-900/60" : "hover:bg-stone-100 dark:hover:bg-stone-800"}`}>
              {c.name !== null && <CellName name={c.name} span={c.span} unsure={c.unsure}
                room={cellWidth ? c.span * cellWidth - NAME_INSET : 0} maxSize={maxSize} />}
              <span className={`absolute bottom-1.5 left-1/2 h-1.5 w-1.5 -translate-x-1/2 rounded-full ${isNow
                ? "bg-glow-500" : "bg-stone-300 dark:bg-stone-700"}`} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
});

/** A key above the grid or the timeline: shows where the key starts, and opens the key editor
 * (in Edit mode; otherwise it is only a label). */
export function KeyButton({ mark, selected, onPick, className = "" }: {
  mark: KeyMark; selected: boolean; onPick: ((index: number) => void) | null; className?: string;
}) {
  if (!onPick)
    return (
      <span data-testid="key-mark"
        className={`key-mark h-5 rounded bg-glow-200/70 px-1.5 text-[11px] font-semibold leading-5 text-stone-700 dark:bg-amber-900/50 dark:text-amber-100 ${className}`}>
        Key {mark.name}
      </span>
    );
  return (
    <button type="button" data-testid="key-mark" aria-pressed={selected} title="Change the key"
      onClick={() => onPick(mark.index)}
      className={`key-mark h-5 rounded px-1.5 text-[11px] font-semibold leading-5 text-stone-700 transition-colors dark:text-amber-100 ${selected
        ? "bg-glow-400 ring-1 ring-glow-500 dark:bg-amber-700"
        : "bg-glow-200/70 hover:bg-glow-300 dark:bg-amber-900/50 dark:hover:bg-amber-800/70"} ${className}`}>
      Key {mark.name}
    </button>
  );
}

/** A chord name over the cells it lasts for (to the next change in the bar), fitted to them. */
function CellName({ name, span, unsure, room, maxSize }: {
  name: string; span: number; unsure: boolean; room: number; maxSize: number;
}) {
  const style = { width: `calc(${span * 100}% - 0.375rem)` };
  const cls = `chord-font pointer-events-none absolute left-1.5 top-1.5 z-10 pr-1 font-semibold ${unsure ? "unsure" : ""}`;
  if (!room) {
    // Not measured yet (first paint): the plain look, cut short if needed.
    return <span className={`${cls} truncate text-lg leading-6 sm:text-xl`} style={style}>{name}</span>;
  }
  const fit = fitChord(name, room, maxSize, MIN_SIZE, measureChord);
  const n = fit.lines.length;
  return (
    <span className={cls} data-lines={n > 1 ? n : undefined}
      style={{ ...style, fontSize: fit.size, lineHeight: n === 3 ? 1.05 : n === 2 ? 1.1 : "1.5rem" }}>
      {fit.lines.map((line, i) => <span key={i} className="block truncate">{line}</span>)}
    </span>
  );
}
