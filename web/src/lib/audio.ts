// The sound mixer: one Web Audio context for the page, with a volume for each part. The song's
// <audio> or <video> element is played through it (so its volume can be set on every device,
// iPhones included, and a quiet song can be turned up for auto volume), and the chords and the
// metronome are played into it.
//
// Browsers only let a page make sound after a click or a key press, so the context starts on the
// first one that plays the song (`wake`). Until then the element plays on its own; where Web Audio
// isn't available, its volume is set directly (it can then only be turned down).
import type { Part } from "./sound";

type Ctor = typeof AudioContext;

const SMOOTH_S = 0.03; // volume changes glide over about this long, so they don't click

export class Mixer {
  ctx: AudioContext | null = null;
  private buses: Record<Part, GainNode> | null = null;
  private gains: Record<Part, number> = { song: 1, chords: 0, metronome: 0 };
  private el: HTMLMediaElement | null = null;
  private sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
  private routed: MediaElementAudioSourceNode | null = null;
  private failed = false; // Web Audio isn't there, or wouldn't take the element

  /** The element the song plays in (null when it goes away). */
  attach(el: HTMLMediaElement | null) {
    if (this.el === el) return;
    this.routed?.disconnect();
    this.routed = null;
    if (this.el) this.el.removeEventListener("play", this.onPlay);
    this.el = el;
    if (!el) return;
    el.addEventListener("play", this.onPlay);
    if (this.ctx) this.route();
    else this.applyFallback();
  }

  /** Start sound (call it from the click or key press that plays the song). */
  wake() {
    if (this.failed) return;
    if (!this.ctx) {
      const Ctx: Ctor | undefined = window.AudioContext ??
        (window as unknown as { webkitAudioContext?: Ctor }).webkitAudioContext;
      if (!Ctx) {
        this.failed = true;
        return;
      }
      try {
        // iPhones: play even with the ring switch on silent, as the song itself does.
        const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
        if (session) session.type = "playback";
        this.ctx = new Ctx({ latencyHint: "playback" });
      } catch {
        this.failed = true;
        return;
      }
      const ctx = this.ctx;
      const bus = (part: Part) => {
        const g = ctx.createGain();
        g.gain.value = this.gains[part];
        return g;
      };
      this.buses = { song: bus("song"), chords: bus("chords"), metronome: bus("metronome") };
      this.buses.song.connect(ctx.destination);
      this.buses.metronome.connect(ctx.destination);
      // The chords a little mellower: no harsh edges from the synth.
      const soft = ctx.createBiquadFilter();
      soft.type = "lowpass";
      soft.frequency.value = 3200;
      this.buses.chords.connect(soft).connect(ctx.destination);
    }
    if (this.ctx.state !== "running") void this.ctx.resume().catch(() => undefined);
    this.route();
  }

  /** Where a part plays into (null before the first `wake`). */
  bus(part: Part): GainNode | null {
    return this.buses?.[part] ?? null;
  }

  /** A part's volume (a gain, 1 = as it is; the song's may be above 1). */
  set(part: Part, gain: number) {
    this.gains[part] = gain;
    const g = this.buses?.[part];
    if (g && this.ctx) g.gain.setTargetAtTime(gain, this.ctx.currentTime, SMOOTH_S);
    if (part === "song") this.applyFallback();
  }

  /** The song's element through the mixer, once (an element can only be taken in once). */
  private route() {
    const el = this.el;
    if (!el || !this.ctx || !this.buses || this.routed) return;
    try {
      let src = this.sources.get(el);
      if (!src) {
        src = this.ctx.createMediaElementSource(el);
        this.sources.set(el, src);
      }
      src.connect(this.buses.song);
      this.routed = src;
      el.volume = 1;
    } catch {
      this.applyFallback();
    }
  }

  /** Without Web Audio, the element's own volume (at most 1). */
  private applyFallback() {
    if (this.el && !this.routed) this.el.volume = Math.max(0, Math.min(1, this.gains.song));
  }

  /** A context put to sleep (a phone call, the app in the background) wakes when the song plays. */
  private onPlay = () => {
    if (this.ctx && this.ctx.state !== "running") void this.ctx.resume().catch(() => undefined);
  };
}

/** The page's mixer. */
export const mixer = new Mixer();
