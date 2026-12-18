// A click on every beat while the song plays, higher on the first beat of each bar: the quickest
// way to hear whether the beats and bar lines are right. Clicks are scheduled a little ahead on
// the Web Audio clock from the song's time, and follow slowed-down playback.
import { useEffect, useRef } from "react";
import type { Clock } from "./clock";
import { lastAtOrBefore } from "./sheet";

const LOOKAHEAD_S = 0.15; // how far ahead clicks are scheduled (in the song's time at 1×)
const TICK_MS = 25;

/** The beats to schedule now: from beat `next` on, those before `until` (song time). */
export function beatsDue(beats: number[], next: number, until: number): number[] {
  const out: number[] = [];
  for (let i = Math.max(0, next); i < beats.length && beats[i] < until; i++) out.push(i);
  return out;
}

/** The first beat at or after time t. */
export function firstBeatFrom(beats: number[], t: number): number {
  const i = lastAtOrBefore(beats, t - 1e-6);
  return i + 1;
}

function blip(ctx: AudioContext, when: number, accent: boolean): AudioNode {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.value = accent ? 1760 : 1175;
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(accent ? 0.6 : 0.35, when + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.06);
  return gain;
}

/** Click on the beats while `on` and the song plays. `accents[i]` is true where a bar starts. */
export function useClickTrack(clock: Clock, on: boolean, beats: number[], accents: boolean[]) {
  const ctxRef = useRef<AudioContext | null>(null);
  useEffect(() => {
    if (!on || !beats.length) return;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = (ctxRef.current ??= new Ctx());
    void ctx.resume();
    let next = -1; // the next beat to schedule; -1: find it again
    let last = -1; // the song time at the last tick
    let pending: { node: AudioNode; when: number }[] = [];
    const cancel = () => {
      for (const p of pending) if (p.when > ctx.currentTime) p.node.disconnect();
      pending = [];
    };
    const tick = () => {
      if (!clock.playing) {
        if (next >= 0) cancel();
        next = -1;
        return;
      }
      const now = clock.now();
      const rate = clock.rate || 1;
      // A seek (or a stall) starts again from the beat after where the song is now.
      if (next < 0 || now < last - 0.05 || now > last + 0.5) {
        cancel();
        next = firstBeatFrom(beats, now);
      }
      last = now;
      for (const i of beatsDue(beats, next, now + LOOKAHEAD_S * rate)) {
        const when = ctx.currentTime + (beats[i] - now) / rate;
        if (when >= ctx.currentTime - 0.005) pending.push({ node: blip(ctx, Math.max(when, ctx.currentTime), !!accents[i]), when });
        next = i + 1;
      }
      pending = pending.filter((p) => p.when > ctx.currentTime - 0.1);
    };
    const id = window.setInterval(tick, TICK_MS);
    return () => {
      window.clearInterval(id);
      cancel();
    };
  }, [on, clock, beats, accents]);
  useEffect(() => () => {
    void ctxRef.current?.close();
    ctxRef.current = null;
  }, []);
}
