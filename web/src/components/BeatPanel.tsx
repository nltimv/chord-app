// Beat mode's tools for the selected beats: twice or half as many, even them out, move them,
// change the bars, and fixes for one beat. On a wide screen they sit beside the grid; on a phone,
// the most used ones sit in a bar at the bottom (the grid stays in view) and More opens the rest.
import { useMemo, useState, type ReactNode } from "react";
import {
  addBeatAfter, addBeatBefore, barLength, beatLengths, doubleBeats, estimateTempo, evenOut, evenOutAtTempo, halfBeatLater,
  halveBeats, MAX_BEATS_PER_BAR, MAX_BPM, maxEvenCount, MIN_BEATS_PER_BAR, MIN_BPM, moveBarLines, nudgeBeats, nudgeStep,
  removeBeats, setBarLength, spanTempo, startBarAt, tempoHint, type Fix, type Span,
} from "../lib/beats";
import { describeSpan, type Quick } from "../lib/selection";
import type { ChordSheet } from "../lib/types";
import Shortcuts from "./Shortcuts";
import { Segmented } from "./ui";

/** Even out to a number of beats, or to a tempo. */
type EvenBy = "count" | "tempo";
let lastEvenBy: EvenBy = "count"; // kept while the page is open, from one selection to the next

/** Every fix for a selection, worked out once (null: it would change nothing, so its button is
 * off). */
function useFixes(sheet: ChordSheet, span: Span, count: number, by: EvenBy, bpm: number) {
  return useMemo(() => {
    const one = span.from === span.to;
    const per = barLength(sheet, span);
    return {
      one,
      per,
      double: one ? null : doubleBeats(sheet, span),
      halve: halveBeats(sheet, span),
      even: one ? null : by === "tempo" ? evenOutAtTempo(sheet, span, bpm) : evenOut(sheet, span, count),
      earlier: nudgeBeats(sheet, span, -1),
      later: nudgeBeats(sheet, span, 1),
      half: halfBeatLater(sheet, span),
      fewerPerBar: per && !one ? setBarLength(sheet, span, per - 1) : null,
      morePerBar: per && !one ? setBarLength(sheet, span, per + 1) : null,
      linesEarlier: moveBarLines(sheet, span, -1),
      linesLater: moveBarLines(sheet, span, 1),
      barHere: startBarAt(sheet, span.from),
      remove: removeBeats(sheet, span),
      addAfter: one ? addBeatAfter(sheet, span.from) : null,
      addBefore: one && span.from === 0 ? addBeatBefore(sheet) : null,
    };
  }, [sheet, span, count, by, bpm]);
}

type Fixes = ReturnType<typeof useFixes>;

const btn = "btn-outline h-8 px-2.5 py-0 text-sm";
const plural = (n: number) => `${n} beat${n === 1 ? "" : "s"}`;

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title}>
      <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">{title}</h3>
      <div className="flex flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

function FixButton({ fix, onFix, children, label, title }: {
  fix: Fix | null; onFix: (f: Fix | null) => void; children: ReactNode; label?: string; title?: string;
}) {
  return (
    <button className={btn} disabled={!fix} onClick={() => onFix(fix)} aria-label={label} title={title}>
      {children}
    </button>
  );
}

/** − n beats + */
function Count({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <span className="inline-flex items-center gap-1" role="group" aria-label="Number of beats">
      <button className="btn-outline h-8 w-8 p-0" disabled={value <= min} onClick={() => onChange(value - 1)} aria-label="One beat fewer">−</button>
      <output className="min-w-16 text-center text-sm tabular-nums" aria-live="polite">{value} beat{value === 1 ? "" : "s"}</output>
      <button className="btn-outline h-8 w-8 p-0" disabled={value >= max} onClick={() => onChange(value + 1)} aria-label="One beat more">+</button>
    </span>
  );
}

