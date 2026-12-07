"""Bass notes and slash chords from bass-register energy (no audio, no models)."""

import numpy as np

from chordlark.analysis.bass import add_bass, bass_frames_from_cqt, unit_bass
from chordlark.analysis.recognize import N_BINS
from chordlark.sheet import ChordSegment

BEAT = 0.5
FPS = 20


def _bass(notes: list[int | list[int]], noise: float = 0.1, seed: int = 0):
    """Bass frames for one note (pitch class) per beat, plus quiet energy everywhere."""
    rng = np.random.default_rng(seed)
    per_beat = int(BEAT * FPS)
    frames = noise * rng.random((len(notes) * per_beat, 12))
    for i, n in enumerate(notes):
        for pc in n if isinstance(n, list) else [n]:
            frames[i * per_beat : (i + 1) * per_beat, pc] += 1.0
    times = (np.arange(len(frames)) + 0.5) / FPS
    bounds = np.arange(len(notes) + 1) * BEAT
    return unit_bass(frames, times, bounds), bounds


def _labels(chords):
    return [(c.start, c.end, c.label) for c in chords]


def _chord(start, end, label):
    return ChordSegment(start=start, end=end, label=label, confidence=0.8, alts=[("C:maj", 0.1)])


def test_an_inversion_is_found():
    units, bounds = _bass([4, 4, 4, 4, 7, 7, 7, 7])  # E under C, then G under G
    chords = [_chord(0.0, 2.0, "C:maj"), _chord(2.0, 4.0, "G:maj")]
    assert _labels(add_bass(chords, bounds, units, 4)) == [
        (0.0, 2.0, "C:maj/3"), (2.0, 4.0, "G:maj")]


def test_the_bass_can_change_inside_a_chord():
    # The model hears Am for two bars; the bass goes A, then G: Am – Am/G.
    units, bounds = _bass([9] * 4 + [7] * 4)
    out = add_bass([_chord(0.0, 4.0, "A:min")], bounds, units, 4)
    assert _labels(out) == [(0.0, 2.0, "A:min"), (2.0, 4.0, "A:min/b7")]
    assert out[1].confidence == 0.8 and out[1].alts == [("C:maj", 0.1)]


def test_root_and_fifth_is_not_a_slash_chord():
    units, bounds = _bass([0, 0, 7, 7] * 2)
    chords = [_chord(0.0, 2.0, "C:maj"), _chord(2.0, 4.0, "C:maj")]
    assert _labels(add_bass(chords, bounds, units, 4)) == _labels(chords)
    one = [_chord(0.0, 4.0, "C:maj")]
    assert _labels(add_bass(one, bounds, units, 4)) == _labels(one)


def test_a_walking_bass_is_not_a_slash_chord():
    units, bounds = _bass([0, 4, 7, 6, 7, 11, 2, 1])  # C E G F#, G B D C#
    chords = [_chord(0.0, 2.0, "C:maj"), _chord(2.0, 4.0, "G:maj")]
    assert _labels(add_bass(chords, bounds, units, 4)) == _labels(chords)


def test_a_bass_outside_the_chord_is_left_out():
    units, bounds = _bass([2] * 4)  # D under C: a pedal or a mistake, not written
    chords = [_chord(0.0, 2.0, "C:maj")]
    assert _labels(add_bass(chords, bounds, units, 4)) == _labels(chords)


def test_a_seventh_in_the_bass_is_allowed():
    units, bounds = _bass([10] * 4)  # C/B♭
    assert add_bass([_chord(0.0, 2.0, "C:maj")], bounds, units, 4)[0].label == "C:maj/b7"


def test_an_unclear_bass_is_left_out():
    units, bounds = _bass([[0, 4]] * 4)  # root and third equally loud
    chords = [_chord(0.0, 2.0, "C:maj")]
    assert _labels(add_bass(chords, bounds, units, 4)) == _labels(chords)


def test_no_chord_and_existing_slash_chords_are_kept():
    units, bounds = _bass([4] * 8)
    chords = [_chord(0.0, 2.0, "N"), _chord(2.0, 4.0, "C:maj/5")]
    assert _labels(add_bass(chords, bounds, units, 4)) == _labels(chords)


def test_rounded_segment_times_line_up_with_the_beats():
    units, bounds = _bass([4, 4, 4, 4])
    bounds = bounds + 0.0004  # segments are stored rounded to milliseconds
    out = add_bass([_chord(0.0, 2.0, "C:maj")], bounds, units, 4)
    assert _labels(out) == [(0.0, 2.0, "C:maj/3")]


def test_bass_frames_from_cqt_finds_the_lowest_note():
    # A loud E1 (bin 8) with its octave, and a chord (C E G) two octaves up.
    log_cqt = np.full((5, N_BINS), np.log(1e-4), dtype=np.float32)
    for b, a in [(8, 1.0), (32, 0.6), (72, 0.8), (80, 0.8), (86, 0.8)]:
        log_cqt[:, b] = np.log(a)
    frames = bass_frames_from_cqt(log_cqt)
    assert frames.shape == (5, 12)
    assert int(np.argmax(frames[0])) == 4  # E
