// The bar grid: one cell per beat, bars numbered, the current beat lit. It follows playback and
// stops following when the person scrolls; "Back to now" turns following on again.
//
// In the edit modes a beat or a stretch of beats can be selected: click a beat, Shift-click or
// drag for a stretch, click a bar number for the bar. Beat mode also draws each beat as wide as
// it lasts, the tempo of each bar, and the beats that are uneven, with the chords faded.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { barTempo, beatLengths, estimateTempo, unevenBeats, type Span } from "../lib/beats";
import { useClock, type Clock } from "../lib/clock";
import type { KeyMark, Namer } from "../lib/display";
import { fitChord, measureChord } from "../lib/fit";
import { chordIndexAt, gridBars, lastAtOrBefore, TIME_TOLERANCE, type Bar } from "../lib/sheet";
import type { ChordSheet } from "../lib/types";
import type { Selection } from "./ChordEditor";

export type GridMode = "play" | "chords" | "beat";

interface Cell {
  beat: number;
  chord: number; // index into sheet.chords, -1 for none
  name: string | null; // shown where the chord changes and at the start of each bar
  span: number; // beats the name may use (to the next change in this bar)
  unsure: boolean;
}

/** What Beat mode shows about a bar. */
interface BarInfo {
  cols: string; // grid columns: each beat as wide as it lasts
  tempo: number | null;
  off: boolean; // its tempo is more than 8% from the song's
  count: number | null; // its number of beats, where that differs from the song's
  uneven: boolean;
}

interface Props {
  sheet: ChordSheet;
  namer: Namer;
  keys: KeyMark[];
  selectedKey: number | null;
  onPickKey: ((index: number) => void) | null; // null: keys can't be changed (not in Chords mode)
  clock: Clock;
  lowConfidence: number;
  mode: GridMode;
  span: Span | null; // the selected beats
  chordSel: Selection | null; // Chords mode with one beat selected: the chord that changes from it
  onBeat: (index: number, extend: boolean) => void;
  onBar: ((bar: number, extend: boolean) => void) | null; // null: bar numbers are only labels
  onDrag: ((from: number, to: number) => void) | null; // selecting by dragging (with a mouse)
  following: boolean;
  stickyRef: RefObject<HTMLElement | null>;
  reveal?: { beat: number; n: number } | null; // scroll this beat into view (a new n each time)
  bottomInset?: number; // room taken at the bottom of the screen (such as a bar of buttons)
}

