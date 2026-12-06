// View settings remembered per song in localStorage (plan §7.5). Instrument and left-handed
// are also remembered as defaults for new songs.

export type Instrument = "guitar" | "ukulele" | "piano";
export type View = "grid" | "timeline";

export interface SongPrefs {
  transpose: number;
  capo: number;
  simple: boolean;
  instrument: Instrument;
  leftHanded: boolean;
  view: View;
}

const DEFAULTS: SongPrefs = {
  transpose: 0, capo: 0, simple: true, instrument: "guitar", leftHanded: false, view: "grid",
};

function read(key: string): Record<string, unknown> {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function clampInt(v: unknown, lo: number, hi: number, d: number): number {
  return typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : d;
}

export function loadPrefs(songId: string): SongPrefs {
  const g = read("chordlark:defaults");
  const s = read(`chordlark:song:${songId}`);
  const inst = (s.instrument ?? g.instrument) as Instrument;
  return {
    transpose: clampInt(s.transpose, -6, 6, DEFAULTS.transpose),
    capo: clampInt(s.capo, 0, 9, DEFAULTS.capo),
    simple: typeof s.simple === "boolean" ? s.simple : DEFAULTS.simple,
    instrument: ["guitar", "ukulele", "piano"].includes(inst) ? inst : DEFAULTS.instrument,
    leftHanded: typeof (s.leftHanded ?? g.leftHanded) === "boolean"
      ? Boolean(s.leftHanded ?? g.leftHanded) : DEFAULTS.leftHanded,
    view: s.view === "timeline" ? "timeline" : "grid",
  };
}

export function savePrefs(songId: string, p: SongPrefs): void {
  try {
    localStorage.setItem(`chordlark:song:${songId}`, JSON.stringify(p));
    localStorage.setItem("chordlark:defaults",
      JSON.stringify({ instrument: p.instrument, leftHanded: p.leftHanded }));
  } catch {
    /* storage full or blocked: settings just aren't remembered */
  }
}

export function forgetPrefs(songId: string): void {
  try {
    localStorage.removeItem(`chordlark:song:${songId}`);
  } catch {
    /* ignore */
  }
}
