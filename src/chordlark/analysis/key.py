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


_PROFILES = np.array([np.roll(p, t) for t in range(12) for p in (MAJOR_PROFILE, MINOR_PROFILE)])


def key_scores(chroma: np.ndarray | None, tones: np.ndarray, roots: np.ndarray) -> np.ndarray:
    """Scores of the 24 keys (index tonic * 2 + mode, major first) for pitch content and chords."""
    scores = np.zeros(24)
    if chroma is not None and float(np.sum(chroma)) > 0:
        scores += CHROMA_WEIGHT * np.array([_corr(np.asarray(chroma, dtype=float), p)
                                            for p in _PROFILES])
    if tones.sum() > 0:
        scores += CHORD_WEIGHT * np.array([_corr(tones, p) for p in _PROFILES])
    root_total = roots.sum()
    if root_total > 0:
        scores += TONIC_CHORD_WEIGHT * (roots.T.reshape(24) / root_total)
    return scores


def _result(scores: np.ndarray) -> KeyResult:
    z = (scores - scores.max()) / SOFTMAX_TEMPERATURE
    p = np.exp(z)
    p /= p.sum()
    best = int(np.argmax(scores))
    mode: theory.Mode = "major" if best % 2 == 0 else "minor"
    return KeyResult(best // 2, mode, round(float(p[best]), 3))


def find_key(chroma: np.ndarray | None, chords: Sequence[tuple[str, float]]) -> KeyResult | None:
    """Score all 24 keys and return the best one with a confidence between 0 and 1.

    ``chroma`` is a 12-vector of pitch-class energy (C first); ``chords`` is (label, duration).
    """
    tones, roots = chord_pitch_histogram(chords)
    has_chroma = chroma is not None and float(np.sum(chroma)) > 0
    if not has_chroma and tones.sum() <= 0:
        return None
    return _result(key_scores(chroma if has_chroma else None, tones, roots))


# ---------------------------------------------------------------------------------------------
# Key changes. The song is cut into units (bars), each unit scored for all keys from its own
# and its neighbours' pitch content and chords, and a Viterbi pass finds the key signature of
# each unit, where every change of signature costs a lot. Only signatures are compared: a verse
# in A minor and a chorus in C major are one key for this purpose (and for spelling). Regions
# shorter than MIN_REGION_UNITS are folded into their neighbours, and each region then gets its
# own key (major or minor) from all of its content.

MIN_UNITS_FOR_CHANGES = 24  # songs shorter than this many bars keep one key
WINDOW_UNITS = 4  # each unit is scored with this many units on either side
MIN_REGION_UNITS = 8
REFINE_UNITS = 2  # a change may move this many bars to the best split
KEY_SWITCH_PENALTY = 24.0
NEIGHBOUR_FACTOR = 3.0
KEY_TEMPERATURE = 0.1


@dataclass(frozen=True)
class KeySpan:
    start: float
    end: float
    key: KeyResult


def _signature(index: int) -> int:
    """Key index (tonic * 2 + mode) → its key signature as the tonic of the relative major."""
    tonic, minor = divmod(index, 2)
    return (tonic + 3) % 12 if minor else tonic


def _unit_features(units, chroma_frames, frame_times, chords):
    n = len(units)
    chroma = np.zeros((n, 12))
    tones = np.zeros((n, 12))
    roots = np.zeros((n, 2, 12))
    if chroma_frames is not None and len(frame_times):
        starts = np.array([u[0] for u in units])
        idx = np.searchsorted(starts, frame_times, side="right") - 1
        ok = (idx >= 0) & (frame_times < units[-1][1])
        np.add.at(chroma, idx[ok], chroma_frames[ok])
    for start, end, label in chords:
        c = theory.parse(label)
        if not c.is_chord:
            continue
        m = 0 if theory.SIMPLE_QUALITY[c.quality] == "maj" else 1
        for u, (us, ue) in enumerate(units):
            overlap = min(end, ue) - max(start, us)
            if overlap > 0:
                for iv in theory.CHORD_TONES[c.quality]:
                    tones[u, (c.root + iv) % 12] += overlap
                roots[u, m, c.root] += overlap
    return chroma, tones, roots


def _fifths_apart(a: int, b: int) -> int:
    """Steps between two key signatures (tonics of major keys) on the circle of fifths."""
    d = ((a - b) * 7) % 12
    return min(d, 12 - d)


def _switch_costs() -> np.ndarray:
    """Cost of a change between key signatures. A change to a neighbouring signature (one sharp
    or flat more or less, such as E to A) needs much more evidence: sections that lean on the
    ♭VII or IV chord look like that, and the two are spelled the same anyway."""
    cost = np.full((12, 12), KEY_SWITCH_PENALTY)
    for a in range(12):
        for b in range(12):
            if a == b:
                cost[a, b] = 0.0
            elif _fifths_apart(a, b) == 1:
                cost[a, b] = KEY_SWITCH_PENALTY * NEIGHBOUR_FACTOR
    return cost


def _viterbi(emit: np.ndarray, cost: np.ndarray) -> np.ndarray:
    n, k = emit.shape
    delta = emit[0].copy()
    back = np.zeros((n, k), dtype=int)
    for t in range(1, n):
        cand = delta[:, None] - cost  # from (rows) → to (columns)
        back[t] = np.argmax(cand, axis=0)
        delta = cand[back[t], np.arange(k)] + emit[t]
    path = np.zeros(n, dtype=int)
    path[-1] = int(np.argmax(delta))
    for t in range(n - 1, 0, -1):
        path[t - 1] = back[t, path[t]]
    return path


def _runs(path: Sequence[int]) -> list[list[int]]:
    """[start, end, value] of each run of equal values."""
    out: list[list[int]] = []
    for i, v in enumerate(path):
        if out and out[-1][2] == v:
            out[-1][1] = i + 1
        else:
            out.append([i, i + 1, int(v)])
    return out


def find_key_regions(
    units: Sequence[tuple[float, float]],
    chroma_frames: np.ndarray | None,
    frame_times: np.ndarray | None,
    chords: Sequence[tuple[float, float, str]],
) -> list[KeySpan]:
    """Regions of the song in different keys, or [] when the song stays in one key.

    ``units`` are (start, end) times of the bars, in order; ``chords`` are (start, end, label).
    """
    n = len(units)
    if n < MIN_UNITS_FOR_CHANGES:
        return []
    times = np.asarray(frame_times if frame_times is not None else [], dtype=float)
    chroma, tones, roots = _unit_features(units, chroma_frames, times, chords)
    # Windowed scores: each unit with its neighbours, nearer ones counting more.
    w = np.array([WINDOW_UNITS + 1 - abs(j) for j in range(-WINDOW_UNITS, WINDOW_UNITS + 1)], float)
    sig = np.full((n, 12), -np.inf)
    for u in range(n):
        lo, hi = max(0, u - WINDOW_UNITS), min(n, u + WINDOW_UNITS + 1)
        ww = w[lo - u + WINDOW_UNITS : hi - u + WINDOW_UNITS]
        s = key_scores((chroma[lo:hi] * ww[:, None]).sum(axis=0),
                       (tones[lo:hi] * ww[:, None]).sum(axis=0),
                       (roots[lo:hi] * ww[:, None, None]).sum(axis=0))
        for k in range(24):
            sig[u, _signature(k)] = max(sig[u, _signature(k)], s[k])
    path = _viterbi(sig / KEY_TEMPERATURE, _switch_costs())
    runs = _runs(path)
    # Fold regions that are too short into the neighbour that explains them better.
    while len(runs) > 1:
        lengths = [r[1] - r[0] for r in runs]
        i = int(np.argmin(lengths))
        if lengths[i] >= MIN_REGION_UNITS:
            break
        a, b = runs[i][0], runs[i][1]
        cands = [j for j in (i - 1, i + 1) if 0 <= j < len(runs)]
        j = max(cands, key=lambda j: sig[a:b, runs[j][2]].sum())
        runs[j][0], runs[j][1] = min(runs[j][0], a), max(runs[j][1], b)
        del runs[i]
        merged: list[list[int]] = []
        for r in runs:
            if merged and merged[-1][2] == r[2]:
                merged[-1][1] = r[1]
            else:
                merged.append(r)
        runs = merged
    if len(runs) == 1:
        return []
    # Each region's key from all of its content; neighbours that end up in the same key
    # signature are joined.
    spans: list[tuple[int, int, KeyResult]] = []
    for a, b, _ in runs:
        k = _result(key_scores(chroma[a:b].sum(axis=0), tones[a:b].sum(axis=0),
                               roots[a:b].sum(axis=0)))
        sg = _signature(k.tonic * 2 + (k.mode == "minor"))
        if spans and _signature(spans[-1][2].tonic * 2 + (spans[-1][2].mode == "minor")) == sg:
            pa, _, _ = spans.pop()
            k = _result(key_scores(chroma[pa:b].sum(axis=0), tones[pa:b].sum(axis=0),
                                   roots[pa:b].sum(axis=0)))
            a = pa
        spans.append((a, b, k))
    if len(spans) == 1:
        return []
    # The windowed scores blur where a change happens: move each change to the bar that best
    # splits its two neighbours, by each bar's own content.
    raw = np.array([key_scores(chroma[u], tones[u], roots[u]) for u in range(n)])
    for i in range(1, len(spans)):
        (a1, b1, k1), (_, b2, k2) = spans[i - 1], spans[i]
        i1, i2 = k1.tonic * 2 + (k1.mode == "minor"), k2.tonic * 2 + (k2.mode == "minor")
        best, best_s = -np.inf, b1
        for split in range(max(a1 + 1, b1 - REFINE_UNITS), min(b2 - 1, b1 + REFINE_UNITS) + 1):
            total = raw[a1:split, i1].sum() + raw[split:b2, i2].sum()
            if total > best + 1e-9:
                best, best_s = total, split
        spans[i - 1] = (a1, best_s, k1)
        spans[i] = (best_s, b2, k2)
    return [KeySpan(units[a][0], units[b - 1][1], k) for a, b, k in spans]
