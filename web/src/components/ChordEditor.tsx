// Fix a chord: pick one of the model's alternatives, or choose a root and a type.
import { useState } from "react";
import { keyAt, type Namer } from "../lib/display";
import { formatTime } from "../lib/format";
import { TIME_TOLERANCE } from "../lib/sheet";
import { formatNote, makeLabel, parse, parseNote, QUALITY_NAMES, type DisplayOptions, type Quality } from "../lib/theory";
import type { ChordSheet } from "../lib/types";
import { Segmented } from "./ui";

export interface Selection {
  chord: number;
  t: number; // the beat that was clicked
}

export default function ChordEditor({ sheet, selection, namer, display, onSet, onRemoveChange, onNewKey, onClose }: {
  sheet: ChordSheet;
  selection: Selection;
  namer: Namer;
  display: DisplayOptions;
  onSet: (label: string, fromBeat: boolean) => void;
  onRemoveChange: () => void;
  onNewKey: (() => void) | null; // null where a new key can't start (such as where one already does)
  onClose: () => void;
}) {
  const chord = sheet.chords[selection.chord];
  const canSplit = !!chord && selection.t - chord.start > TIME_TOLERANCE && chord.end - selection.t > TIME_TOLERANCE;
  const [scope, setScope] = useState<"whole" | "beat">("whole");
  if (!chord) return null;
  const fromBeat = canSplit && scope === "beat";

  // Picker values are as shown (transposed, minus capo); labels are stored as detected.
  const shift = display.transpose - display.capo;
  const parsed = parse(chord.label);
  const shownRoot = parsed.root === null ? null : (((parsed.root + shift) % 12) + 12) % 12;
  // Root names are spelled in the key at this chord (where the song changes key).
  const key = keyAt(sheet, chord.start);
  const [tonic, mode] = (() => {
    if (!key) return [null, null] as const;
    try {
      return [(((parseNote(key.tonic) + shift) % 12) + 12) % 12, key.mode] as const;
    } catch {
      return [null, null] as const;
    }
  })();
  // The bass note stays put when the root or the type changes (Am/G → C/G).
  const shownBass = parsed.root === null || parsed.bass === null ? null : (((parsed.root + parsed.bass + shift) % 12) + 12) % 12;
  const store = (root: number, q: Quality, bass: number | null = shownBass) =>
    makeLabel(root - shift, q, bass === null ? null : bass - shift);
  const quality = (parsed.quality ?? "maj") as Quality;
  const name = (label: string) => namer(label, chord.start);
  const seen = new Set([name(chord.label)]);
  const alts = chord.alts.filter(([l]) => {
    const n = name(l);
    if (seen.has(n)) return false;
    seen.add(n);
    return true;
  });

  return (
    <div className="space-y-4" data-testid="chord-editor">
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <div className="chord-font text-3xl font-bold">{name(chord.label)}</div>
          <div className="text-xs text-stone-500">
            {formatTime(chord.start)}–{formatTime(chord.end)}
            {chord.confidence < 1 && ` · ${Math.round(chord.confidence * 100)}% sure`}
          </div>
        </div>
        <button className="btn-quiet px-2 py-1 text-xs" onClick={onClose}>Done</button>
      </div>

      {canSplit && (
        <Segmented label="Change" value={scope} onChange={setScope}
          options={[{ value: "whole", label: "Whole chord" }, { value: "beat", label: `From ${formatTime(selection.t)}` }]} />
      )}

      {alts.length > 0 && (
        <div>
          <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">Maybe it's</h3>
          <div className="flex flex-wrap gap-1.5">
            {alts.map(([l, p]) => (
              <button key={l} className="btn-outline chord-font text-base" onClick={() => onSet(l, fromBeat)}>
                {name(l)} <span className="text-xs font-normal text-stone-500">{Math.round(p * 100)}%</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div>
        <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">Root</h3>
        <div className="grid grid-cols-6 gap-1">
          {Array.from({ length: 12 }, (_, pc) => (
            <button key={pc} aria-pressed={pc === shownRoot}
              className={`btn chord-font border px-0 ${pc === shownRoot
                ? "border-lark-600 bg-lark-600 text-white"
                : "border-stone-300 bg-white hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800"}`}
              onClick={() => onSet(store(pc, quality), fromBeat)}>
              {formatNote(pc, tonic, mode)}
            </button>
          ))}
        </div>
      </div>

      <div>
        <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">Type</h3>
        <div className="flex flex-wrap gap-1">
          {QUALITY_NAMES.map(([q, name]) => (
            <button key={q} disabled={shownRoot === null} aria-pressed={q === parsed.quality}
              className={`btn chord-font border px-2.5 py-1.5 ${q === parsed.quality
                ? "border-lark-600 bg-lark-600 text-white"
                : "border-stone-300 bg-white hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800"}`}
              onClick={() => shownRoot !== null && onSet(store(shownRoot, q), fromBeat)}>
              {name}
            </button>
          ))}
          <button className={`btn border px-2.5 py-1.5 ${chord.label === "N"
            ? "border-lark-600 bg-lark-600 text-white"
            : "border-stone-300 bg-white hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800"}`}
            onClick={() => onSet("N", fromBeat)}>
            No chord
          </button>
        </div>
        {display.simple && parsed.quality && parsed.quality !== "maj" && parsed.quality !== "min" && (
          <p className="mt-2 text-xs text-stone-500">Simple chords is on, so this chord is shown without its extras.</p>
        )}
      </div>

      {shownRoot !== null && (
        <div>
          <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">Bass note</h3>
          <div className="grid grid-cols-6 gap-1" role="group" aria-label="Bass note">
            <button aria-pressed={shownBass === null}
              className={`btn border px-0 text-sm ${shownBass === null
                ? "border-lark-600 bg-lark-600 text-white"
                : "border-stone-300 bg-white hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800"}`}
              onClick={() => onSet(store(shownRoot, quality, null), fromBeat)}>
              Root
            </button>
            {Array.from({ length: 12 }, (_, pc) => pc).filter((pc) => pc !== shownRoot).map((pc) => (
              <button key={pc} aria-pressed={pc === shownBass} aria-label={`Bass ${formatNote(pc, tonic, mode)}`}
                className={`btn chord-font border px-0 ${pc === shownBass
                  ? "border-lark-600 bg-lark-600 text-white"
                  : "border-stone-300 bg-white hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800"}`}
                onClick={() => onSet(store(shownRoot, quality, pc), fromBeat)}>
                /{formatNote(pc, tonic, mode)}
              </button>
            ))}
          </div>
          {display.simple && (
            <p className="mt-2 text-xs text-stone-500" data-testid="bass-hidden">
              Simple chords is on, so bass notes are kept but not shown.
            </p>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-t border-stone-200 pt-3 dark:border-stone-800">
        <button className="btn-outline" disabled={selection.chord === 0} onClick={onRemoveChange}
          title="Join this chord to the one before it">
          Remove change
        </button>
        <button className="btn-outline" disabled={!onNewKey} onClick={() => onNewKey?.()}
          title={`Start a key change at ${formatTime(selection.t)}`}>
          New key from here
        </button>
      </div>
    </div>
  );
}
