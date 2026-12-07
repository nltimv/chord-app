"""Repeated sections: pool the chord evidence of a section with its repeats.

A chorus that comes back three times should read the same each time, and the chord model's
mistakes in one of them (a sung note, a fill, a noisy take) are usually not in the others.

Repeats are found from what the chord model hears, folded to the 24 major and minor chords: two
stretches of ``CONTEXT_BARS`` bars, a whole number of bars apart, where the model hears much the
same chords (pitch content alone can't tell A from F♯m: they share two notes). Each beat's chord
probabilities are then averaged with those of the same beat in its repeats, but only where the
pitch content of that beat is alike too, so a chorus that changes one chord keeps it.
"""

from __future__ import annotations

from collections.abc import Sequence
from functools import lru_cache

import numpy as np

from .. import theory

MIN_LAG_BARS = 2  # repeats closer than this are just a steady chord, not a repeated section
CONTEXT_BARS = 4  # how long a stretch must sound alike to count as a repeat
CONTEXT_SIM = 0.8  # how alike (0 to 1) the chords heard over that stretch must be
BEAT_SIM = 0.0  # how alike the two beats' pitch content must be (-1 to 1, against the song's mean)


@lru_cache(maxsize=4)
def _fold(labels: tuple[str, ...]) -> np.ndarray:
    """A (labels, 25) matrix summing chord probabilities into 12 major, 12 minor and no chord."""
    m = np.zeros((len(labels), 25))
    for i, label in enumerate(labels):
        c = theory.parse(label)
        if c.special == "N":
            m[i, 24] = 1.0
        elif c.special is None:
            simple = theory.simplify_chord(c)
            m[i, 2 * c.root + (0 if simple.quality == "maj" else 1)] = 1.0
    return m


def chord_features(probs: np.ndarray, labels: Sequence[str]) -> np.ndarray:
    """Per unit, the square root of the probability of each major or minor chord (and of no
    chord): unit vectors whose dot product says how alike the chords heard are (0 to 1)."""
    folded = np.asarray(probs, dtype=float) @ _fold(tuple(labels))
    total = folded.sum(axis=1, keepdims=True)
    return np.sqrt(np.divide(folded, total, out=np.zeros_like(folded), where=total > 0))


def pitch_features(chroma_frames: np.ndarray, frame_times: np.ndarray, bounds: np.ndarray
                   ) -> np.ndarray:
    """Per unit, its pitch content compared with the song's average (log-compressed, centred and
    scaled to length 1), so that two beats of the same chord are alike and two chords that only
    share the song's common notes are not."""
    n_units = len(bounds) - 1
    idx = np.clip(np.searchsorted(bounds, frame_times, side="right") - 1, 0, n_units - 1)
    sums = np.zeros((n_units, chroma_frames.shape[1]))
    np.add.at(sums, idx, chroma_frames)
    peak = sums.max(axis=1, keepdims=True)
    x = np.log1p(10 * np.divide(sums, peak, out=np.zeros_like(sums), where=peak > 0))
    x -= x.mean(axis=0, keepdims=True)
    norm = np.linalg.norm(x, axis=1, keepdims=True)
    return np.divide(x, norm, out=np.zeros_like(x), where=norm > 1e-9)


def _moving_mean(x: np.ndarray, width: int) -> np.ndarray:
    """Centred moving average; near the ends, over the part of the window that exists."""
    if width <= 1 or len(x) == 0:
        return x.astype(float)
    k = np.ones(width)
    return np.convolve(x, k, mode="same") / np.convolve(np.ones(len(x)), k, mode="same")


def find_repeats(chords: np.ndarray, pitch: np.ndarray, beats_per_bar: int,
                 context_sim: float = CONTEXT_SIM, beat_sim: float = BEAT_SIM,
                 context_bars: int = CONTEXT_BARS) -> list[tuple[np.ndarray, np.ndarray]]:
    """Pairs of units (u, u + lag) at the same place in two repeats, one array pair per lag.

    ``chords`` and ``pitch`` are the units' :func:`chord_features` and :func:`pitch_features`.
    Lags are whole numbers of bars from ``MIN_LAG_BARS`` up.
    """
    n = len(chords)
    width = context_bars * beats_per_bar
    out = []
    for lag in range(MIN_LAG_BARS * beats_per_bar, n - width + 1, beats_per_bar):
        context = _moving_mean(np.einsum("ij,ij->i", chords[:-lag], chords[lag:]), width)
        beat = np.einsum("ij,ij->i", pitch[:-lag], pitch[lag:])
        u = np.flatnonzero((context >= context_sim) & (beat >= beat_sim))
        if len(u):
            out.append((u, u + lag))
    return out


def pool(probs: np.ndarray, labels: Sequence[str], chroma_frames: np.ndarray,
         frame_times: np.ndarray, bounds: np.ndarray, beats_per_bar: int | None,
         **params) -> np.ndarray:
    """Each unit's chord probabilities averaged with those of its repeats (see the module)."""
    pitch = pitch_features(np.asarray(chroma_frames, dtype=float), np.asarray(frame_times), bounds)
    pairs = find_repeats(chord_features(probs, labels), pitch, beats_per_bar or 4, **params)
    if not pairs:
        return probs
    sums = np.asarray(probs, dtype=float).copy()
    counts = np.ones(len(probs))
    for u, v in pairs:
        np.add.at(sums, u, probs[v])
        np.add.at(sums, v, probs[u])
        np.add.at(counts, u, 1.0)
        np.add.at(counts, v, 1.0)
    return sums / counts[:, None]