export default function BarGrid({
  sheet, namer, keys, selectedKey, onPickKey, clock, lowConfidence, mode, span, chordSel, onBeat, onBar, onDrag,
  following, stickyRef, reveal = null, bottomInset = 96,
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

  const beatMode = mode === "beat";
  const uneven = useMemo(() => (beatMode ? unevenBeats(sheet.beats) : null), [beatMode, sheet.beats]);
  const info = useMemo((): BarInfo[] | null => {
    if (!beatMode || !uneven) return null;
    const lengths = beatLengths(sheet.beats);
    const song = estimateTempo(sheet.beats);
    return bars.map((b, k) => {
      const n = b.end - b.start;
      const tempo = barTempo(sheet.beats, b);
      return {
        cols: lengths.slice(b.start, b.end).map((l) => `minmax(0, ${Math.max(0.05, l).toFixed(3)}fr)`).join(" "),
        tempo,
        off: !!tempo && !!song && Math.abs(tempo / song - 1) > 0.08,
        // The pickup and the last bar may be short; other bars of their own length say so.
        count: metered && b.number > 0 && k < bars.length - 1 && n !== sheet.beats_per_bar ? n : null,
        uneven: uneven.slice(b.start, b.end).some(Boolean),
      };
    });
  }, [beatMode, uneven, bars, sheet.beats, sheet.beats_per_bar, metered]);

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

  const scrollToBar = useCallback((k: number, smooth: boolean) => {
    const el = container.current?.querySelector<HTMLElement>(`[data-bar="${k}"]`);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const topLimit = (stickyRef.current?.getBoundingClientRect().bottom ?? 0) + 8;
    if (r.top < topLimit || r.bottom > window.innerHeight - bottomInset) {
      window.scrollBy({ top: r.top - topLimit - 8, behavior: smooth ? "smooth" : "auto" });
    }
  }, [stickyRef, bottomInset]);

  // Keep the current bar in view while following.
  useEffect(() => {
    if (following && activeBar >= 0) scrollToBar(activeBar, true);
  }, [activeBar, following, scrollToBar]);
  // And the end of the selection, when it moves from the keyboard.
  useEffect(() => {
    if (reveal && reveal.beat >= 0 && reveal.beat < beatBar.length) scrollToBar(beatBar[reveal.beat], false);
  }, [reveal, beatBar, scrollToBar]);

  // Dragging across beats with a mouse selects them. The click that ends a drag is not a click.
  const dragRef = useRef(onDrag);
  dragRef.current = onDrag;
  const clickedAway = useRef(0);
  const onDown = useCallback((e: ReactPointerEvent, i: number) => {
    if (!dragRef.current || e.pointerType !== "mouse" || e.button !== 0 || e.shiftKey) return;
    let last = i;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const el = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-beat]");
      if (!el || !container.current?.contains(el)) return;
      const j = Number(el.dataset.beat);
      if (j === last) return;
      last = j;
      moved = true;
      dragRef.current?.(i, j);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (moved) clickedAway.current = performance.now() + 100;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }, []);
  const beatRef = useRef(onBeat);
  beatRef.current = onBeat;
  const onCell = useCallback((i: number, extend: boolean) => {
    if (performance.now() < clickedAway.current) return;
    beatRef.current(i, extend);
  }, []);

  const edgeBefore = sheet.beats.length
    ? sheet.chords.filter((c) => c.end <= sheet.beats[0] + 1e-3 && c.label !== "N") : [];

  return (
    <div ref={container} className={mode === "play" ? "" : "select-none"}>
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
      <div className="grid grid-cols-2 gap-x-1.5 gap-y-3 sm:grid-cols-4" data-testid="bar-grid" data-mode={mode}>
        {bars.map((b, k) => {
          const inSpan = span && span.from < b.end && span.to >= b.start;
          return (
            <BarView key={k} index={k} bar={b} cells={cells[k]} metered={metered} width={barWidth} maxSize={maxSize}
              keys={barKeys.get(k)} selectedKey={selectedKey} onPickKey={onPickKey}
              activeBeat={k === activeBar ? activeBeat : -1}
              selFrom={inSpan ? span.from : -1} selTo={inSpan ? span.to : -1}
              chordSel={chordSel} beats={sheet.beats} info={info?.[k] ?? null} uneven={uneven}
              onCell={onCell} onDown={onDrag ? onDown : null} onBar={onBar} />
          );
        })}
      </div>
    </div>
  );
}

// Space a chord name leaves free in its cells: its left offset, the cell border and a little room
// on the right.
const NAME_INSET = 12;
const MIN_SIZE = 10;

