// Starting an analysis (Fast or Standard, with an estimate) and following its progress.
import { useEffect, useRef, useState } from "react";
import { api, followAnalysis } from "../lib/api";
import { formatEstimate } from "../lib/format";
import type { Analysis, Quality, SongDetail } from "../lib/types";
import { Banner, ProgressBar, Segmented, Spinner } from "./ui";

const QUALITY_TEXT: Record<Quality, string> = {
  fast: "Quicker. Good for a first look.",
  standard: "Takes a little longer and finds the beat more reliably.",
};

export function FindChords({ song, onStarted, again = false }: {
  song: SongDetail; onStarted: (a: Analysis) => void; again?: boolean;
}) {
  const [quality, setQuality] = useState<Quality>("standard");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = song.analyses[0];

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      onStarted(await api.startAnalysis(song.id, quality));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="find-chords">
      {!again && latest?.state === "failed" && <Banner tone="error">{latest.error ?? "Finding the chords failed."}</Banner>}
      <Segmented<Quality> label="Quality" value={quality} onChange={setQuality}
        options={[{ value: "fast", label: "Fast" }, { value: "standard", label: "Standard" }]} />
      <p className="text-sm text-stone-600 dark:text-stone-300">
        {QUALITY_TEXT[quality]} This song takes {formatEstimate(song.estimates?.[quality] ?? 30)}.
      </p>
      <button className="btn-primary" onClick={start} disabled={busy}>
        {busy && <Spinner />} {again ? "Find chords again" : "Find chords"}
      </button>
      {again && (
        <p className="text-xs text-stone-500">Your edited chords are kept. Use "Back to detected" afterwards to see the new ones.</p>
      )}
      {error && <Banner tone="error">{error}</Banner>}
    </div>
  );
}

export function AnalysisProgress({ analysis, onFinished }: {
  analysis: Analysis; onFinished: (state: "done" | "failed" | "cancelled", error?: string) => void;
}) {
  const [text, setText] = useState(analysis.stage_text ?? "Waiting to start");
  const [progress, setProgress] = useState(analysis.progress);
  const [queue, setQueue] = useState(analysis.queue_position);
  const [cancelling, setCancelling] = useState(false);
  const finished = useRef(false);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  useEffect(() => {
    finished.current = false;
    const finish = (state: "done" | "failed" | "cancelled", error?: string) => {
      if (finished.current) return;
      finished.current = true;
      onFinishedRef.current(state, error);
    };
    const stop = followAnalysis(analysis.id, (e) => {
      if (e.event === "stage") {
        if (e.text) setText(e.text);
        if (typeof e.progress === "number") setProgress(e.progress);
        setQueue(e.queue_position ?? null);
      } else finish(e.event, e.error);
    });
    // A slow safety net in case the event stream drops.
    const poll = setInterval(async () => {
      try {
        const a = await api.getAnalysis(analysis.id);
        if (a.state === "done" || a.state === "failed" || a.state === "cancelled") finish(a.state, a.error ?? undefined);
        else {
          setQueue(a.queue_position);
          if (a.state === "running") setProgress((p) => Math.max(p, a.progress));
        }
      } catch {
        /* try again next time */
      }
    }, 10000);
    return () => {
      stop();
      clearInterval(poll);
    };
  }, [analysis.id]);

  const cancel = async () => {
    setCancelling(true);
    try {
      await api.cancelAnalysis(analysis.id);
    } catch {
      setCancelling(false);
    }
  };

  const waiting = queue !== null && queue !== undefined && queue > 0;
  const remaining = analysis.estimate_s ? Math.max(0, analysis.estimate_s * (1 - progress)) : null;
  return (
    <div className="space-y-2" data-testid="analysis-progress">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="flex items-center gap-2 font-medium">
          <Spinner className="h-4 w-4 text-lark-600" />
          {waiting ? `Waiting for ${queue} other ${queue === 1 ? "song" : "songs"} to finish` : text}
        </span>
        <button className="btn-quiet px-2 py-1" onClick={cancel} disabled={cancelling}>
          {cancelling ? "Cancelling…" : "Cancel"}
        </button>
      </div>
      <ProgressBar value={progress} label="Progress" />
      {!waiting && remaining !== null && progress > 0.02 && (
        <p className="text-xs text-stone-500">{capitalize(formatEstimate(remaining))} left</p>
      )}
    </div>
  );
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
