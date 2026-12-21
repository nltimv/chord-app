// What you hear: the song, the chords played along, and a metronome, each with its own volume, and
// auto volume, which plays every song at about the same loudness. Remembered in this browser.

export interface Sound {
  song: number; // 0–1, slider positions; 0 is off
  chords: number;
  metronome: number;
  autoVolume: boolean;
}

export type Part = "song" | "chords" | "metronome";

export const SOUND_DEFAULTS: Sound = { song: 1, chords: 0, metronome: 0, autoVolume: true };
/** Where the chords or the metronome start when turned on without a slider. */
export const TURNED_ON = 0.7;

const KEY = "chordlark:sound";

const level = (v: unknown, d: number) => (typeof v === "number" && v >= 0 && v <= 1 ? v : d);

export function loadSound(): Sound {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? JSON.parse(raw) : {};
    const o = v && typeof v === "object" ? v : {};
    return {
      song: level(o.song, SOUND_DEFAULTS.song),
      chords: level(o.chords, SOUND_DEFAULTS.chords),
      metronome: level(o.metronome, SOUND_DEFAULTS.metronome),
      autoVolume: typeof o.autoVolume === "boolean" ? o.autoVolume : SOUND_DEFAULTS.autoVolume,
    };
  } catch {
    return { ...SOUND_DEFAULTS };
  }
}

export function saveSound(s: Sound): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage full or blocked: the levels just aren't remembered */
  }
}

/** A slider position (0–1) as a gain: squared, so that the slider's middle sounds like half as
 * loud rather than barely quieter. */
export function sliderGain(position: number): number {
  return position <= 0 ? 0 : Math.min(1, position) ** 2;
}

export const dbToGain = (db: number) => 10 ** (db / 20);

// Auto volume turns each song towards this loudness (as some streaming services do).
export const TARGET_LUFS = -16;
/** A song is never turned up so far that its loudest moment passes this (dBFS): it would
 * distort. Quiet songs with loud peaks are only turned up as far as that allows. */
export const PEAK_CEILING_DB = -1;
export const MAX_BOOST_DB = 12;
export const MAX_CUT_DB = 24;

/** How far auto volume turns a song up (+) or down (−), in dB: 0 until it has been measured,
 * and for silence. */
export function autoGainDb(lufs: number | null | undefined, peakDb: number | null | undefined): number {
  if (lufs == null || peakDb == null || lufs <= -69) return 0;
  const want = TARGET_LUFS - lufs;
  // A loud song is turned down as far as it needs; a quiet one up only as far as its peaks allow
  // (and never down for them: it was quiet to begin with).
  const db = want < 0
    ? Math.max(want, -MAX_CUT_DB)
    : Math.max(0, Math.min(want, MAX_BOOST_DB, PEAK_CEILING_DB - peakDb));
  return Math.round(db * 10) / 10 || 0;
}

/** The song's gain: its slider, and auto volume if on. */
export function songGain(s: Sound, autoDb: number): number {
  return sliderGain(s.song) * (s.autoVolume ? dbToGain(autoDb) : 1);
}

/** "Turned down 6 dB" / "Turned up 2.5 dB" / "Played as it is". */
export function describeAutoGain(db: number): string {
  if (Math.abs(db) < 0.5) return "Played as it is";
  const n = Math.abs(db).toFixed(Math.abs(db) < 10 && db % 1 ? 1 : 0);
  return `Turned ${db > 0 ? "up" : "down"} ${n} dB`;
}
