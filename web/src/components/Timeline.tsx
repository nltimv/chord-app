// The timeline: chord blocks sized by time, scrolling sideways with playback.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Clock } from "../lib/clock";
import type { KeyMark, Namer } from "../lib/display";
import { fitChord, measureChord } from "../lib/fit";
import { lastAtOrBefore, sheetBars } from "../lib/sheet";
import type { ChordSheet } from "../lib/types";
import { KeyButton } from "./BarGrid";
import type { Selection } from "./ChordEditor";

const ZOOMS = [24, 48, 96];

export default function Timeline({
  sheet, namer, keys, selectedKey, onPickKey, clock, lowConfidence, selection, range, onPick, following, onUserScroll,
}: {
  sheet: ChordSheet; namer: Namer; keys: KeyMark[]; selectedKey: number | null;
  onPickKey: ((index: number) => void) | null; clock: Clock; lowConfidence: number;
  selection: Selection | null; // one beat chosen in Chords mode
  range: { start: number; end: number } | null; // a stretch chosen in Chords mode
  onPick: (t: number, extend: boolean) => void; following: boolean; onUserScroll: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const pps = ZOOMS[zoom];
  const width = Math.max(1, sheet.duration_s * pps);
  const scroller = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const followRef = useRef(following);
  followRef.current = following;

  const barLines = useMemo(() => {
    const bars = sheetBars(sheet);
    return bars.map((b) => ({ t: sheet.beats[b.start], n: b.number }));
  }, [sheet]);

  // Move the playhead and the view on every frame, without re-rendering. Browsers round the
  // scroll position to whole (device) pixels, which makes slow scrolling judder; the part the
  // rounding leaves out is made up with a transform on the track, so it moves by exact amounts.
  useEffect(() => {
    const update = () => {
      const x = clock.time * pps;
      if (head.current) head.current.style.transform = `translateX(${x}px)`;
      const s = scroller.current;
      const t = track.current;
      if (!s || !t) return;
      if (followRef.current) {
        const max = s.scrollWidth - s.clientWidth;
        const want = Math.max(0, Math.min(max, x - s.clientWidth * 0.3));
        if (s.scrollLeft !== want) s.scrollLeft = want;
        const rest = s.scrollLeft - want;
        t.style.transform = Math.abs(rest) > 0.01 ? `translateX(${rest}px)` : "";
      } else if (t.style.transform) {
        t.style.transform = "";
      }
    };
    update();
    return clock.subscribe(update);
  }, [clock, pps]);

  const pick = (clientX: number, extend: boolean) => {
    const s = scroller.current;
    if (!s) return;
    const r = s.getBoundingClientRect();
    const t = (clientX - r.left + s.scrollLeft) / pps;
    // Snap to the beat at or before the click, so edits start on a beat.
    const i = lastAtOrBefore(sheet.beats, t + 0.05);
    onPick(i >= 0 && t - sheet.beats[i] < 2 ? sheet.beats[i] : Math.max(0, t), extend);
  };

  return (
    <div>
      <div className="mb-2 flex items-center justify-end gap-1 text-xs text-stone-500">
        <span className="mr-1">Zoom</span>
        <button className="btn-outline h-7 w-7 p-0" onClick={() => setZoom((z) => Math.max(0, z - 1))} disabled={zoom === 0} aria-label="Zoom out">−</button>
        <button className="btn-outline h-7 w-7 p-0" onClick={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))} disabled={zoom === ZOOMS.length - 1} aria-label="Zoom in">+</button>
      </div>
      <div ref={scroller} className="relative overflow-x-auto rounded-xl border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900"
        onWheel={onUserScroll} onTouchStart={onUserScroll} data-testid="timeline">
        <div ref={track} className="relative h-28 will-change-transform" style={{ width }}>
          {barLines.map((b) => (
            <div key={b.t} className="absolute top-0 h-full border-l border-stone-200 dark:border-stone-800" style={{ left: b.t * pps }}>
              <span className="absolute left-1 top-0.5 text-[10px] text-stone-400">{b.n || ""}</span>
            </div>
          ))}
          {keys.map((m) => (
            <div key={`key-${m.index}`} className="absolute bottom-0 h-7 border-l-2 border-glow-500" style={{ left: m.t * pps }}>
              <KeyButton mark={m} selected={m.index === selectedKey} onPick={onPickKey}
                className="absolute bottom-1 left-1 whitespace-nowrap" />
            </div>
          ))}
          {sheet.chords.map((c, i) => {
            const isN = c.label === "N";
            const blockWidth = Math.max(2, (c.end - c.start) * pps - 2);
            const name = namer(c.label, c.start);
            // The block's padding and borders take 14 px; very short blocks just show what fits.
            const fit = fitChord(name, blockWidth - 14, 18, 10, measureChord);
            return (
              <button key={i} onClick={(e) => pick(e.clientX, e.shiftKey)}
                className={`absolute top-5 h-16 overflow-hidden rounded-md border px-1.5 text-left transition-colors ${selection?.chord === i
                  ? "border-glow-400 bg-glow-200/60 dark:bg-amber-900/50"
                  : isN ? "border-transparent bg-stone-100/60 text-stone-400 dark:bg-stone-800/40"
                    : "border-lark-200 bg-lark-50 hover:bg-lark-100 dark:border-lark-900 dark:bg-lark-950/50 dark:hover:bg-lark-900/60"}`}
                style={{ left: c.start * pps + 1, width: blockWidth }}
                aria-label={`${name} at ${Math.floor(c.start / 60)}:${String(Math.floor(c.start % 60)).padStart(2, "0")}`}>
                <span className={`chord-font block font-semibold ${c.confidence < lowConfidence ? "unsure" : ""}`}
                  style={{ fontSize: fit.size, lineHeight: fit.lines.length === 3 ? 1.05 : fit.lines.length === 2 ? 1.1 : 1.5 }}>
                  {fit.lines.map((line, k) => <span key={k} className="block overflow-hidden whitespace-nowrap">{line}</span>)}
                </span>
              </button>
            );
          })}
          {range && (
            <div className="pointer-events-none absolute top-4 h-[4.5rem] rounded bg-glow-400/35 ring-1 ring-glow-500" data-testid="timeline-range"
              style={{ left: range.start * pps, width: Math.max(2, (range.end - range.start) * pps) }} aria-hidden="true" />
          )}
          {selection && !range && (
            // The chosen point: an edit changes the chord from here on.
            <div className="pointer-events-none absolute top-4 h-[4.5rem] w-0.5 bg-stone-800 dark:bg-stone-100" data-testid="timeline-selection"
              style={{ left: selection.t * pps }} aria-hidden="true" />
          )}
          <div ref={head} className="pointer-events-none absolute left-0 top-0 h-full w-0.5 bg-glow-500" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
