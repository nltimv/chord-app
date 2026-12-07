"""Accuracy check with mir_eval (dev only): ``chordlark eval DIR``.

DIR holds audio files with .lab annotations of the same name (``song.mp3`` + ``song.lab``).
Reports duration-weighted maj/min, MIREX, root and sevenths scores.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path
from typing import TextIO

AUDIO_EXT = {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".opus", ".webm", ".mp4"}
METRICS = ("majmin", "mirex", "root", "sevenths")


def score_sheet(sheet, ref_lab: Path) -> tuple[dict[str, float], float]:
    import mir_eval
    import numpy as np

    ref_iv, ref_labels = mir_eval.io.load_labeled_intervals(str(ref_lab))
    est_iv = np.array([[c.start, c.end] for c in sheet.chords])
    est_labels = [c.label for c in sheet.chords]
    est_iv, est_labels = mir_eval.util.adjust_intervals(
        est_iv, est_labels, ref_iv.min(), ref_iv.max(), mir_eval.chord.NO_CHORD,
        mir_eval.chord.NO_CHORD,
    )
    iv, ref, est = mir_eval.util.merge_labeled_intervals(ref_iv, ref_labels, est_iv, est_labels)
    durations = mir_eval.util.intervals_to_durations(iv)
    out = {}
    for m in METRICS:
        comp = getattr(mir_eval.chord, m)(ref, est)
        out[m] = float(mir_eval.chord.weighted_accuracy(comp, durations))
    return out, float(durations.sum())


def evaluate_dir(directory: Path, quality: str = "standard", out: TextIO = sys.stderr) -> dict:
    from .analysis.base import Quality
    from .analysis.mock import get_analyzer
    from .config import Settings

    settings = Settings.from_env()
    analyzer = get_analyzer(settings.analyzer, settings.models_dir, settings.analysis_threads)
    songs = []
    totals = {m: 0.0 for m in METRICS}
    total_dur = 0.0
    for audio in sorted(directory.iterdir()):
        if audio.suffix.lower() not in AUDIO_EXT:
            continue
        lab = audio.with_suffix(".lab")
        if not lab.is_file():
            continue
        t0 = time.perf_counter()
        sheet = analyzer.analyze(audio, Quality(quality), lambda s, p: None, lambda: False)
        secs = time.perf_counter() - t0
        scores, dur = score_sheet(sheet, lab)
        for m in METRICS:
            totals[m] += scores[m] * dur
        total_dur += dur
        songs.append({"file": audio.name, "seconds": round(secs, 2), "tempo": sheet.tempo_bpm,
                      **{m: round(v, 4) for m, v in scores.items()}})
        print(f"{audio.name}: " + ", ".join(f"{m} {v:.3f}" for m, v in scores.items()), file=out)
    overall = {m: round(totals[m] / total_dur, 4) if total_dur else None for m in METRICS}
    return {"quality": quality, "songs": songs, "overall": overall}
