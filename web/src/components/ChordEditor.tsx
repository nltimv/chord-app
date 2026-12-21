// Fix a chord from the chosen beat on, or for a chosen stretch: type its name, pick one of the
// model's alternatives, or choose a root and a type. From one beat it can also move where the
// chord starts. (Fixing the beat itself is Beat mode's job.)
import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { keyAt, type Namer } from "../lib/display";
import { formatTime } from "../lib/format";
import { nudgeChord, placeOf } from "../lib/sheet";
import { theNext, these } from "../lib/selection";
import {
  formatNote, keySpelling, makeLabel, parse, parseChordName, parseNote, QUALITY_NAMES, type DisplayOptions, type Quality,
} from "../lib/theory";
import type { ChordSheet } from "../lib/types";

export interface Selection {
  chord: number;
  t: number; // the chosen beat: changes apply from here to the end of the chord
}

/** Text to start the chord box with (from the keyboard), and whether to select it. */
export interface Entry {
  text: string;
  select: boolean;
  n: number; // a new number for each request
}

/** A stretch of beats chosen instead of one beat: one chord is set for just that stretch. */
export interface Stretch {
  place: string; // "Bars 9–10 · 8 beats"
  length: string; // "2 bars", "6 beats"
  end: number; // where it ends (s)
  after: string | null; // what carries on after it: "Bar 11 goes on with D"
  names: string[]; // the chords in it now
}

const TYPES_KNOWN = "major, m, 7, maj7, m7, sus2, sus4, 6, m6, dim, aug, dim7, m7♭5 and m(maj7)";

