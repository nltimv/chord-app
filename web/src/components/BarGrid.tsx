// The bar grid: one cell per beat, bars numbered, the current beat lit. It follows playback and
// stops following when the person scrolls; "Back to now" turns following on again.
import { memo, useEffect, useMemo, useRef, type RefObject } from "react";
import { useClock, type Clock } from "../lib/clock";
import type { Namer } from "../lib/display";
import { chordIndexAt, gridBars, lastAtOrBefore, type Bar } from "../lib/sheet";
import type { ChordSheet } from "../lib/types";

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
  clock: Clock;
  lowConfidence: number;
  selected: number | null;
  onPick: (t: number) => void;
  following: boolean;
  stickyRef: RefObject<HTMLElement | null>;
}

export default function BarGrid({ sheet, namer, clock, lowConfidence, selected, onPick, following, stickyRef }: Props) {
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
          beat: i, chord: ci, name: show ? namer(label) : null, span: 1,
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

  const beatBar = useMemo(() => {
    const m = new Int32Array(sheet.beats.length).fill(-1);
    bars.forEach((b, k) => { for (let i = b.start; i < b.end; i++) m[i] = k; });
    return m;
  }, [bars, sheet.beats.length]);

  const activeBeat = useClock(clock, (c) => lastAtOrBefore(sheet.beats, c.time + 0.02));
  const activeBar = activeBeat >= 0 ? beatBar[activeBeat] : -1;
  const container = useRef<HTMLDivElement>(null);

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
          Before the first beat: <span className="chord-font font-semibold">{edgeBefore.map((c) => namer(c.label)).join(" ")}</span>
        </p>
      )}
      <div className="grid grid-cols-2 gap-x-1.5 gap-y-3 sm:grid-cols-4" data-testid="bar-grid">
        {bars.map((b, k) => (
          <BarView key={k} index={k} bar={b} cells={cells[k]} metered={metered}
            activeBeat={k === activeBar ? activeBeat : -1} selected={selected} onPick={onPick} beats={sheet.beats} />
        ))}
      </div>
    </div>
  );
}

const BarView = memo(function BarView({ index, bar, cells, metered, activeBeat, selected, onPick, beats }: {
  index: number; bar: Bar; cells: Cell[]; metered: boolean; activeBeat: number; selected: number | null;
  onPick: (t: number) => void; beats: number[];
}) {
  const active = activeBeat >= 0;
  return (
    <div data-bar={index} className="scroll-target print-avoid-break min-w-0">
      <div className="h-4 pl-1 text-[10px] leading-4 text-stone-400 tabular-nums">
        {metered ? (bar.number === 0 ? "pickup" : bar.number) : ""}
      </div>
      <div className={`print-plain grid overflow-hidden rounded-lg border ${active
        ? "border-lark-400 bg-lark-50/70 dark:border-lark-700 dark:bg-lark-950/40"
        : "border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900"}`}
        style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}>
        {cells.map((c, i) => {
          const isNow = c.beat === activeBeat;
          const isSel = selected !== null && c.chord === selected;
          return (
            <button key={c.beat} data-space-plays data-beat={c.beat} data-now={isNow || undefined} onClick={() => onPick(beats[c.beat])}
              aria-label={`${metered ? `Bar ${bar.number || "pickup"}, beat ${i + 1}` : `Beat ${c.beat + 1}`}${c.name ? `: ${c.name}` : ""}`}
              className={`relative h-14 min-w-0 text-left transition-colors ${i > 0 ? "border-l border-stone-100 dark:border-stone-800/70" : ""} ${isSel
                ? "bg-glow-200/50 dark:bg-amber-900/40"
                : isNow ? "bg-lark-100 dark:bg-lark-900/60" : "hover:bg-stone-100 dark:hover:bg-stone-800"}`}>
              {c.name !== null && (
                <span className={`chord-font pointer-events-none absolute left-1.5 top-1.5 z-10 truncate pr-1 text-lg font-semibold leading-6 sm:text-xl ${c.unsure ? "unsure" : ""}`}
                  style={{ width: `calc(${c.span * 100}% - 0.375rem)` }}>
                  {c.name}
                </span>
              )}
              <span className={`absolute bottom-1.5 left-1/2 h-1.5 w-1.5 -translate-x-1/2 rounded-full ${isNow
                ? "bg-glow-500" : "bg-stone-300 dark:bg-stone-700"}`} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
});
