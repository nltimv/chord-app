"""Key finding: Krumhansl-Schmuckler on the chroma, weighted by the chords (plan §5.6)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from .. import theory

# Krumhansl & Kessler (1982) key profiles, starting at the tonic.
MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])

CHROMA_WEIGHT = 1.0
CHORD_WEIGHT = 1.0
TONIC_CHORD_WEIGHT = 0.3
SOFTMAX_TEMPERATURE = 0.15


@dataclass(frozen=True)
class KeyResult:
    tonic: int
    mode: theory.Mode
    confidence: float

    @property
    def tonic_name(self) -> str:
        return theory.format_note(self.tonic, self.tonic, self.mode, unicode=False)


def _corr(a: np.ndarray, b: np.ndarray) -> float:
    a = a - a.mean()
    b = b - b.mean()
    den = np.sqrt((a * a).sum() * (b * b).sum())
    return float((a * b).sum() / den) if den > 0 else 0.0


def chord_pitch_histogram(chords: Sequence[tuple[str, float]]) -> tuple[np.ndarray, np.ndarray]:
    """Pitch-class histogram of chord tones, and of chord roots by mode, weighted by duration.

    Returns (tones[12], roots[2, 12]) where roots[0] is major-ish chords, roots[1] minor-ish.
    """
    tones = np.zeros(12)
    roots = np.zeros((2, 12))
    for label, dur in chords:
        c = theory.parse(label)
        if not c.is_chord or dur <= 0:
            continue
        for iv in theory.CHORD_TONES[c.quality]:
            tones[(c.root + iv) % 12] += dur
        m = 0 if theory.SIMPLE_QUALITY[c.quality] == "maj" else 1
        roots[m, c.root] += dur
    return tones, roots


def find_key(chroma: np.ndarray | None, chords: Sequence[tuple[str, float]]) -> KeyResult | None:
    """Score all 24 keys and return the best one with a confidence between 0 and 1.

    ``chroma`` is a 12-vector of pitch-class energy (C first); ``chords`` is (label, duration).
    """
    tones, roots = chord_pitch_histogram(chords)
    has_chroma = chroma is not None and float(np.sum(chroma)) > 0
    if not has_chroma and tones.sum() <= 0:
        return None
    root_total = roots.sum()
    scores = np.zeros(24)
    for tonic in range(12):
        for m, profile in enumerate((MAJOR_PROFILE, MINOR_PROFILE)):
            prof = np.roll(profile, tonic)
            s = 0.0
            if has_chroma:
                s += CHROMA_WEIGHT * _corr(np.asarray(chroma, dtype=float), prof)
            if tones.sum() > 0:
                s += CHORD_WEIGHT * _corr(tones, prof)
            if root_total > 0:
                s += TONIC_CHORD_WEIGHT * roots[m, tonic] / root_total
            scores[tonic * 2 + m] = s
    z = (scores - scores.max()) / SOFTMAX_TEMPERATURE
    p = np.exp(z)
    p /= p.sum()
    best = int(np.argmax(scores))
    mode: theory.Mode = "major" if best % 2 == 0 else "minor"
    return KeyResult(best // 2, mode, round(float(p[best]), 3))