export default function ChordEditor({ sheet, selection, stretch, namer, display, entry, onSet, onType, onMove,
  onRemoveChange, onNewKey, onSelectTo, onSelectBar, onClose }: {
  sheet: ChordSheet;
  selection: Selection; // the chord at the start of the stretch, when there is one
  stretch: Stretch | null;
  namer: Namer;
  display: DisplayOptions;
  entry: Entry | null;
  onSet: (label: string) => void;
  onType: (label: string | null) => void; // a typed chord (null: left as shown), then the next chord
  onMove: (steps: number) => void; // start the chord this many beats later (earlier if negative)
  onRemoveChange: () => void;
  onNewKey: (() => void) | null; // null where a new key can't start (such as where one already does)
  onSelectTo: (() => void) | null; // phones: choose where the stretch ends
  onSelectBar: (() => void) | null; // phones: the bar the beat is in
  onClose: () => void;
}) {
  const chord = sheet.chords[selection.chord];
  const [text, setText] = useState(entry?.text ?? "");
  // The chord's own name, when the box starts with it: Enter on it as it is changes nothing
  // (with simple chords on, the name leaves out extras the chord keeps).
  const [shown, setShown] = useState(entry?.select ? entry.text : null);
  const [typoError, setTypoError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // A new start for the box: taken while rendering, and focused before the next key arrives, so
  // fast typing doesn't lose a letter.
  const [entryN, setEntryN] = useState(entry?.n ?? null);
  if (entry && entry.n !== entryN) {
    setEntryN(entry.n);
    setText(entry.text);
    setShown(entry.select ? entry.text : null);
    setTypoError(null);
  }
  useLayoutEffect(() => {
    const el = input.current;
    if (!entry || !el) return;
    el.focus();
    if (entry.select) el.select();
    else el.setSelectionRange(entry.text.length, entry.text.length);
  }, [entry]);
  if (!chord) return null;

  // Picker values are as shown (transposed, minus capo); labels are stored as detected.
  const shift = display.transpose - display.capo;
  const parsed = parse(chord.label);
  const shownRoot = parsed.root === null ? null : (((parsed.root + shift) % 12) + 12) % 12;
  // Root names are spelled in the key at this chord (where the song changes key).
  const key = keyAt(sheet, chord.start);
  const [tonic, mode, spelling] = (() => {
    if (!key) return [null, null, null] as const;
    try {
      return [(((parseNote(key.tonic) + shift) % 12) + 12) % 12, key.mode, keySpelling(key.tonic, key.mode)] as const;
    } catch {
      return [null, null, null] as const;
    }
  })();
  // The bass note stays put when the root or the type changes (Am/G → C/G).
  const shownBass = parsed.root === null || parsed.bass === null ? null : (((parsed.root + parsed.bass + shift) % 12) + 12) % 12;
  const store = (root: number, q: Quality, bass: number | null = shownBass) =>
    makeLabel(root - shift, q, bass === null ? null : bass - shift);
  const quality = (parsed.quality ?? "maj") as Quality;
  const name = (label: string) => namer(label, chord.start);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    if (text === shown) {
      onType(null);
      return;
    }
    const c = parseChordName(text);
    if (c === null) {
      setTypoError(`Chordlark doesn't know “${text.trim()}”. It knows ${TYPES_KNOWN}, with /bass for a bass note (D/F♯), and N for no chord.`);
      return;
    }
    setTypoError(null);
    onType(c === "N" ? "N" : store(c.root, c.quality, c.bass));
  };
  const onBoxKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault(); // just leave the box; another Escape closes the editor
    setText("");
    setTypoError(null);
    e.currentTarget.blur();
  };

  // Moving where the chord starts: by beats, or by seconds when the song has no beat.
  const unit = sheet.beats.length ? "beat" : "s";
  const canEarlier = nudgeChord(sheet, selection.chord, -1) !== sheet;
  const canLater = nudgeChord(sheet, selection.chord, 1) !== sheet;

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
        <div className="min-w-0">
          <div className="chord-font truncate text-3xl font-bold">
            {stretch ? stretch.names.slice(0, 4).join(" · ") + (stretch.names.length > 4 ? " …" : "") : name(chord.label)}
          </div>
          <div className="text-xs text-stone-500" data-testid="chord-place">
            {stretch
              ? `${stretch.place} · ${formatTime(selection.t)}–${formatTime(stretch.end)}`
              : `From ${placeOf(sheet, selection.t)} · ${formatTime(selection.t)}–${formatTime(chord.end)}`}
            {!stretch && chord.confidence < 1 && ` · ${Math.round(chord.confidence * 100)}% sure`}
          </div>
        </div>
        <button className="btn-quiet shrink-0 px-2 py-1 text-xs" onClick={onClose}>Done</button>
      </div>
      {stretch && (
        <p className="rounded-lg bg-glow-200/40 px-3 py-2 text-sm dark:bg-amber-950/50" data-testid="stretch-note">
          One chord for {these(stretch.length)}.{stretch.after && ` ${stretch.after}.`}
        </p>
      )}
      {(onSelectTo || onSelectBar) && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-medium uppercase tracking-wide text-stone-500">Select</span>
          {onSelectTo && <button className="btn-outline h-8 px-2.5 py-0 text-sm" onClick={onSelectTo}>Select to…</button>}
          {onSelectBar && <button className="btn-outline h-8 px-2.5 py-0 text-sm" onClick={onSelectBar}>This bar</button>}
        </div>
      )}

      <form onSubmit={submit}>
        <label htmlFor="chord-name" className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-stone-500">
          Type a chord
        </label>
        <div className="flex gap-1.5">
          <input id="chord-name" ref={input} className="input chord-font" value={text} autoComplete="off" spellCheck={false}
            placeholder="Am, F♯7, B♭/D, N" maxLength={20} aria-describedby="chord-name-help"
            onChange={(e) => { setText(e.target.value); setTypoError(null); }} onKeyDown={onBoxKey} />
          <button className="btn-outline shrink-0" disabled={!text.trim()}>Set</button>
        </div>
        {typoError
          ? <p className="mt-1.5 text-xs text-red-700 dark:text-red-400" role="alert">{typoError}</p>
          : <p id="chord-name-help" className="mt-1.5 text-xs text-stone-500">
            {stretch ? `Enter sets it for ${these(stretch.length)} and goes on to ${theNext(stretch.length)}.` : "Enter sets it and goes on to the next chord."}
          </p>}
      </form>

      {!stretch && <div>
        <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">Move where it starts</h3>
        <div className="flex gap-1" role="group" aria-label="Move where this chord starts">
          <button className="btn-outline h-8 px-2.5 py-0 text-sm" disabled={!canEarlier} onClick={() => onMove(-1)}
            aria-label={`Start this chord one ${unit === "s" ? "second" : "beat"} earlier`}>
            ← 1 {unit}
          </button>
          <button className="btn-outline h-8 px-2.5 py-0 text-sm" disabled={!canLater} onClick={() => onMove(1)}
            aria-label={`Start this chord one ${unit === "s" ? "second" : "beat"} later`}>
            1 {unit} →
          </button>
        </div>
        <p className="mt-1.5 text-xs text-stone-500">The chord before it gets longer or shorter.</p>
      </div>}

      {alts.length > 0 && (
        <div>
          <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">Maybe it's</h3>
          <div className="flex flex-wrap gap-1.5">
            {alts.map(([l, p]) => (
              <button key={l} className="btn-outline chord-font text-base" onClick={() => onSet(l)}>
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
              onClick={() => onSet(store(pc, quality))}>
              {formatNote(pc, tonic, mode, true, spelling)}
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
              onClick={() => shownRoot !== null && onSet(store(shownRoot, q))}>
              {name}
            </button>
          ))}
          <button className={`btn border px-2.5 py-1.5 ${chord.label === "N"
            ? "border-lark-600 bg-lark-600 text-white"
            : "border-stone-300 bg-white hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800"}`}
            onClick={() => onSet("N")}>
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
              onClick={() => onSet(store(shownRoot, quality, null))}>
              Root
            </button>
            {Array.from({ length: 12 }, (_, pc) => pc).filter((pc) => pc !== shownRoot).map((pc) => (
              <button key={pc} aria-pressed={pc === shownBass} aria-label={`Bass ${formatNote(pc, tonic, mode, true, spelling)}`}
                className={`btn chord-font border px-0 ${pc === shownBass
                  ? "border-lark-600 bg-lark-600 text-white"
                  : "border-stone-300 bg-white hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800"}`}
                onClick={() => onSet(store(shownRoot, quality, pc))}>
                /{formatNote(pc, tonic, mode, true, spelling)}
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
        {!stretch && (
          <button className="btn-outline" disabled={selection.chord === 0} onClick={onRemoveChange}
            title="Join this chord to the one before it">
            Remove change
          </button>
        )}
        <button className="btn-outline" disabled={!onNewKey} onClick={() => onNewKey?.()}
          title={`Start a key change at ${formatTime(selection.t)}`}>
          New key from here
        </button>
      </div>
    </div>
  );
}
