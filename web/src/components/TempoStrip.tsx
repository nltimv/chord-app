// Beat mode's tempo line: the tempo from beat to beat across the whole song. A stretch found at
// half or twice the speed shows as a step down or up, uneven beats as a ragged line. The
// selection, the bars on screen and the playhead are drawn on it; clicking it jumps there.
import { useEffect, useMemo, useRef, useState } from "react";
import { estimateTempo, type Span } from "../lib/beats";
import type { Clock } from "../lib/clock";
import type { ChordSheet } from "../lib/types";

const H = 56;
const RANGE = 1.25; // octaves of tempo shown above and below the song's (so 2× and ½ fit)

export default function TempoStrip({ sheet, span, clock, onJump }: {
  sheet: ChordSheet; span: Span | null; clock: Clock; onJump: (t: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState<[number, number] | null>(null);
  const beats = sheet.beats;
  const duration = Math.max(sheet.duration_s, 0.1);
  const song = useMemo(() => estimateTempo(beats), [beats]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // The playhead moves without re-rendering.
  useEffect(() => {
    const update = () => {
      if (head.current) head.current.style.left = `${(Math.min(clock.time, duration) / duration) * 100}%`;
    };
    update();
    return clock.subscribe(update);
  }, [clock, duration]);

  // The part of the song whose bars are on screen.
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const bars = document.querySelectorAll<HTMLElement>("[data-testid=bar-grid] [data-bar]");
      let first: number | null = null;
      let last: number | null = null;
      for (const el of bars) {
        const r = el.getBoundingClientRect();
        if (r.bottom < 0 || r.top > window.innerHeight) {
          if (first !== null) break;
          continue;
        }
        const t = Number(el.dataset.start);
        if (first === null) first = t;
        last = t;
      }
      if (first === null || last === null) {
        setView(null);
        return;
      }
      // To the start of the bar after the last one on screen.
      const after = [...bars].find((el) => Number(el.dataset.start) > last! + 1e-3);
      const a = first;
      const b = after ? Number(after.dataset.start) : duration;
      setView((v) => (v && v[0] === a && v[1] === b ? v : [a, b]));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [beats, duration]);

  if (!song || beats.length < 3) return null;
  const x = (t: number) => (t / duration) * width;
  const y = (bpm: number) => {
    const v = Math.max(-RANGE, Math.min(RANGE, Math.log2(bpm / song)));
    return H / 2 - (v / RANGE) * (H / 2 - 5);
  };
  const points: string[] = [];
  for (let i = 0; i + 1 < beats.length; i++) {
    const iv = beats[i + 1] - beats[i];
    if (iv > 0) points.push(`${x(beats[i]).toFixed(1)},${y(60 / iv).toFixed(1)}`);
  }
  const selFrom = span ? beats[span.from] : 0;
  const selTo = span ? (span.to + 1 < beats.length ? beats[span.to + 1] : duration) : 0;

  const jump = (clientX: number) => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    onJump(Math.max(0, Math.min(duration, ((clientX - r.left) / r.width) * duration)));
  };

  return (
    <div className="mb-3" data-testid="tempo-strip">
      <div className="mb-1 flex items-baseline justify-between text-xs text-stone-500">
        <span>Tempo across the song</span>
        <span className="tabular-nums">{Math.round(song)} BPM</span>
      </div>
      <div ref={box} className="relative h-14 cursor-pointer overflow-hidden rounded-lg border border-stone-200 bg-white text-stone-400 dark:border-stone-800 dark:bg-stone-900"
        onClick={(e) => jump(e.clientX)} role="presentation" title="Click to go there">
        {width > 0 && (
          <svg width={width} height={H} className="absolute inset-0" aria-hidden="true">
            {view && <rect x={x(view[0])} y={0} width={Math.max(2, x(view[1]) - x(view[0]))} height={H} fill="currentColor" opacity={0.12} />}
            {span && <rect x={x(selFrom)} y={0} width={Math.max(2, x(selTo) - x(selFrom))} height={H} className="fill-glow-400" opacity={0.35} />}
            {[0.5, 2].map((r) => (
              <line key={r} x1={0} x2={width} y1={y(song * r)} y2={y(song * r)} stroke="currentColor" strokeDasharray="1 4" opacity={0.6} />
            ))}
            <line x1={0} x2={width} y1={y(song)} y2={y(song)} stroke="currentColor" strokeDasharray="3 4" opacity={0.8} />
            <polyline fill="none" className="stroke-lark-600 dark:stroke-lark-400" strokeWidth={1.5} strokeLinejoin="round" points={points.join(" ")} />
            <text x={4} y={y(song * 2) + 10} fontSize={9} fill="currentColor">×2</text>
            <text x={4} y={y(song / 2) - 3} fontSize={9} fill="currentColor">½</text>
          </svg>
        )}
        <div ref={head} className="pointer-events-none absolute top-0 h-full w-0.5 bg-glow-500" aria-hidden="true" />
      </div>
    </div>
  );
}