const BarView = memo(function BarView({
  index, bar, cells, metered, width, maxSize, keys, selectedKey, onPickKey, activeBeat, selFrom, selTo, chordSel, beats,
  info, uneven, onCell, onDown, onBar,
}: {
  index: number; bar: Bar; cells: Cell[]; metered: boolean; width: number; maxSize: number;
  keys?: KeyMark[]; selectedKey: number | null; onPickKey: ((index: number) => void) | null; activeBeat: number;
  selFrom: number; selTo: number; chordSel: Selection | null; beats: number[];
  info: BarInfo | null; uneven: boolean[] | null;
  onCell: (i: number, extend: boolean) => void;
  onDown: ((e: ReactPointerEvent, i: number) => void) | null;
  onBar: ((bar: number, extend: boolean) => void) | null;
}) {
  const active = activeBeat >= 0;
  const cellWidth = width / Math.max(1, cells.length);
  const label = metered ? (bar.number === 0 ? "pickup" : String(bar.number)) : "";
  const single = selFrom >= 0 && selFrom === selTo;
  return (
    <div data-bar={index} data-start={beats[bar.start]} className="scroll-target print-avoid-break min-w-0">
      <div className="flex h-5 items-center gap-1.5 overflow-hidden whitespace-nowrap pl-1 text-[10px] leading-4 text-stone-400 tabular-nums">
        {onBar ? (
          <button type="button" className="-ml-1 rounded px-1 hover:bg-stone-200 hover:text-stone-700 dark:hover:bg-stone-800 dark:hover:text-stone-200"
            onClick={(e) => onBar(index, e.shiftKey)}
            aria-label={metered ? (bar.number === 0 ? "Select the pickup" : `Select bar ${bar.number}`) : `Select beats ${bar.start + 1}–${bar.end}`}>
            {label || "•"}
          </button>
        ) : label}
        {info?.tempo && (
          <span data-testid="bar-tempo" className={info.off ? "font-semibold text-amber-700 dark:text-amber-400" : ""}>{Math.round(info.tempo)} BPM</span>
        )}
        {info?.count && <span className="font-medium text-amber-700 dark:text-amber-400">{info.count} beats</span>}
        {info?.uneven && <span className="rounded bg-amber-100 px-1 font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">uneven</span>}
        {keys?.map((m) => <KeyButton key={m.index} mark={m} selected={m.index === selectedKey} onPick={onPickKey} />)}
      </div>
      <div data-cells className={`print-plain grid overflow-hidden rounded-lg border ${active
        ? "border-lark-400 bg-lark-50/70 dark:border-lark-700 dark:bg-lark-950/40"
        : "border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900"}`}
        style={{ gridTemplateColumns: info?.cols ?? `repeat(${cells.length}, minmax(0, 1fr))` }}>
        {cells.map((c, i) => {
          const isNow = c.beat === activeBeat;
          const selected = c.beat >= selFrom && c.beat <= selTo && selFrom >= 0;
          // Chords mode, one beat: the chosen beat, and the rest of its chord that an edit changes.
          const inChord = chordSel !== null && single && c.chord === chordSel.chord;
          const changes = inChord && beats[c.beat] >= chordSel.t - TIME_TOLERANCE;
          const odd = !!uneven?.[c.beat];
          const tint = selected && !chordSel
            ? "bg-glow-200/60 dark:bg-amber-900/50"
            : changes ? "bg-glow-200/50 dark:bg-amber-900/40"
              : inChord ? "bg-glow-100/40 dark:bg-amber-950/30"
                : isNow ? "bg-lark-100 dark:bg-lark-900/60" : "hover:bg-stone-100 dark:hover:bg-stone-800";
          return (
            <button key={c.beat} data-space-plays data-beat={c.beat} data-now={isNow || undefined}
              data-selected={selected || undefined} data-uneven={odd || undefined}
              onClick={(e) => onCell(c.beat, e.shiftKey)}
              onPointerDown={onDown ? (e) => onDown(e, c.beat) : undefined}
              aria-label={`${metered ? `Bar ${bar.number || "pickup"}, beat ${i + 1}` : `Beat ${c.beat + 1}`}${c.name ? `: ${c.name}` : ""}${odd ? " (uneven)" : ""}`}
              className={`relative h-14 min-w-0 text-left transition-colors ${i > 0 ? "border-l border-stone-100 dark:border-stone-800/70" : ""} ${(selected && single) || (selected && chordSel)
                ? "ring-2 ring-inset ring-glow-500" : ""} ${tint} ${odd ? "hatch" : ""}`}>
              {c.name !== null && <CellName name={c.name} span={c.span} unsure={c.unsure} faded={!!info}
                room={cellWidth ? c.span * cellWidth - NAME_INSET : 0} maxSize={maxSize} />}
              <span className={`absolute bottom-1.5 left-1/2 h-1.5 w-1.5 -translate-x-1/2 rounded-full ${isNow
                ? "bg-glow-500" : info && i === 0 && metered ? "bg-stone-500 dark:bg-stone-400" : "bg-stone-300 dark:bg-stone-700"}`} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
});

/** A key above the grid or the timeline: shows where the key starts, and opens the key editor
 * (in Chords mode; otherwise it is only a label). */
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
function CellName({ name, span, unsure, faded, room, maxSize }: {
  name: string; span: number; unsure: boolean; faded: boolean; room: number; maxSize: number;
}) {
  const style = { width: `calc(${span * 100}% - 0.375rem)` };
  const cls = `chord-font pointer-events-none absolute left-1.5 top-1.5 z-10 pr-1 font-semibold ${unsure ? "unsure" : ""} ${faded ? "opacity-35" : ""}`;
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
