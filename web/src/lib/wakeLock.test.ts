import { describe, expect, it } from "vitest";
import { ScreenAwake } from "./wakeLock";

class FakeSentinel {
  released = false;
  private listeners: (() => void)[] = [];
  constructor(private locks: FakeLocks) {}
  addEventListener(_type: "release", f: () => void) { this.listeners.push(f); }
  async release() {
    if (this.released) return;
    this.released = true;
    this.locks.held--;
    for (const f of this.listeners) f();
  }
}

// The browser's side: how many locks are held, and the requests not answered yet.
class FakeLocks {
  held = 0;
  requests = 0;
  sentinels: FakeSentinel[] = [];
  refuse = false;
  private pending: (() => void)[] = [];
  request(_type: "screen") {
    this.requests++;
    return new Promise<FakeSentinel>((resolve, reject) => {
      this.pending.push(() => {
        if (this.refuse) return reject(new DOMException("Low battery", "NotAllowedError"));
        const s = new FakeSentinel(this);
        this.held++;
        this.sentinels.push(s);
        resolve(s);
      });
    });
  }
  /** Answer the requests, and let the promise callbacks run. */
  async answer() {
    for (const f of this.pending.splice(0)) f();
    await new Promise((r) => setTimeout(r, 0));
  }
}

class FakePage {
  visibilityState = "visible";
  listeners = new Set<() => void>();
  addEventListener(_type: "visibilitychange", f: () => void) { this.listeners.add(f); }
  removeEventListener(_type: "visibilitychange", f: () => void) { this.listeners.delete(f); }
  show(visible: boolean) {
    this.visibilityState = visible ? "visible" : "hidden";
    for (const f of this.listeners) f();
  }
}

function setup() {
  const locks = new FakeLocks();
  const page = new FakePage();
  return { locks, page, awake: new ScreenAwake(locks, page) };
}

describe("ScreenAwake", () => {
  it("keeps the screen on while playing and lets go at pause", async () => {
    const { locks, awake } = setup();
    expect(locks.requests).toBe(0);
    awake.set(true);
    await locks.answer();
    expect(locks.held).toBe(1);
    awake.set(true); // still playing: no second lock
    await locks.answer();
    expect(locks.requests).toBe(1);
    awake.set(false);
    expect(locks.held).toBe(0);
  });

  it("asks again when the page comes back after the browser let go", async () => {
    const { locks, page, awake } = setup();
    awake.set(true);
    await locks.answer();
    // Hiding the page: the browser releases the lock on its own.
    page.show(false);
    await locks.sentinels[0].release();
    expect(locks.held).toBe(0);
    expect(locks.requests).toBe(1); // nothing asked while hidden
    page.show(true);
    await locks.answer();
    expect(locks.held).toBe(1);
    expect(locks.requests).toBe(2);
  });

  it("waits for the page to be shown before asking", async () => {
    const { locks, page, awake } = setup();
    page.show(false);
    awake.set(true);
    expect(locks.requests).toBe(0);
    page.show(true);
    await locks.answer();
    expect(locks.held).toBe(1);
  });

  it("does not ask when the page comes back after a pause", async () => {
    const { locks, page, awake } = setup();
    awake.set(true);
    await locks.answer();
    awake.set(false);
    page.show(false);
    page.show(true);
    expect(locks.requests).toBe(1);
    expect(locks.held).toBe(0);
  });

  it("lets go at once of a lock granted after the pause", async () => {
    const { locks, awake } = setup();
    awake.set(true);
    awake.set(false); // paused before the browser answered
    await locks.answer();
    expect(locks.held).toBe(0);
  });

  it("takes a refusal quietly and asks again at the next play", async () => {
    const { locks, awake } = setup();
    locks.refuse = true;
    awake.set(true);
    await locks.answer();
    expect(locks.held).toBe(0);
    expect(locks.requests).toBe(1); // no retrying in a loop
    awake.set(false);
    locks.refuse = false;
    awake.set(true);
    await locks.answer();
    expect(locks.held).toBe(1);
  });

  it("lets go and stops listening when closed", async () => {
    const { locks, page, awake } = setup();
    awake.set(true);
    await locks.answer();
    awake.close();
    expect(locks.held).toBe(0);
    expect(page.listeners.size).toBe(0);
  });
});
