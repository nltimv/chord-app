// The Sound menu beside the playback speed: the song's volume and auto volume, and the chords and
// the metronome played along, each with its own volume (0 is off).
import { useId } from "react";
import { describeAutoGain, type Part, type Sound } from "../lib/sound";
import { Popover, Toggle } from "./ui";

function SpeakerIcon({ off = false }: { off?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" aria-hidden="true" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" stroke="none" />
      {off ? <path d="M16 9.5l5 5M21 9.5l-5 5" /> : <path d="M15.5 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" />}
    </svg>
  );
}

const NAMES: Record<Part, { name: string; on: string; off: string }> = {
  song: { name: "Song", on: "Unmute the song", off: "Mute the song" },
  chords: { name: "Chords", on: "Turn the chords on", off: "Turn the chords off" },
  metronome: { name: "Metronome", on: "Turn the metronome on", off: "Turn the metronome off" },
};

function Level({ part, value, onChange, onToggle, hint }: {
  part: Part; value: number; onChange: (v: number) => void; onToggle: (on: boolean) => void; hint?: string;
}) {
  const id = useId();
  const on = value > 0;
  const n = NAMES[part];
  return (
    <div className="space-y-0.5" data-testid={`level-${part}`}>
      <div className="flex items-center gap-1.5">
        <button className={`btn-quiet h-8 w-8 shrink-0 p-0 ${on ? "" : "text-stone-400 dark:text-stone-500"}`}
          aria-label={on ? n.off : n.on} aria-pressed={on} onClick={() => onToggle(!on)}>
          <SpeakerIcon off={!on} />
        </button>
        <label htmlFor={id} className="flex-1 font-medium">{n.name}</label>
        <output htmlFor={id} className="w-10 text-right text-xs tabular-nums text-stone-500">{on ? `${Math.round(value * 100)}%` : "Off"}</output>
      </div>
      <input id={id} type="range" min={0} max={100} step={5} value={Math.round(value * 100)}
        onChange={(e) => onChange(Number(e.target.value) / 100)} aria-label={`${n.name} volume`}
        className="h-1.5 w-full cursor-pointer accent-lark-600" />
      {hint && <p className="text-xs text-stone-500">{hint}</p>}
    </div>
  );
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export default function SoundMenu({ sound, onChange, onToggle, autoDb, measured, hasBeats }: {
  sound: Sound;
  onChange: (p: Partial<Sound>) => void;
  onToggle: (part: Part, on: boolean) => void;
  autoDb: number; // how far auto volume turns this song up or down (dB)
  measured: boolean; // the song's loudness is known
  hasBeats: boolean;
}) {
  const extras = sound.chords > 0 || (hasBeats && sound.metronome > 0);
  return (
    <Popover label="Sound" button={<SpeakerIcon off={sound.song === 0} />} testId="sound-menu" dot={extras}>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Level part="song" value={sound.song} onChange={(v) => onChange({ song: v })} onToggle={(on) => onToggle("song", on)} />
          <Toggle label="Auto volume" checked={sound.autoVolume} onChange={(v) => onChange({ autoVolume: v })} />
          <p className="text-xs text-stone-500" data-testid="auto-volume-note">
            Plays every song at about the same loudness.{" "}
            {measured ? `This one: ${lowerFirst(describeAutoGain(autoDb))}.` : "This song hasn't been measured yet."}
          </p>
        </div>
        <Level part="chords" value={sound.chords} onChange={(v) => onChange({ chords: v })} onToggle={(on) => onToggle("chords", on)}
          hint="The chords as shown, played along in the recording's key and tuning." />
        {hasBeats && (
          <Level part="metronome" value={sound.metronome} onChange={(v) => onChange({ metronome: v })}
            onToggle={(on) => onToggle("metronome", on)} hint="A click on every beat, higher where a bar starts." />
        )}
      </div>
    </Popover>
  );
}
