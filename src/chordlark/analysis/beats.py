"""Beats and downbeats with beat_this (CPJKU, MIT). The madmom DBN is never used."""

from __future__ import annotations

from pathlib import Path

import numpy as np


class BeatTracker:
    def __init__(self, checkpoint: Path):
        from beat_this.inference import Audio2Beats

        # A local path: beat_this loads it with torch.load(weights_only=True), no download.
        self._a2b = Audio2Beats(checkpoint_path=str(checkpoint), device="cpu", dbn=False)

    def track(self, y: np.ndarray, sr: int) -> tuple[list[float], list[float]]:
        beats, downbeats = self._a2b(y, sr)
        b = sorted({round(float(t), 3) for t in beats if t >= 0})
        d = sorted({round(float(t), 3) for t in downbeats if t >= 0})
        return b, d
