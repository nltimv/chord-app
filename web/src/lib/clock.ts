// The playback clock. The media element is the source of truth; while it plays, the time is read
// every animation frame. Components subscribe with a selector (useClock) and re-render only when
// the value they select changes, so the grid doesn't re-render 60 times a second.
import { useSyncExternalStore } from "react";

export class Clock {
  time = 0;
  playing = false;
  duration = 0;
  rate = 1;
  private el: HTMLMediaElement | null = null;
  private listeners = new Set<() => void>();
  private frame = 0;
  private detach: (() => void) | null = null;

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
    this.time = this.el.currentTime;
    this.playing = !this.el.paused && !this.el.ended;
    if (Number.isFinite(this.el.duration)) this.duration = this.el.duration;
    this.rate = this.el.playbackRate;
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

  seek(t: number) {
    if (!this.el) return;
    const d = Number.isFinite(this.el.duration) ? this.el.duration : this.duration;
    const to = Math.max(0, d ? Math.min(t, d - 0.01) : t);
    this.el.currentTime = to;
    this.time = to;
    this.emit();
  }

  play() {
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
