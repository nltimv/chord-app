"""Turn frame-wise chord probabilities and beats into a beat-synchronous chord sheet (plan §5.5).

All plain code, no models: unit-tested in tests/test_grid.py.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence

import numpy as np

from ..sheet import ChordSegment

DEFAULT_PERIOD_S = 0.5
SWITCH_PENALTY = 0.7  # log-probability cost of changing chord between two beats
MIN_ALT_PROB = 0.02
N_ALTS = 3


def estimate_tempo(beats: Sequence[float]) -> float | None:
    """Tempo = 60 / beat interval.

    The interval is the mean of the intervals within 15% of the median: the median alone is
    quantised by the beat tracker's 20 ms frames, the mean of the inliers is not.
    """
    if len(beats) < 2:
        return None
    iv = np.diff(np.asarray(beats, dtype=float))
    med = float(np.median(iv))
    if med <= 0:
        return None
    inliers = iv[np.abs(iv - med) <= 0.15 * med]
    period = float(inliers.mean()) if inliers.size else med
    return round(60.0 / period, 1)


def snap_to_beats(beats: Sequence[float], times: Sequence[float]) -> list[int]:
    """Index of the nearest beat for each time (duplicates removed, sorted)."""
    if not beats:
        return []
    b = np.asarray(beats)
    out = set()
    for t in times:
        i = int(np.searchsorted(b, t))
        cands = [j for j in (i - 1, i) if 0 <= j < len(b)]
        out.add(min(cands, key=lambda j: abs(b[j] - t)))
    return sorted(out)


def estimate_meter(n_beats: int, downbeat_idx: Sequence[int]) -> int | None:
    """Beats per bar: the most common count between downbeats, if it is 3 or 4.

    For other meters (or no clear answer) return None: the UI then shows beats without bar lines.
    """
    if n_beats < 2 or len(downbeat_idx) < 3:
        return None
    gaps = np.diff(downbeat_idx)
    counts = Counter(int(g) for g in gaps)
    gap, n = counts.most_common(1)[0]
    if gap in (3, 4) and n >= 0.5 * len(gaps):
        return gap
    return None


def regularize_downbeats(n_beats: int, downbeat_idx: Sequence[int], bpb: int | None) -> list[int]:
    """Bar lines every ``bpb`` beats, following the detected downbeats' phase.

    Missed downbeats are filled in, stray ones ignored, and the phase follows the detections
    when they consistently move (a 2-beat bar inside a 4/4 song, say). The first phase is extended
    back to the start, so beats before the first bar line form a pickup.
    """
    if not bpb or not downbeat_idx or n_beats <= 0:
        return []
    d = list(downbeat_idx)
    phases = [x % bpb for x in d]
    smooth = []
    for i in range(len(phases)):
        window = phases[max(0, i - 3) : i + 4]
        counts = Counter(window)
        best = max(counts.values())
        # Ties: prefer the detection's own phase, then the previous smoothed phase.
        if counts[phases[i]] == best:
            smooth.append(phases[i])
        elif smooth and counts[smooth[-1]] == best:
            smooth.append(smooth[-1])
        else:
            smooth.append(counts.most_common(1)[0][0])
    # Regions of constant phase: (start beat index, phase).
    regions: list[tuple[int, int]] = [(0, smooth[0])]
    for i in range(1, len(d)):
        if smooth[i] != regions[-1][1]:
            # Start the new region at the first detection that has the new phase.
            j = i
            while j < len(d) and phases[j] != smooth[i]:
                j += 1
            start = d[j] if j < len(d) else d[i]
            if start > regions[-1][0]:
                regions.append((start, smooth[i]))
    lines: list[int] = []
    for k, (start, phase) in enumerate(regions):
        end = regions[k + 1][0] if k + 1 < len(regions) else n_beats
        if k == 0:
            first = phase
        else:
            if lines and start - lines[-1] < 2:
                lines.pop()  # avoid a one-beat bar where the phase changes
            first = start
        lines.extend(range(first, end, bpb))
    return sorted(x for x in set(lines) if 0 <= x < n_beats)


def unit_boundaries(beats: Sequence[float], duration: float) -> np.ndarray:
    """Boundaries of the beat units used for chord voting, covering [0, duration].

    Beats are extended before the first and after the last beat at the median beat period, so
    an intro without a detected beat still gets beat-sized units.
    """
    b = [t for t in beats if 0 < t < duration]
    period = float(np.median(np.diff(b))) if len(b) >= 2 else DEFAULT_PERIOD_S
    period = max(period, 0.1)
    if not b:
        b = [period]
    pre = []
    t = b[0] - period
    while t > 0.25 * period:
        pre.append(t)
        t -= period
    post = []
    t = b[-1] + period
    while t < duration - 0.25 * period:
        post.append(t)
        t += period
    inner = sorted(pre) + list(b) + post
    inner = [x for x in inner if 0 < x < duration]
    return np.array([0.0, *inner, duration])


def unit_probs(frame_probs: np.ndarray, frame_times: np.ndarray, bounds: np.ndarray) -> np.ndarray:
    """Average the frame probabilities inside each unit (a soft majority vote)."""
    n_units = len(bounds) - 1
    k = frame_probs.shape[1]
    idx = np.searchsorted(bounds, frame_times, side="right") - 1
    idx = np.clip(idx, 0, n_units - 1)
    sums = np.zeros((n_units, k), dtype=np.float64)
    np.add.at(sums, idx, frame_probs)
    counts = np.bincount(idx, minlength=n_units).astype(np.float64)
    out = np.empty_like(sums)
    has = counts > 0
    out[has] = sums[has] / counts[has, None]
    if (~has).any():
        # Units shorter than a frame: use the frame nearest to the unit's middle.
        mids = (bounds[:-1] + bounds[1:]) / 2
        for u in np.flatnonzero(~has):
            f = int(np.argmin(np.abs(frame_times - mids[u])))
            out[u] = frame_probs[f]
    out /= np.maximum(out.sum(axis=1, keepdims=True), 1e-12)
    return out


def viterbi(log_probs: np.ndarray, switch_penalty: float = SWITCH_PENALTY) -> np.ndarray:
    """Most likely label path where every change of label costs ``switch_penalty``."""
    n, k = log_probs.shape
    if n == 0:
        return np.zeros(0, dtype=int)
    delta = log_probs[0].copy()
    back = np.zeros((n, k), dtype=np.int32)
    ar = np.arange(k)
    for t in range(1, n):
        best = int(np.argmax(delta))
        switch = delta[best] - switch_penalty
        stay = delta >= switch
        back[t] = np.where(stay, ar, best)
        delta = np.where(stay, delta, switch) + log_probs[t]
    path = np.zeros(n, dtype=int)
    path[-1] = int(np.argmax(delta))
    for t in range(n - 1, 0, -1):
        path[t - 1] = back[t, path[t]]
    return path


def segments(
    probs: np.ndarray,
    bounds: np.ndarray,
    labels: Sequence[str],
    switch_penalty: float = SWITCH_PENALTY,
) -> list[ChordSegment]:
    """Smooth unit probabilities into chord segments with confidences and alternatives."""
    log_probs = np.log(np.maximum(probs, 1e-9))
    path = viterbi(log_probs, switch_penalty)
    widths = np.diff(bounds)
    out: list[ChordSegment] = []
    i = 0
    n = len(path)
    while i < n:
        j = i
        while j + 1 < n and path[j + 1] == path[i]:
            j += 1
        w = widths[i : j + 1]
        mean = (probs[i : j + 1] * w[:, None]).sum(axis=0) / max(w.sum(), 1e-9)
        lab = int(path[i])
        order = np.argsort(-mean)
        alts = [
            (labels[int(a)], round(float(mean[a]), 3))
            for a in order
            if int(a) != lab and mean[a] >= MIN_ALT_PROB
        ][:N_ALTS]
        out.append(
            ChordSegment(
                start=round(float(bounds[i]), 3),
                end=round(float(bounds[j + 1]), 3),
                label=labels[lab],
                confidence=round(float(min(max(mean[lab], 0.0), 1.0)), 3),
                alts=alts,
            )
        )
        i = j + 1
    # Rounding can make a segment empty at the edges; drop those.
    return [s for s in out if s.end > s.start]
