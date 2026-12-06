import { afterEach, describe, expect, it, vi } from "vitest";
import { Clock } from "./clock";

// A media element whose currentTime only moves in steps, as browsers report it.
class FakeMedia {
  currentTime = 0;
  paused = true;
  ended = false;
  playbackRate = 1;
  duration = 120;
  private handlers = new Map<string, Set<() => void>>();
  addEventListener(e: string, f: () => void) {
    if (!this.handlers.has(e)) this.handlers.set(e, new Set());
    this.handlers.get(e)!.add(f);
  }
  removeEventListener(e: string, f: () => void) { this.handlers.get(e)?.delete(f); }
  fire(e: string) { for (const f of this.handlers.get(e) ?? []) f(); }
}

let now = 0;
afterEach(() => vi.restoreAllMocks());

function setup() {
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  const el = new FakeMedia();
  const clock = new Clock();
  clock.attach(el as unknown as HTMLMediaElement);
  return { el, clock };
}

/** Play for `seconds`, the element updating every `step` s, the clock read at 60 frames/s. */
function play(el: FakeMedia, clock: Clock, seconds: number, step: number, lag = 0) {
  const times: number[] = [];
  const start = now;
  for (let f = 1; f <= seconds * 60; f++) {
    now = start + (f * 1000) / 60;
    const truth = (now - start) / 1000;
    el.currentTime = Math.max(0, Math.floor((truth - lag) / step) * step);
    el.fire("timeupdate"); // stands in for the animation-frame read
    times.push(clock.time);
  }
  return times;
}

describe("clock", () => {
  it("moves smoothly while the element's time moves in steps", () => {
    const { el, clock } = setup();
    el.paused = false;
    el.fire("play");
    const times = play(el, clock, 4, 0.25); // only four readings a second
    const steps = times.slice(1).map((t, i) => t - times[i]);
    const late = steps.slice(60); // after the first second
    for (const d of late) {
      expect(d).toBeGreaterThanOrEqual(0); // never backwards
      expect(d).toBeLessThan(2.5 / 60); // no jumps
    }
    // and stays close to the music: within one reading of the true time
    expect(Math.abs(times[times.length - 1] - 4)).toBeLessThan(0.25);
  });

  it("follows a seek at once, and stops with the element", () => {
    const { el, clock } = setup();
    el.paused = false;
    el.fire("play");
    play(el, clock, 1, 0.02);
    el.currentTime = 60;
    el.fire("timeupdate");
    expect(clock.time).toBe(60);
    clock.seek(10);
    expect(clock.time).toBe(10);
    el.paused = true;
    el.currentTime = 10.5;
    el.fire("pause");
    expect(clock.time).toBe(10.5);
    expect(clock.playing).toBe(false);
  });
});
