// Keeping the screen on while a song plays (the Screen Wake Lock API), so a phone or tablet on a
// music stand doesn't dim halfway through a song. Browsers only offer it on HTTPS (or localhost)
// and let go of it whenever the page is hidden (another tab, the phone locked), so it is asked for
// again when the page comes back. Where it isn't offered, or is refused (some phones in low-power
// mode), the screen dims as usual.
import { useEffect, useRef } from "react";

interface Sentinel {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
}
interface Locks {
  request(type: "screen"): Promise<Sentinel>;
}
interface Page {
  readonly visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export class ScreenAwake {
  private wanted = false;
  private held: Sentinel | null = null;
  private asking = false;

  constructor(private locks: Locks, private page: Page) {
    page.addEventListener("visibilitychange", this.update);
  }

  /** Keep the screen on (while the page is shown), or stop keeping it on. */
  set(on: boolean) {
    this.wanted = on;
    this.update();
  }

  close() {
    this.page.removeEventListener("visibilitychange", this.update);
    this.set(false);
  }

  private update = () => {
    if (this.wanted && !this.held && !this.asking && this.page.visibilityState === "visible") {
      this.asking = true;
      this.locks.request("screen").then(
        (s) => {
          this.asking = false;
          if (s.released) return;
          this.held = s;
          s.addEventListener("release", () => {
            if (this.held === s) this.held = null;
          });
          this.update(); // let go at once if it is no longer wanted
        },
        // Refused: the screen dims as usual. Asked again at the next play or when the page is
        // shown again, not in a loop.
        () => {
          this.asking = false;
        },
      );
    } else if (!this.wanted && this.held) {
      const s = this.held;
      this.held = null;
      s.release().catch(() => undefined);
    }
  };
}

/** Keeps the screen on while `on` is true, where the browser allows it. */
export function useScreenAwake(on: boolean) {
  const awake = useRef<ScreenAwake | null>(null);
  useEffect(() => {
    if (!("wakeLock" in navigator) || !navigator.wakeLock) return;
    const a = new ScreenAwake(navigator.wakeLock, document);
    awake.current = a;
    return () => {
      a.close();
      awake.current = null;
    };
  }, []);
  useEffect(() => {
    awake.current?.set(on);
  }, [on]);
}
