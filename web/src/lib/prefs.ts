// Settings remembered in this browser (localStorage, plan §7.5). How chords are shown (simple
// chords, instrument, left-handed, grid or timeline) applies to every song; transpose and capo
// depend on the song's key, so they are remembered per song.

export type Instrument = "guitar" | "ukulele" | "piano";
export type View = "grid" | "timeline";

export interface Settings {
  simple: boolean;
  instrument: Instrument;
  leftHanded: boolean;
  view: View;
}

export interface SongPrefs extends Settings {
  transpose: number;
  capo: number;
}

const DEFAULTS: SongPrefs = {
  transpose: 0, capo: 0, simple: true, instrument: "guitar", leftHanded: false, view: "grid",
};
const SETTINGS_KEY = "chordlark:settings";
const OLD_DEFAULTS_KEY = "chordlark:defaults"; // before 0.1.1: instrument and left-handed only
const songKey = (songId: string) => `chordlark:song:${songId}`;

function read(key: string): Record<string, unknown> | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function clampInt(v: unknown, lo: number, hi: number, d: number): number {
  return typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : d;
}

export function loadSettings(): Settings {
  const g = read(SETTINGS_KEY) ?? read(OLD_DEFAULTS_KEY) ?? {};
  return {
    simple: typeof g.simple === "boolean" ? g.simple : DEFAULTS.simple,
    instrument: g.instrument === "ukulele" || g.instrument === "piano" ? g.instrument : DEFAULTS.instrument,
    leftHanded: typeof g.leftHanded === "boolean" ? g.leftHanded : DEFAULTS.leftHanded,
    view: g.view === "timeline" ? "timeline" : DEFAULTS.view,
  };
}

export function loadPrefs(songId: string): SongPrefs {
  const s = read(songKey(songId)) ?? {};
  return {
    ...loadSettings(),
    transpose: clampInt(s.transpose, -6, 6, DEFAULTS.transpose),
    capo: clampInt(s.capo, 0, 9, DEFAULTS.capo),
  };
}

export function savePrefs(songId: string, p: SongPrefs): void {
  try {
    const settings: Settings = {
      simple: p.simple, instrument: p.instrument, leftHanded: p.leftHanded, view: p.view,
    };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    if (p.transpose === 0 && p.capo === 0) localStorage.removeItem(songKey(songId));
    else localStorage.setItem(songKey(songId), JSON.stringify({ transpose: p.transpose, capo: p.capo }));
  } catch {
    /* storage full or blocked: settings just aren't remembered */
  }
}

export function forgetPrefs(songId: string): void {
  try {
    localStorage.removeItem(songKey(songId));
  } catch {
    /* ignore */
  }
}
