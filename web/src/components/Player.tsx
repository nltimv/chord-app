import { useCallback, useMemo, useState, type ReactNode } from "react";
import { mediaUrl } from "../lib/api";
import { mixer } from "../lib/audio";
import { useClock, type Clock } from "../lib/clock";
import type { Namer } from "../lib/display";
import { formatTime } from "../lib/format";
import { chordIndexAt, lastAtOrBefore, type Bar } from "../lib/sheet";
import type { ChordSheet, SongDetail } from "../lib/types";

/** The <audio> or <video> element. The clock and the sound mixer attach to it. */
export function MediaView({ song, clock }: { song: SongDetail; clock: Clock }) {
  const [error, setError] = useState(false);
  const src = mediaUrl(song.id);
  const ref = useCallback((el: HTMLMediaElement | null) => {
    clock.attach(el);
    mixer.attach(el);
  }, [clock]);
  return (
    <div className="no-print">
      {song.kind === "video" ? (
        <video ref={ref} src={src} preload="auto" playsInline onError={() => setError(true)}
          onClick={() => clock.toggle()}
          className="mx-auto max-h-[45dvh] w-full rounded-2xl bg-black" aria-label="Video" />
      ) : (
        <audio ref={ref} src={src} preload="auto" onError={() => setError(true)} />
      )}
      {error && (
        <p className="mt-2 text-sm text-red-700 dark:text-red-400" role="alert">
          This song can't be played in this browser.
        </p>
      )}
    </div>
  );
}

function PlayIcon({ playing }: { playing: boolean }) {
  return playing ? (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" /></svg>
  ) : (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" /></svg>
  );
}

const RATES = [0.5, 0.75, 0.9, 1];

/** `extra`: more controls at the end of the row (the Sound menu). */
export function Transport({ clock, duration, extra }: { clock: Clock; duration: number; extra?: ReactNode }) {
  const playing = useClock(clock, (c) => c.playing);
  const quarter = useClock(clock, (c) => Math.round(c.time * 4) / 4);
  const rate = useClock(clock, (c) => c.rate);
  return (
    <div className="flex items-center gap-3">
      <button className="btn-primary h-11 w-11 shrink-0 rounded-full p-0" onClick={() => clock.toggle()}
        aria-label={playing ? "Pause" : "Play"} data-testid="play">
        <PlayIcon playing={playing} />
      </button>
      <span className="w-10 shrink-0 text-right text-xs tabular-nums text-stone-500" data-testid="time">{formatTime(quarter)}</span>
      <input type="range" min={0} max={Math.max(duration, 0.1)} step={0.25} value={Math.min(quarter, duration)}
        onChange={(e) => clock.seek(Number(e.target.value))} aria-label="Position in song"
        className="h-1.5 min-w-0 flex-1 cursor-pointer accent-lark-600" />
      <span className="hidden w-10 shrink-0 text-xs tabular-nums text-stone-500 sm:inline">{formatTime(duration)}</span>
      <select className="shrink-0 rounded-md border border-stone-300 bg-white px-1 py-1 text-xs dark:border-stone-700 dark:bg-stone-900"
        value={rate} onChange={(e) => clock.setRate(Number(e.target.value))} aria-label="Playback speed">
        {RATES.map((r) => <option key={r} value={r}>{r === 1 ? "1×" : `${r}×`}</option>)}
      </select>
      {extra}
    </div>
  );
}

/** The current chord, large, the next chord, and the beat within the bar. */
export function NowPlaying({ clock, sheet, namer, bars, lowConfidence }: {
  clock: Clock; sheet: ChordSheet; namer: Namer; bars: Bar[]; lowConfidence: number;
}) {
  const chordIdx = useClock(clock, (c) => chordIndexAt(sheet.chords, c.time));
  const beatIdx = useClock(clock, (c) => lastAtOrBefore(sheet.beats, c.time + 0.02));
  const beatBar = useMemo(() => {
    const m = new Int32Array(sheet.beats.length).fill(-1);
    bars.forEach((b, k) => { for (let i = b.start; i < b.end; i++) m[i] = k; });
    return m;
  }, [sheet.beats.length, bars]);

  const cur = chordIdx >= 0 ? sheet.chords[chordIdx] : null;
  // The next chord that sounds different.
  let next = null;
  const curName = cur ? namer(cur.label, cur.start) : null;
  for (let i = chordIdx + 1; i < sheet.chords.length; i++) {
    if (namer(sheet.chords[i].label, sheet.chords[i].start) !== curName) {
      next = sheet.chords[i];
      break;
    }
  }
  const bar = beatIdx >= 0 ? bars[beatBar[beatIdx]] : undefined;
  const unsure = cur && cur.confidence < lowConfidence;
  return (
    <div className="flex items-end gap-4" aria-live="off">
      <div className="min-w-0">
        <div className="text-[11px] uppercase tracking-wide text-stone-500">Now</div>
        <div data-testid="current-chord"
          className={`chord-font truncate text-4xl font-bold leading-tight sm:text-5xl ${unsure ? "unsure" : ""}`}>
          {curName ?? "–"}
        </div>
      </div>
      <div className="min-w-0 pb-1">
        <div className="text-[11px] uppercase tracking-wide text-stone-500">Next</div>
        <div className="chord-font truncate text-xl font-semibold text-stone-500 dark:text-stone-400" data-testid="next-chord">
          {next ? namer(next.label, next.start) : "–"}
        </div>
      </div>
      {bar && (
        <div className="ml-auto flex items-center gap-1 pb-2" aria-label={`Beat ${beatIdx - bar.start + 1}`}>
          {Array.from({ length: bar.end - bar.start }, (_, i) => (
            <span key={i} className={`h-2.5 w-2.5 rounded-full ${bar.start + i === beatIdx
              ? "bg-glow-400"
              : bar.start + i < beatIdx ? "bg-lark-600/60" : "bg-stone-300 dark:bg-stone-700"}`} />
          ))}
        </div>
      )}
    </div>
  );
}
