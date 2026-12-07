"""Key changes found from chords and pitch content (no audio, no models)."""

import numpy as np

from chordlark import theory
from chordlark.analysis.key import MIN_UNITS_FOR_CHANGES, find_key_regions

BAR = 2.0  # seconds
FPS = 10


def _song(progressions: list[tuple[list[str], int]]):
    """Bars, frame chroma and chords for sections of (progression, bars), one chord per bar."""
    chords = []
    bar = 0
    for prog, n in progressions:
        for i in range(n):
            chords.append((bar * BAR, (bar + 1) * BAR, prog[i % len(prog)]))
            bar += 1
    units = [(b * BAR, (b + 1) * BAR) for b in range(bar)]
    times = np.arange(0, bar * BAR, 1 / FPS)
    chroma = np.zeros((len(times), 12))
    for start, end, label in chords:
        c = theory.parse(label)
        rows = (times >= start) & (times < end)
        for iv in theory.CHORD_TONES[c.quality]:
            chroma[rows, (c.root + iv) % 12] += 1.0
    return units, chroma, times, chords


def _keys(spans):
    return [theory.format_key(s.key.tonic, s.key.mode, unicode=False) for s in spans]


def test_a_step_up_from_a_to_b_flat():
    # The model names chords with sharps; the new key must come out as a key, here A# = B♭.
    units, chroma, times, chords = _song([
        (["A:maj", "D:maj", "E:maj", "A:maj", "F#:min", "D:maj", "E:7", "A:maj"], 32),
        (["A#:maj", "D#:maj", "F:maj", "A#:maj", "G:min", "D#:maj", "F:7", "A#:maj"], 24),
    ])
    spans = find_key_regions(units, chroma, times, chords)
    assert _keys(spans) == ["A", "Bb"]
    assert spans[0].start == 0.0
    assert spans[1].start == 32 * BAR
    assert spans[1].end == 56 * BAR


def test_a_rock_song_with_flat_seven_stays_in_one_key():
    # E–D–A–E is E major (or E mixolydian), not a change to A or D.
    units, chroma, times, chords = _song([
        (["E:maj", "D:maj", "A:maj", "E:maj"], 16),
        (["A:maj", "D:maj", "A:maj", "E:maj"], 16),
        (["E:maj", "D:maj", "A:maj", "E:maj"], 16),
    ])
    assert find_key_regions(units, chroma, times, chords) == []


def test_a_relative_minor_section_is_not_a_change():
    # A verse in A minor and a chorus in C major share the key signature: one key.
    units, chroma, times, chords = _song([
        (["A:min", "F:maj", "G:maj", "A:min", "D:min", "E:maj", "A:min", "A:min"], 24),
        (["C:maj", "F:maj", "G:maj", "C:maj"], 24),
    ])
    assert find_key_regions(units, chroma, times, chords) == []


def test_a_short_song_keeps_one_key():
    units, chroma, times, chords = _song([
        (["C:maj", "F:maj", "G:maj", "C:maj"], MIN_UNITS_FOR_CHANGES // 2),
        (["D:maj", "G:maj", "A:maj", "D:maj"], MIN_UNITS_FOR_CHANGES // 2 - 1),
    ])
    assert find_key_regions(units, chroma, times, chords) == []


def test_a_change_and_back():
    units, chroma, times, chords = _song([
        (["G:maj", "C:maj", "D:maj", "G:maj"], 24),
        (["A#:maj", "D#:maj", "F:maj", "A#:maj"], 16),
        (["G:maj", "C:maj", "D:maj", "G:maj"], 24),
    ])
    spans = find_key_regions(units, chroma, times, chords)
    assert _keys(spans) == ["G", "Bb", "G"]
    assert [s.start for s in spans] == [0.0, 24 * BAR, 40 * BAR]


def test_works_from_chords_alone():
    units, _, _, chords = _song([
        (["C:maj", "A:min", "F:maj", "G:maj"], 24),
        (["D:maj", "B:min", "G:maj", "A:maj"], 24),
    ])
    spans = find_key_regions(units, None, None, chords)
    assert _keys(spans) == ["C", "D"]


def test_build_sheet_writes_key_regions():
    from chordlark.analysis.pipeline import build_sheet
    from chordlark.sheet import MadeWith, key_at

    labels = ("G:maj", "C:maj", "D:maj", "A#:maj", "D#:maj", "F:maj", "N")
    prog = [0, 1, 2, 0] * 6 + [3, 4, 5, 3] * 6  # 24 bars in G, 24 in B♭
    beats = [0.5 * i for i in range(len(prog) * 4)]
    duration = beats[-1] + 0.5
    downbeats = beats[::4]
    times = np.arange(0, duration, 0.1)
    bar = np.minimum((times // 2.0).astype(int), len(prog) - 1)
    probs = np.full((len(times), len(labels)), 0.02)
    probs[np.arange(len(times)), [prog[b] for b in bar]] = 0.9
    chroma = np.zeros((len(times), 12))
    for i, b in enumerate(bar):
        c = theory.parse(labels[prog[b]])
        for iv in theory.CHORD_TONES[c.quality]:
            chroma[i, (c.root + iv) % 12] = 1.0
    sheet = build_sheet(duration=duration, beats=beats, downbeats=downbeats, frame_probs=probs,
                        frame_times=times, labels=labels, chroma=chroma.sum(axis=0),
                        made_with=MadeWith(chords="test"), chroma_frames=chroma)
    assert [(k.tonic, k.mode) for k in sheet.keys] == [("G", "major"), ("Bb", "major")]
    assert sheet.keys[0].start == 0.0 and sheet.keys[-1].end == duration
    assert sheet.keys[1].start == 48.0  # bar 25
    assert sheet.key.tonic in ("G", "Bb")
    assert key_at(sheet, 47.9).tonic == "G"
    assert key_at(sheet, 48.0).tonic == "Bb"
