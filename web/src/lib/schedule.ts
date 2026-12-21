// Sounds in time with the song: the metronome's clicks and the chords. Each is a track of events
// at song times; while the song plays, the events due in the next moment are scheduled on the Web
// Audio clock (which keeps time far better than a timer), from the song's clock. A jump, a pause
// or a change of speed silences what was scheduled and starts again from where the song is.
import { useEffect } from "react";
import { mixer } from "./audio";
import type { Clock } from "./clock";
import { lastAtOrBefore } from "./sheet";
import type { Part } from "./sound";

const LOOKAHEAD_S = 0.15; // how far ahead events are scheduled (in the song's time at 1×)
const TICK_MS = 25;

export interface Track {
  /** When each event is, in song time (in order). */
  times: number[];
  /** Event i, at `when` on the audio clock (possibly a moment ago, if the page was busy). */
  play(i: number, when: number): void;
  /** The song starts playing at song time t (or jumps there), at `when`: start anything that
   * should already be sounding. */
  start(t: number, when: number): void;
  /** Silence everything from `when` (paused, or jumped). */
  stop(when: number): void;
}

/** Makes a track once the mixer has a context; recreated when this function changes. */
export type TrackMaker = (ctx: AudioContext, out: AudioNode) => Track;

/** The first event at or after time t. */
export function firstFrom(times: number[], t: number): number {
  return lastAtOrBefore(times, t - 1e-6) + 1;
}

/** The events to schedule now: from event `next` on, those before `until` (song time). */
export function due(times: number[], next: number, until: number): number[] {
  const out: number[] = [];
  for (let i = Math.max(0, next); i < times.length && times[i] < until; i++) out.push(i);
  return out;
}

/** Play `make`'s track into `part` while the song plays (nothing when `make` is null). */
export function useTrack(clock: Clock, part: Part, make: TrackMaker | null) {
  useEffect(() => {
    if (!make) return;
    let track: Track | null = null;
    let running = false;
    let next = 0;
    let last = 0;
    let lastRate = 1;
    const tick = () => {
      const ctx = mixer.ctx;
      const out = mixer.bus(part);
      if (!ctx || !out) return;
      track ??= make(ctx, out);
      if (!clock.playing || ctx.state !== "running") {
        if (running) track.stop(ctx.currentTime);
        running = false;
        return;
      }
      const now = clock.now();
      const rate = clock.rate || 1;
      // Starting, a jump (or a stall), or another speed: start again from where the song is.
      if (!running || now < last - 0.05 || now > last + 0.5 || rate !== lastRate) {
        if (running) track.stop(ctx.currentTime);
        next = firstFrom(track.times, now);
        track.start(now, ctx.currentTime);
        running = true;
      }
      last = now;
      lastRate = rate;
      for (const i of due(track.times, next, now + LOOKAHEAD_S * rate)) {
        track.play(i, ctx.currentTime + (track.times[i] - now) / rate);
        next = i + 1;
      }
    };
    tick();
    const id = window.setInterval(tick, TICK_MS);
    return () => {
      window.clearInterval(id);
      if (track && running && mixer.ctx) track.stop(mixer.ctx.currentTime);
    };
  }, [clock, part, make]);
}
