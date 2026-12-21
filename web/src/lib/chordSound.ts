// The chords played along with the song: each chord struck where it starts, and again at each bar
// line while it lasts, as a soft keyboard sound (a bass note and the chord above it). They sound
// in the key and the tuning of the recording (A = 432 Hz too), not transposed: they are meant to
// be heard with it, for instance to check whether a chord is right.
import type { Track, TrackMaker } from "./schedule";
import { gridBars } from "./sheet";
import { CHORD_TONES, parse, simplifyLabel, type Quality } from "./theory";
import type { ChordSheet } from "./types";

export interface Strike {
  t: number; // song time
  notes: number[]; // MIDI notes, the bass first; none: silence (no chord)
}

const EPS = 0.01;
const BASS_LOW = 40; // E2: the bass note is in E2–D♯3
const CHORD_LOW = 55; // G3: the chord's notes are in G3–F♯4, close together

/** The notes of a chord: its bass (the root, or the bass of a slash chord) and its chord tones
 * close together above it. None for no chord (N) or an unknown one. */
export function voicing(label: string): number[] {
  let c;
  try {
    c = parse(label);
  } catch {
    return [];
  }
  if (c.special !== null || c.root === null || c.quality === null) return [];
  const root = c.root;
  const bassPc = (root + (c.bass ?? 0)) % 12;
  const bass = BASS_LOW + ((bassPc - (BASS_LOW % 12) + 12) % 12);
  const upper = CHORD_TONES[c.quality as Quality]
    .map((iv) => CHORD_LOW + ((((root + iv) % 12) - (CHORD_LOW % 12) + 12) % 12))
    .sort((a, b) => a - b);
  return [bass, ...upper];
}

/** A MIDI note's frequency, at the recording's tuning (A4 = `a4` Hz). */
export const frequency = (midi: number, a4 = 440) => a4 * 2 ** ((midi - 69) / 12);

/** When each chord sounds: where it starts, and at each bar line within it; silence where there
 * is no chord. `simple`: as the chords are shown with Simple chords on (G7 as G, D/F♯ as D). */
export function chordStrikes(sheet: ChordSheet, simple: boolean): Strike[] {
  const { bars, metered } = gridBars(sheet);
  const lines = metered ? bars.map((b) => sheet.beats[b.start]).filter((t) => t !== undefined) : [];
  const out: Strike[] = [];
  let end = 0;
  for (const c of sheet.chords) {
    let label = c.label;
    if (simple) {
      try {
        label = simplifyLabel(label);
      } catch {
        /* an odd label: as it is */
      }
    }
    const notes = voicing(label);
    out.push({ t: c.start, notes });
    if (notes.length) for (const t of lines) if (t > c.start + EPS && t < c.end - EPS) out.push({ t, notes });
    end = Math.max(end, c.end);
  }
  if (out.length && end < sheet.duration_s - EPS) out.push({ t: end, notes: [] });
  out.sort((a, b) => a.t - b.t);
  // One strike per moment: the last one wins.
  return out.filter((s, i) => i + 1 >= out.length || out[i + 1].t - s.t > EPS);
}

// A warm keyboard tone: a few harmonics, falling off quickly.
const HARMONICS = [0, 1, 0.42, 0.2, 0.1, 0.05, 0.025];
const waves = new WeakMap<BaseAudioContext, PeriodicWave>();
function tone(ctx: BaseAudioContext): PeriodicWave {
  let w = waves.get(ctx);
  if (!w) {
    w = ctx.createPeriodicWave(new Float32Array(HARMONICS), new Float32Array(HARMONICS.length));
    waves.set(ctx, w);
  }
  return w;
}

interface Voice {
  release(when: number): void;
}

/** Strike `notes` at `when`: the bass at once, the chord a little after, low to high, as if
 * strummed. It fades over a few seconds and stops when released. */
function strike(ctx: AudioContext, out: AudioNode, notes: number[], when: number, a4: number): Voice {
  const voice = ctx.createGain();
  voice.connect(out);
  const oscs: OscillatorNode[] = [];
  notes.forEach((midi, k) => {
    const at = when + (k === 0 ? 0 : 0.01 * k);
    const peak = k === 0 ? 0.16 : 0.09;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak, at + 0.008);
    g.gain.setTargetAtTime(peak * 0.35, at + 0.008, 0.3);
    g.gain.setTargetAtTime(0, at + 1.5, 2.5);
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(tone(ctx));
    osc.frequency.value = frequency(midi, a4);
    osc.connect(g).connect(voice);
    osc.start(at);
    oscs.push(osc);
  });
  let released = false;
  return {
    release(at: number) {
      if (released) return;
      released = true;
      const t = Math.max(at, ctx.currentTime);
      voice.gain.setTargetAtTime(0, t, 0.04);
      for (const o of oscs) o.stop(t + 0.3);
      window.setTimeout(() => voice.disconnect(), Math.max(0, (t - ctx.currentTime + 0.5) * 1000));
    },
  };
}

/** The chords as a track: each strike lets go of the one before. */
export function chordTrack(strikes: Strike[], a4: number): TrackMaker {
  const times = strikes.map((s) => s.t);
  return (ctx, out): Track => {
    let held: Voice | null = null;
    let live: Voice[] = [];
    const sound = (notes: number[], when: number) => {
      held?.release(when);
      held = notes.length ? strike(ctx, out, notes, when, a4) : null;
      if (held) live = [...live.slice(-8), held];
    };
    return {
      times,
      play(i, when) {
        sound(strikes[i].notes, Math.max(when, ctx.currentTime));
      },
      start(t, when) {
        // The chord already going where the song starts.
        let j = -1;
        while (j + 1 < times.length && times[j + 1] < t - 1e-6) j++;
        if (j >= 0 && strikes[j].notes.length) sound(strikes[j].notes, when);
      },
      stop(when) {
        for (const v of live) v.release(when);
        live = [];
        held = null;
      },
    };
  };
}