/** − 120 BPM + (typed, or a BPM at a time). */
function Tempo({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  const set = (v: number) => {
    const c = Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(v * 10) / 10));
    setText(String(c));
    onChange(c);
  };
  return (
    <span className="inline-flex items-center gap-1" role="group" aria-label="Tempo">
      <button className="btn-outline h-8 w-8 p-0" disabled={value <= MIN_BPM} onClick={() => set(Math.ceil(value) - 1)} aria-label="One BPM slower">−</button>
      <input className="input h-8 w-16 px-1.5 py-0 text-center tabular-nums" inputMode="decimal" value={text}
        aria-label="Tempo to even out at, in BPM" data-testid="even-bpm"
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value.replace(",", "."));
          if (v >= MIN_BPM && v <= MAX_BPM) onChange(v);
        }}
        onBlur={() => set(value)} onKeyDown={(e) => e.key === "Enter" && set(value)} />
      <span className="mx-0.5 text-sm text-stone-600 dark:text-stone-300">BPM</span>
      <button className="btn-outline h-8 w-8 p-0" disabled={value >= MAX_BPM} onClick={() => set(Math.floor(value) + 1)} aria-label="One BPM faster">+</button>
    </span>
  );
}

/** What the selection's tempo is, and a hint when it looks like a known mistake. */
function about(sheet: ChordSheet, span: Span, uneven: boolean[]): { tempo: string | null; hint: string | null } {
  const song = estimateTempo(sheet.beats);
  if (span.from === span.to) {
    const lengths = beatLengths(sheet.beats);
    const here = span.from + 1 < sheet.beats.length ? 60 / lengths[span.from] : null;
    let hint: string | null = null;
    if (uneven[span.from]) {
      const around: number[] = [];
      for (let j = Math.max(0, span.from - 4); j <= Math.min(lengths.length - 2, span.from + 4); j++) if (j !== span.from) around.push(lengths[j]);
      const longer = lengths[span.from] > around.reduce((a, b) => a + b, 0) / Math.max(1, around.length);
      hint = `This beat is ${longer ? "longer" : "shorter"} than the beats around it. If one was missed or found where there is none, add or remove one; if they wobble, select them and even them out.`;
    }
    return { tempo: here ? `This beat: ${Math.round(here)} BPM` : null, hint };
  }
  const here = spanTempo(sheet.beats, span);
  const whole = span.from === 0 && span.to === sheet.beats.length - 1;
  const tempo = here ? `About ${Math.round(here)} BPM${song && !whole ? `: the song is at ${Math.round(song)}` : ""}` : null;
  const t = tempoHint(sheet, span);
  if (t === "half") return { tempo, hint: "This stretch is at half the song's tempo. Twice as many beats may be the fix." };
  if (t === "double") return { tempo, hint: "This stretch is at twice the song's tempo. Half as many beats may be the fix." };
  const odd = uneven.slice(span.from, span.to + 1).filter(Boolean).length;
  if (odd && !whole) return { tempo, hint: `${odd === 1 ? "One beat here is" : `${odd} beats here are`} uneven. If the music is steady here, Even out may be the fix.` };
  return { tempo, hint: null };
}

