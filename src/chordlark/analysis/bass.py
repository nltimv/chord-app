"""Bass notes: which chords are played over another note than their root (G/B, Am/G).

The chord model hears which notes sound, not which one is lowest, so Am and Am/G come out the
same. Here the low end of the spectrum is folded into a "bass chroma" (how much of each pitch
class sounds in the bass register), averaged per beat, and a chord gets a bass note only when
that note clearly dominates: it must have BASS_SHARE of the bass energy and BASS_RATIO times as
much as the root. Inside a chord the bass may change (Am, then Am/G with the same chord on top);
a new bass then has to last at least a bar, so walking bass lines and root–fifth patterns don't
turn into slash chords.

Measured on generated songs in docs/phase0.md: it errs on the side of leaving the bass out.
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np

from .. import theory
from ..sheet import ChordSegment

# The bass register in MIDI notes: full weight from FULL_FROM to FULL_TO, fading to nothing at
# ZERO_AT. The lowest octave counts less (LOWEST_WEIGHT): short low notes smear across several
# semitones there, and their octave above says the same thing more precisely.
LOWEST = 24  # C1, the CQT's first bin
FULL_FROM = 36  # C2
FULL_TO = 40  # E2
ZERO_AT = 57  # A3
LOWEST_WEIGHT = 0.25

BASS_SHARE = 0.35
BASS_RATIO = 2.5
SWITCH_PENALTY = 2.0  # log-probability cost of a bass change inside a chord
FLOOR = 0.05
EXTRA_INTERVALS = (10, 11)  # a seventh in the bass is allowed for any chord (C/B♭, C/B)


def bass_weights(n_semitones: int) -> np.ndarray:
    m = LOWEST + np.arange(n_semitones)
    w = np.clip((ZERO_AT - m) / (ZERO_AT - FULL_TO), 0.0, 1.0)
    ramp = LOWEST_WEIGHT + (1 - LOWEST_WEIGHT) * (m - LOWEST) / (FULL_FROM - LOWEST)
    return np.where(m < FULL_FROM, ramp, w)


def bass_frames_from_cqt(log_cqt: np.ndarray) -> np.ndarray:
    """Weighted bass-register energy per pitch class and frame, shape (frames, 12).

    ``log_cqt`` is BTC's input: 144 bins from C1, two per semitone.
    """
    power = np.exp(log_cqt.astype(np.float64)) ** 2
    pad = np.pad(power, ((0, 0), (1, 1)))
    # Each semitone with half of the quarter-tone bins on either side.
    semis = pad[:, 1:-1:2] + 0.5 * (pad[:, 0:-2:2] + pad[:, 2::2])
    e = semis * bass_weights(semis.shape[1])
    out = np.zeros((e.shape[0], 12))
    for pc in range(12):
        out[:, pc] = e[:, pc::12].sum(axis=1)
    return out


def unit_bass(bass_frames: np.ndarray, frame_times: np.ndarray, bounds: Sequence[float]
              ) -> np.ndarray:
    """Bass evidence per unit (beat), shape (units, 12): frame shares weighted by loudness."""
    n = len(bounds) - 1
    out = np.zeros((max(n, 0), 12))
    if n <= 0 or not len(bass_frames):
        return out
    total = bass_frames.sum(axis=1)
    share = bass_frames / np.maximum(total[:, None], 1e-12)
    weight = np.sqrt(np.maximum(total, 0.0))
    idx = np.searchsorted(np.asarray(bounds), frame_times, side="right") - 1
    ok = (idx >= 0) & (idx < n)
    np.add.at(out, idx[ok], share[ok] * weight[ok, None])
    return out


def _allowed(root: int, quality: str) -> list[int]:
    ivs = sorted((set(theory.CHORD_TONES[quality]) | set(EXTRA_INTERVALS)) - {0})
    return [(root + iv) % 12 for iv in ivs]


def _clear(evidence: np.ndarray, pc: int, root: int) -> bool:
    s = evidence / max(float(evidence.sum()), 1e-12)
    return int(np.argmax(s)) == pc and s[pc] >= BASS_SHARE and s[pc] >= BASS_RATIO * s[root]


def chord_bass(units: np.ndarray, root: int, quality: str, min_run: int) -> list[int | None]:
    """The bass note of each unit of one chord: None for the root, else a pitch class."""
    n = len(units)
    out: list[int | None] = [None] * n
    if n == 0 or units.sum() <= 0:
        return out
    allowed = _allowed(root, quality)
    whole = units.sum(axis=0)
    top = int(np.argmax(whole))
    if top in allowed and _clear(whole, top, root):
        return [top] * n
    if n < 2 * min_run:
        return out
    # The bass may change inside the chord: a Viterbi pass over root and allowed notes.
    cands = [root, *allowed]
    share = units / np.maximum(units.sum(axis=1, keepdims=True), 1e-12)
    emit = np.log(share[:, cands] + FLOOR)
    k = len(cands)
    cost = SWITCH_PENALTY * (1 - np.eye(k))
    delta = emit[0].copy()
    back = np.zeros((n, k), dtype=int)
    for t in range(1, n):
        cand = delta[:, None] - cost
        back[t] = np.argmax(cand, axis=0)
        delta = cand[back[t], np.arange(k)] + emit[t]
    path = [0] * n
    path[-1] = int(np.argmax(delta))
    for t in range(n - 1, 0, -1):
        path[t - 1] = int(back[t, path[t]])
    start = 0
    for t in range(1, n + 1):
        if t == n or path[t] != path[start]:
            pc = cands[path[start]]
            if pc != root and t - start >= min_run and _clear(units[start:t].sum(axis=0), pc, root):
                out[start:t] = [pc] * (t - start)
            start = t
    return out


def add_bass(chords: list[ChordSegment], bounds: Sequence[float], units: np.ndarray,
             beats_per_bar: int | None) -> list[ChordSegment]:
    """The chords with bass notes where the bass clearly isn't the root, split where it changes.

    ``bounds`` are the unit (beat) boundaries the chords were fitted to; ``units`` the bass
    evidence per unit from :func:`unit_bass`.
    """
    if not len(units):
        return chords
    min_run = max(3, beats_per_bar or 4)  # a new bass inside a chord must last a bar
    b = np.asarray(bounds)
    out: list[ChordSegment] = []
    for c in chords:
        chord = theory.parse(c.label)
        # Segment times are the bounds rounded to milliseconds.
        a = int(np.searchsorted(b, c.start - 1e-3))
        e = int(np.searchsorted(b, c.end - 1e-3))
        if not chord.is_chord or chord.bass is not None or e <= a or e > len(units):
            out.append(c)
            continue
        basses = chord_bass(units[a:e], chord.root, chord.quality, min_run)
        start = 0
        for t in range(1, len(basses) + 1):
            if t == len(basses) or basses[t] != basses[start]:
                pc = basses[start]
                label = c.label
                if pc is not None:
                    label = theory.to_label(theory.Chord(chord.root, chord.quality,
                                                         (pc - chord.root) % 12))
                seg_start = c.start if start == 0 else round(float(b[a + start]), 3)
                seg_end = c.end if t == len(basses) else round(float(b[a + t]), 3)
                out.append(c.model_copy(update={"start": seg_start, "end": seg_end,
                                                "label": label}))
                start = t
    return out
