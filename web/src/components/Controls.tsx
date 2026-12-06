import { useState } from "react";
import { makeNamer, soundingKey } from "../lib/display";
import type { Instrument, SongPrefs, View } from "../lib/prefs";
import { displayLabel, suggestCapo } from "../lib/theory";
import type { ChordSheet } from "../lib/types";
import { Segmented, Stepper, Toggle } from "./ui";

const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : "0");

export default function Controls({ sheet, prefs, setPrefs, onMoveBars }: {
  sheet: ChordSheet;
  prefs: SongPrefs;
  setPrefs: (p: Partial<SongPrefs>) => void;
  onMoveBars: (delta: number) => void;
}) {
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const fretted = prefs.instrument !== "piano";
  const original = soundingKey(sheet.key, 0);
  const now = soundingKey(sheet.key, prefs.transpose);

  const suggest = () => {
    // Suggest from the chords as they sound after transposing (and simplifying, if on).
    const o = { transpose: prefs.transpose, capo: 0, simple: prefs.simple };
    const durations = new Map<string, number>();
    for (const c of sheet.chords) {
      const l = displayLabel(c.label, o);
      durations.set(l, (durations.get(l) ?? 0) + (c.end - c.start));
    }
    const s = suggestCapo([...durations.entries()]);
    const namer = makeNamer(sheet.key, { ...o, capo: s.capo });
    // The shapes the suggestion lists are already minus the capo; name them in the shape key.
    const names = [...new Set(sheet.chords.map((c) => namer(c.label)).filter((n) => n !== "N.C." && n !== "?"))];
    const play = names.slice(0, 6).join(", ") + (names.length > 6 ? ", …" : "");
    setPrefs({ capo: s.capo });
    setSuggestion(s.capo === 0 ? `No capo needed: play ${play}` : `Capo ${s.capo}: play ${play}`);
  };

  return (
    <div className="no-print card flex flex-wrap items-center gap-x-6 gap-y-3 p-3" data-testid="controls">
      <div className="flex items-center gap-2">
        <Stepper label="Transpose" value={prefs.transpose} min={-6} max={6} format={signed}
          onChange={(v) => { setPrefs({ transpose: v }); setSuggestion(null); }} />
        {now && (
          <span className="text-xs text-stone-500" data-testid="key">
            Key {now}{prefs.transpose !== 0 && original ? ` (was ${original})` : ""}
          </span>
        )}
      </div>
      {fretted && (
        <div className="flex flex-wrap items-center gap-2">
          <Stepper label="Capo" value={prefs.capo} min={0} max={9}
            onChange={(v) => { setPrefs({ capo: v }); setSuggestion(null); }} />
          <button className="btn-outline px-2.5 py-1" onClick={suggest}>Suggest</button>
          {suggestion && <span className="text-xs text-stone-600 dark:text-stone-300" role="status">{suggestion}</span>}
        </div>
      )}
      <Toggle label="Simple chords" checked={prefs.simple} onChange={(v) => setPrefs({ simple: v })} />
      <Segmented<Instrument> label="Instrument" value={prefs.instrument}
        options={[{ value: "guitar", label: "Guitar" }, { value: "ukulele", label: "Ukulele" }, { value: "piano", label: "Piano" }]}
        onChange={(v) => setPrefs({ instrument: v })} />
      {fretted && <Toggle label="Left-handed" checked={prefs.leftHanded} onChange={(v) => setPrefs({ leftHanded: v })} />}
      <Segmented<View> label="View" value={prefs.view}
        options={[{ value: "grid", label: "Bar grid" }, { value: "timeline", label: "Timeline" }]}
        onChange={(v) => setPrefs({ view: v })} />
      {sheet.beats_per_bar && (
        <div className="flex items-center gap-1" role="group" aria-label="Move bar lines">
          <span className="mr-1 text-sm text-stone-600 dark:text-stone-300">Move bar lines</span>
          <button className="btn-outline h-8 px-2 py-0" onClick={() => onMoveBars(-1)} aria-label="Move bar lines one beat earlier">← 1 beat</button>
          <button className="btn-outline h-8 px-2 py-0" onClick={() => onMoveBars(1)} aria-label="Move bar lines one beat later">1 beat →</button>
        </div>
      )}
    </div>
  );
}
