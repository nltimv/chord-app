import { beforeEach, describe, expect, it } from "vitest";
import {
  autoGainDb, dbToGain, describeAutoGain, loadSound, MAX_BOOST_DB, MAX_CUT_DB, saveSound, sliderGain, songGain,
  SOUND_DEFAULTS,
} from "./sound";

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
  removeItem(k: string) { this.data.delete(k); }
}

beforeEach(() => {
  (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage();
});

describe("the sound levels", () => {
  it("start with the song on and the chords and the metronome off", () => {
    expect(loadSound()).toEqual({ song: 1, chords: 0, metronome: 0, autoVolume: true });
  });

  it("are remembered, and bad values are ignored", () => {
    saveSound({ song: 0.5, chords: 0.7, metronome: 0.3, autoVolume: false });
    expect(loadSound()).toEqual({ song: 0.5, chords: 0.7, metronome: 0.3, autoVolume: false });
    localStorage.setItem("chordlark:sound", JSON.stringify({ song: 3, chords: "loud", autoVolume: 1 }));
    expect(loadSound()).toEqual(SOUND_DEFAULTS);
    localStorage.setItem("chordlark:sound", "{not json");
    expect(loadSound()).toEqual(SOUND_DEFAULTS);
  });

  it("are squared, so the middle of a slider sounds about half as loud", () => {
    expect(sliderGain(0)).toBe(0);
    expect(sliderGain(0.5)).toBe(0.25);
    expect(sliderGain(1)).toBe(1);
    expect(sliderGain(-1)).toBe(0);
  });
});

describe("auto volume", () => {
  it("turns a song towards -16 LUFS", () => {
    expect(autoGainDb(-10, -0.5)).toBe(-6); // a loud master: turned down
    expect(autoGainDb(-20, -8)).toBe(4); // a quiet one: turned up
    expect(autoGainDb(-16, -1)).toBe(0);
  });

  it("doesn't turn a song up so far that its peaks would distort", () => {
    expect(autoGainDb(-22, -3)).toBe(2); // could go up 6 dB, but its peaks reach -3 dBFS
    expect(autoGainDb(-22, -0.5)).toBe(0); // already at the ceiling: never turned down for it
  });

  it("goes only so far either way", () => {
    expect(autoGainDb(-40, -30)).toBe(MAX_BOOST_DB);
    expect(autoGainDb(20, 0)).toBe(-MAX_CUT_DB);
  });

  it("leaves songs alone until they're measured, and silence", () => {
    expect(autoGainDb(null, null)).toBe(0);
    expect(autoGainDb(undefined, -3)).toBe(0);
    expect(autoGainDb(-70, -120)).toBe(0);
  });

  it("is applied with the song's slider when on", () => {
    const s = { ...SOUND_DEFAULTS, song: 0.5 };
    expect(songGain(s, 6)).toBeCloseTo(0.25 * dbToGain(6));
    expect(songGain({ ...s, autoVolume: false }, 6)).toBe(0.25);
    expect(dbToGain(-6)).toBeCloseTo(0.501, 3);
  });

  it("says what it does", () => {
    expect(describeAutoGain(0.2)).toBe("Played as it is");
    expect(describeAutoGain(-6)).toBe("Turned down 6 dB");
    expect(describeAutoGain(2.5)).toBe("Turned up 2.5 dB");
    expect(describeAutoGain(12)).toBe("Turned up 12 dB");
  });
});
