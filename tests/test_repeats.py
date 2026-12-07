"""Pooling the chord evidence of repeated sections (``chordlark eval --compare``'s "+ repeats")."""

import numpy as np

from chordlark import theory
from chordlark.analysis.recognize import BTC_LABELS
from chordlark.analysis.repeats import chord_features, find_repeats, pitch_features, pool

BPB = 4
SECTION = ["C:maj"] * 4 + ["G:maj"] * 4 + ["A:min"] * 4 + ["F:maj"] * 4  # 4 bars


def chord_probs(label: str, sure: float = 0.8) -> np.ndarray:
    p = np.full(len(BTC_LABELS), (1 - sure) / (len(BTC_LABELS) - 1))
    p[BTC_LABELS.index(label)] = sure
    return p


def tones(label: str, rng) -> np.ndarray:
    c = theory.parse(label)
    x = 0.05 * rng.random(12)
    for iv in (0, 4 if c.quality == "maj" else 3, 7):
        x[(c.root + iv) % 12] += 1.0
    return x


def song(sounds: list[str], heard: list[str] | None = None, seed: int = 0):
    """One beat per unit and one frame per beat: what is played, and what the model hears."""
    rng = np.random.default_rng(seed)
    heard = heard or sounds
    probs = np.array([chord_probs(h) for h in heard])
    chroma = np.array([tones(s, rng) for s in sounds])
    bounds = np.arange(len(sounds) + 1, dtype=float) * 0.5
    times = bounds[:-1] + 0.25
    return probs, chroma, times, bounds


def named(probs: np.ndarray) -> list[str]:
    return [BTC_LABELS[i] for i in probs.argmax(axis=1)]


def test_features_are_unit_vectors():
    probs, chroma, times, bounds = song(SECTION * 2)
    chords = chord_features(probs, BTC_LABELS)
    assert np.allclose(np.linalg.norm(chords, axis=1), 1.0)
    pitch = pitch_features(chroma, times, bounds)
    assert np.allclose(np.linalg.norm(pitch, axis=1), 1.0)
    # The same chord is alike, a different one is not.
    assert pitch[0] @ pitch[16] > 0.8 and pitch[0] @ pitch[8] < 0.2


def test_a_repeated_section_is_found_a_whole_number_of_bars_later():
    intro = ["D:min", "E:min", "B:min", "D:maj"] * 2
    sounds = intro + SECTION * 3
    probs, chroma, times, bounds = song(sounds)
    pairs = find_repeats(chord_features(probs, BTC_LABELS),
                         pitch_features(chroma, times, bounds), BPB)
    lags = {int(v[0] - u[0]) for u, v in pairs}
    assert {16, 32} <= lags and all(lag % BPB == 0 and lag >= 2 * BPB for lag in lags)
    for u, v in pairs:
        assert all(sounds[a] == sounds[b] for a, b in zip(u, v, strict=True))


def test_a_beat_misheard_in_one_repeat_is_put_right():
    sounds = SECTION * 3
    heard = list(sounds)
    heard[16 + 9] = "C:maj"  # an A minor beat in the second chorus, heard as C
    probs, chroma, times, bounds = song(sounds, heard)
    pooled = pool(probs, BTC_LABELS, chroma, times, bounds, BPB)
    assert named(pooled) == sounds
    assert np.allclose(pooled.sum(axis=1), 1.0)


def test_a_chord_that_really_changes_in_one_repeat_is_kept():
    sounds = SECTION * 3
    sounds[32 + 12 : 32 + 16] = ["D:maj"] * 4  # the last chorus ends on D instead of F
    probs, chroma, times, bounds = song(sounds)
    pooled = pool(probs, BTC_LABELS, chroma, times, bounds, BPB)
    assert named(pooled) == sounds


def test_nothing_changes_without_repeats():
    rng = np.random.default_rng(3)
    roots = ["C", "D", "E", "F", "G", "A", "B"]
    sounds = [f"{rng.choice(roots)}:{rng.choice(['maj', 'min'])}" for _ in range(40)]
    probs, chroma, times, bounds = song(sounds)
    assert pool(probs, BTC_LABELS, chroma, times, bounds, BPB) is probs