function Tools({ sheet, span, f, count, setCount, by, setBy, bpm, setBpm, onFix, part }: {
  sheet: ChordSheet; span: Span; f: Fixes; count: number; setCount: (n: number) => void;
  by: EvenBy; setBy: (b: EvenBy) => void; bpm: number; setBpm: (v: number) => void;
  onFix: (r: Fix | null) => void; part: "panel" | "more";
}) {
  const ms = Math.round(nudgeStep(sheet, span) * 1000);
  const metered = !!sheet.beats_per_bar && f.per !== null;
  const n = span.to - span.from + 1;
  return (
    <>
      {!f.one && part === "panel" && (
        <Group title="Speed">
          <FixButton fix={f.double} onFix={onFix} title="When the beat was found at half the speed: a beat is added between each two">Twice as many beats</FixButton>
          <FixButton fix={f.halve} onFix={onFix} title="When the beat was found at twice the speed: every other beat is removed">Half as many beats</FixButton>
        </Group>
      )}
      {!f.one && (
        <Group title="Spacing">
          <FixButton fix={f.even} onFix={onFix} title={by === "tempo"
            ? "Space the beats at this tempo from the first one; the beat after the selection stays"
            : "Space the beats evenly; the first beat and the one after the selection stay"}>Even out</FixButton>
          <Segmented<EvenBy> label="Even out to" value={by} onChange={setBy}
            options={[{ value: "count", label: "Beats" }, { value: "tempo", label: "Tempo" }]} />
          {by === "count"
            ? <Count value={count} min={1} max={maxEvenCount(sheet, span)} onChange={setCount} />
            : <Tempo value={bpm} onChange={setBpm} />}
          {by === "tempo" && f.even && (
            <p className="w-full text-xs text-stone-500" data-testid="even-result">
              {plural(f.even.span.to - f.even.span.from + 1)} at {bpm} BPM, from the first selected beat
            </p>
          )}
        </Group>
      )}
      <Group title="Move">
        <FixButton fix={f.earlier} onFix={onFix} label={`Move ${f.one ? "this beat" : "these beats"} a little earlier`} title={`${ms} ms earlier`}>← A little</FixButton>
        <FixButton fix={f.later} onFix={onFix} label={`Move ${f.one ? "this beat" : "these beats"} a little later`} title={`${ms} ms later`}>A little →</FixButton>
        <FixButton fix={f.half} onFix={onFix} label={`Move ${f.one ? "this beat" : "these beats"} half a beat later`}
          title="When the beats fall between the real ones">Half a beat →</FixButton>
      </Group>
      {(!metered || !f.one || f.linesEarlier || f.linesLater) && <Group title="Bars">
        {!metered ? (
          <>
            <span className="text-sm text-stone-600 dark:text-stone-300">No bar lines were found.</span>
            <FixButton fix={f.barHere} onFix={onFix}>Bars of 4 from here</FixButton>
          </>
        ) : (
          <>
            {!f.one && (
              <span className="mr-2 inline-flex items-center gap-1" role="group" aria-label="Beats per bar">
                <span className="mr-1 text-sm text-stone-600 dark:text-stone-300">Beats per bar</span>
                <button className="btn-outline h-8 w-8 p-0" disabled={!f.fewerPerBar || (f.per ?? 0) <= MIN_BEATS_PER_BAR}
                  onClick={() => onFix(f.fewerPerBar)} aria-label="Fewer beats per bar">−</button>
                <output className="w-6 text-center text-sm font-semibold tabular-nums" data-testid="beats-per-bar">{f.per ?? "–"}</output>
                <button className="btn-outline h-8 w-8 p-0" disabled={!f.morePerBar || (f.per ?? 0) >= MAX_BEATS_PER_BAR}
                  onClick={() => onFix(f.morePerBar)} aria-label="More beats per bar">+</button>
              </span>
            )}
            {(!f.one || f.linesEarlier || f.linesLater) && (
              <span className="inline-flex items-center gap-1">
                <span className="mr-1 text-sm text-stone-600 dark:text-stone-300">Bar lines</span>
                <FixButton fix={f.linesEarlier} onFix={onFix} label="Move bar lines one beat earlier">← A beat</FixButton>
                <FixButton fix={f.linesLater} onFix={onFix} label="Move bar lines one beat later">A beat →</FixButton>
              </span>
            )}
          </>
        )}
      </Group>}
      <Group title={f.one ? "This beat" : "These beats"}>
        {f.one ? (
          <>
            {metered && f.barHere && <FixButton fix={f.barHere} onFix={onFix} title="From here on, bars start on this beat">A bar starts here</FixButton>}
            <FixButton fix={f.remove} onFix={onFix} title="A beat found where there is none">Remove this beat</FixButton>
            {f.addBefore && <FixButton fix={f.addBefore} onFix={onFix}>Add a beat before it</FixButton>}
            <FixButton fix={f.addAfter} onFix={onFix} title="A beat that was missed">Add a beat after it</FixButton>
          </>
        ) : (
          <FixButton fix={f.remove} onFix={onFix} title="Beats found where there are none">Remove these {n} beats</FixButton>
        )}
      </Group>
      {f.one && part === "panel" && (
        <p className="text-xs text-stone-500">
          To double, halve or even out beats, or change bars, select a stretch: Shift-click another beat, drag across beats, or click a bar number.
        </p>
      )}
    </>
  );
}

