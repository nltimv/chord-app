// The playback clock. The media element is the source of truth; while it plays, the time is read
// every animation frame. Components subscribe with a selector (useClock) and re-render only when
// the value they select changes, so the grid doesn't re-render 60 times a second.
//
// Browsers update a media element's currentTime in steps (per audio buffer or video frame, in
// some browsers only a few times a second), so while playing, the clock runs on its own from the
// last reading and is steered gently towards each new one. Moving things by this time is smooth;
// a jump of more than SNAP_S (a seek, a stall) is followed at once.
import { useSyncExternalStore } from "react";

const SNAP_S = 0.25;
const STEER = 0.2; // share of the difference to a new reading taken up at once

export class Clock {
  time = 0;
  playing = false;
  duration = 0;
  rate = 1;
  private el: HTMLMediaElement | null = null;
  private listeners = new Set<() => void>();
  private frame = 0;
  private detach: (() => void) | null = null;
  private lastMedia = -1; // the element's currentTime at the last reading
  private anchorTime = 0; // clock time at anchorAt (performance.now(), ms)
  private anchorAt = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  private emit() {
    for (const l of this.listeners) l();
  }

  private read = () => {
    if (!this.el) return;
    const now = performance.now();
    const media = this.el.currentTime;
    const playing = !this.el.paused && !this.el.ended;
    const rate = this.el.playbackRate;
    if (playing && this.playing) {
      const predicted = this.anchorTime + ((now - this.anchorAt) / 1000) * this.rate;
      let next = predicted;
      if (media !== this.lastMedia) {
        const err = media - predicted;
        next = Math.abs(err) > SNAP_S ? media : predicted + err * STEER;
      }
      this.anchorTime = next;
      this.anchorAt = now;
      // Never step back by a hair while playing; a real jump back snaps above.
      this.time = next < this.time && this.time - next < SNAP_S ? this.time : next;
    } else {
      this.anchorTime = media;
      this.anchorAt = now;
      this.time = media;
    }
    this.lastMedia = media;
    this.playing = playing;
    this.rate = rate;
    if (Number.isFinite(this.el.duration)) this.duration = this.el.duration;
    this.emit();
  };

  private loop = () => {
    this.read();
    this.frame = this.playing ? requestAnimationFrame(this.loop) : 0;
  };

  attach(el: HTMLMediaElement | null) {
    this.detach?.();
    this.detach = null;
    this.el = el;
    if (!el) return;
    const onPlay = () => {
      this.read();
      if (!this.frame) this.frame = requestAnimationFrame(this.loop);
    };
    const events = ["pause", "ended", "seeked", "seeking", "timeupdate", "loadedmetadata",
      "durationchange", "ratechange"] as const;
    el.addEventListener("play", onPlay);
    el.addEventListener("playing", onPlay);
    for (const e of events) el.addEventListener(e, this.read);
    this.detach = () => {
      el.removeEventListener("play", onPlay);
      el.removeEventListener("playing", onPlay);
      for (const e of events) el.removeEventListener(e, this.read);
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    };
    this.read();
  }

  /** The time right now: between readings while playing, worked out from the last one. */
  now(): number {
    return this.playing ? this.anchorTime + ((performance.now() - this.anchorAt) / 1000) * this.rate : this.time;
  }

  seek(t: number) {
    if (!this.el) return;
    const d = Number.isFinite(this.el.duration) ? this.el.duration : this.duration;
    const to = Math.max(0, d ? Math.min(t, d - 0.01) : t);
    this.el.currentTime = to;
    this.time = to;
    this.anchorTime = to;
    this.anchorAt = performance.now();
    this.emit();
  }

  /** Called first when the page plays the song (inside the click or key press that does). */
  beforePlay: (() => void) | null = null;

  play() {
    this.beforePlay?.();
    this.el?.play().catch(() => undefined);
  }

  pause() {
    this.el?.pause();
  }

  toggle() {
    if (!this.el) return;
    if (this.el.paused || this.el.ended) this.play();
    else this.pause();
  }

  setRate(r: number) {
    if (!this.el) return;
    this.el.playbackRate = r;
    // Keep the pitch when slowing down (the default in current browsers; set it to be sure).
    (this.el as HTMLMediaElement & { preservesPitch?: boolean }).preservesPitch = true;
  }
}

export function useClock<T>(clock: Clock, select: (c: Clock) => T): T {
  return useSyncExternalStore(clock.subscribe, () => select(clock));
}
