// The metronome: a click on every beat as the song plays, higher on the first beat of each bar.
// It follows the beats as they are (found, or fixed by hand), so it is also the quickest way to hear
// whether they are right.
import type { Track, TrackMaker } from "./schedule";

function blip(ctx: AudioContext, out: AudioNode, when: number, accent: boolean): AudioNode {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.value = accent ? 1760 : 1175;
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(accent ? 0.6 : 0.35, when + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(gain).connect(out);
  osc.start(when);
  osc.stop(when + 0.06);
  return gain;
}

/** Clicks on `beats`; `accents[i]` is true where a bar starts. */
export function metronome(beats: number[], accents: boolean[]): TrackMaker {
  return (ctx, out): Track => {
    let pending: { node: AudioNode; when: number }[] = [];
    return {
      times: beats,
      play(i, when) {
        // A click that's late (the page was busy) is worse than none.
        if (when < ctx.currentTime - 0.01) return;
        pending.push({ node: blip(ctx, out, Math.max(when, ctx.currentTime), !!accents[i]), when });
        pending = pending.filter((p) => p.when > ctx.currentTime - 0.1);
      },
      start() {},
      stop(when) {
        for (const p of pending) if (p.when > when) p.node.disconnect();
        pending = [];
      },
    };
  };
}