/** The tools beside the grid (wide screens), or in the More sheet (phones). */
export default function BeatPanel({ sheet, span, uneven, onFix, onClose, onQuick, part }: {
  sheet: ChordSheet; span: Span; uneven: boolean[]; onFix: (r: Fix | null) => void; onClose: () => void;
  onQuick: (q: Quick) => void; part: "panel" | "more";
}) {
  const [count, setCount] = useState(span.to - span.from + 1);
  const [by, setByState] = useState<EvenBy>(lastEvenBy);
  const setBy = (b: EvenBy) => {
    lastEvenBy = b;
    setByState(b);
  };
  const [bpm, setBpm] = useState(() => Math.round(spanTempo(sheet.beats, span) ?? estimateTempo(sheet.beats) ?? 120));
  const f = useFixes(sheet, span, count, by, bpm);
  const { tempo, hint } = about(sheet, span, uneven);
  return (
    <div className="space-y-4" data-testid="beat-panel">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-lg font-semibold" data-testid="beat-place">{describeSpan(sheet, span)}</div>
          {tempo && <div className="text-xs text-stone-500" data-testid="beat-tempo">{tempo}</div>}
        </div>
        {part === "panel" && <button className="btn-quiet px-2 py-1 text-xs" onClick={onClose}>Done</button>}
      </div>
      {hint && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/50 dark:text-amber-100" data-testid="beat-hint">{hint}</p>}
      {part === "more" && (
        <Group title="Select">
          <button className={btn} onClick={() => onQuick("bar")}>This bar</button>
          <button className={btn} onClick={() => onQuick("bars8")}>8 bars</button>
          <button className={btn} onClick={() => onQuick("end")}>To the end</button>
          <button className={btn} onClick={() => onQuick("all")}>Whole song</button>
        </Group>
      )}
      <Tools sheet={sheet} span={span} f={f} count={count} setCount={setCount} by={by} setBy={setBy} bpm={bpm} setBpm={setBpm}
        onFix={onFix} part={part} />
      {part === "panel" && <Shortcuts mode="beat" />}
    </div>
  );
}

/** Phones, Beat mode: the selection and the four most used fixes, at the bottom of the screen. */
export function BeatDock({ sheet, span, note, onFix, onSelectTo, onMore, onQuick }: {
  sheet: ChordSheet; span: Span | null; note: string | null; onFix: (r: Fix | null) => void;
  onSelectTo: () => void; onMore: () => void; onQuick: (q: Quick) => void;
}) {
  const fixes = useMemo(() => {
    if (!span || span.from === span.to) return null;
    return { double: doubleBeats(sheet, span), halve: halveBeats(sheet, span), even: evenOut(sheet, span) };
  }, [sheet, span]);
  return (
    <Dock testId="beat-dock">
      {!span ? (
        <div className="flex items-center gap-2">
          <span className="mr-auto text-sm text-stone-600 dark:text-stone-300">Tap a beat to select it.</span>
          <button className="btn-outline h-9 px-3 py-0" onClick={() => onQuick("all")}>Whole song</button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="mr-auto min-w-0 truncate text-sm font-semibold" data-testid="dock-place">{describeSpan(sheet, span)}</span>
            <button className="btn-outline h-9 shrink-0 px-3 py-0" onClick={onSelectTo}>Select to…</button>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            <button className="btn-outline h-10 px-1" disabled={!fixes?.double} onClick={() => onFix(fixes?.double ?? null)} aria-label="Twice as many beats">Twice</button>
            <button className="btn-outline h-10 px-1" disabled={!fixes?.halve} onClick={() => onFix(fixes?.halve ?? null)} aria-label="Half as many beats">Half</button>
            <button className="btn-outline h-10 px-1" disabled={!fixes?.even} onClick={() => onFix(fixes?.even ?? null)}>Even out</button>
            <button className="btn-primary h-10 px-1" onClick={onMore}>More</button>
          </div>
        </div>
      )}
      {note && <p className="mt-1 text-xs text-stone-500" role="status">{note}</p>}
    </Dock>
  );
}

/** Phones: after "Select to…", the next beat tapped ends the stretch. */
export function SelectToPrompt({ onCancel }: { onCancel: () => void }) {
  return (
    <Dock testId="select-to">
      <div className="flex items-center gap-2">
        <span className="mr-auto text-sm font-medium">Tap the last beat of the stretch.</span>
        <button className="btn-outline h-9 px-3 py-0" onClick={onCancel}>Cancel</button>
      </div>
    </Dock>
  );
}

function Dock({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <div className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-stone-200 bg-white/95 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 shadow-[0_-4px_12px_rgba(0,0,0,0.05)] backdrop-blur dark:border-stone-800 dark:bg-stone-900/95"
      data-testid={testId}>
      {children}
    </div>
  );
}
