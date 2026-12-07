// Fix a key: its note, major or minor, and where the key change into it is.
import { formatTime } from "../lib/format";
import { keyRegions, moveKeyChange, stepBeats } from "../lib/keys";
import { gridBars, lastAtOrBefore, TIME_TOLERANCE } from "../lib/sheet";
import { formatNote, parseNote } from "../lib/theory";
import type { ChordSheet, Mode } from "../lib/types";
import { Segmented } from "./ui";

const mod12 = (x: number) => ((x % 12) + 12) % 12;

const PICKED = "border-lark-600 bg-lark-600 text-white";
const UNPICKED = "border-stone-300 bg-white hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800";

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

export default function KeyEditor({ sheet, index, transpose, onSet, onMove, onRemove, onClose }: {
  sheet: ChordSheet;
  index: number; // the key region (see keyRegions)
  transpose: number;
  onSet: (tonic: number, mode: Mode) => void; // the tonic as stored (before transposing)
  onMove: (t: number) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const regions = keyRegions(sheet);
  const region = regions[index];
  if (!region) return null;

  // Keys are shown as they sound after transposing (the capo doesn't change them).
  let shown: number | null = null;
  try {
    shown = mod12(parseNote(region.tonic) + transpose);
  } catch {
    shown = null;
  }
  const mode = region.mode;
  const set = (pc: number, m: Mode) => onSet(mod12(pc - transpose), m);
  const name = shown === null ? "?" : `${formatNote(shown, shown, mode)} ${mode}`;
  const first = index === 0;

  // Moving a key change: by beats and bars, or by seconds when the song has no beat.
  const bpb = sheet.beats_per_bar ?? 4;
  const steps: [string, number][] = sheet.beats.length
    ? [["← 1 bar", -bpb], ["1 bar →", bpb], ["← 1 beat", -1], ["1 beat →", 1]]
    : [["← 5 s", -5], ["5 s →", 5], ["← 1 s", -1], ["1 s →", 1]];
  const moves = steps.map(([label, n]) => {
    const to = stepBeats(sheet.beats, region.start, n, sheet.duration_s);
    const ok = to !== null && moveKeyChange(sheet, index, to) !== sheet;
    return { label, to, ok };
  });

  return (
    <div className="space-y-4" data-testid="key-editor">
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-stone-500">Key</div>
          <div className="chord-font text-3xl font-bold">{name}</div>
          <div className="text-xs text-stone-500">
            From {first ? "the start" : placeOf(sheet, region.start)} · {formatTime(region.start)}–{formatTime(region.end)}
          </div>
        </div>
        <button className="btn-quiet px-2 py-1 text-xs" onClick={onClose}>Done</button>
      </div>

      <div>
        <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">Key note</h3>
        <div className="grid grid-cols-6 gap-1" role="group" aria-label="Key note">
          {Array.from({ length: 12 }, (_, pc) => (
            <button key={pc} aria-pressed={pc === shown}
              className={`btn chord-font border px-0 ${pc === shown ? PICKED : UNPICKED}`}
              onClick={() => set(pc, mode)}>
              {formatNote(pc, pc, mode)}
            </button>
          ))}
        </div>
      </div>

      <Segmented<Mode> label="Major or minor" value={mode} onChange={(m) => set(shown ?? 0, m)}
        options={[{ value: "major", label: "Major" }, { value: "minor", label: "Minor" }]} />

      {!first && (
        <div>
          <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">Move the key change</h3>
          <div className="grid max-w-xs grid-cols-2 gap-1" role="group" aria-label="Move the key change">
            {moves.map((m) => (
              <button key={m.label} className="btn-outline h-8 px-2 py-0 text-sm" disabled={!m.ok}
                onClick={() => m.to !== null && onMove(m.to)}
                aria-label={`Move the key change ${m.label.replace(/[←→]/g, "").trim()} ${m.label.startsWith("←") ? "earlier" : "later"}`}>
                {m.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2 border-t border-stone-200 pt-3 dark:border-stone-800">
        {!first && (
          <button className="btn-outline" onClick={onRemove} title="The key before it carries on">
            Remove key change
          </button>
        )}
        <p className="text-xs text-stone-500">
          To add a key change, click the beat where the new key starts and choose “New key from here”.
        </p>
      </div>
    </div>
  );
}
