"""Real models on CPU (pytest -m models). Needs the weights: `chordlark fetch-models`."""

import time

import pytest

from chordlark import theory
from chordlark.analysis.base import Quality
from chordlark.config import default_models_dir
from chordlark.synth import synth_song, write_wav

pytestmark = pytest.mark.models

# Plan §5 target for Standard is per 4-minute song; scale it to the test song's length, × 2 for
# CI.
TARGET_S_PER_SONG_S = 15 / 240


@pytest.fixture(scope="module")
def analyzer():
    from chordlark.analysis.pipeline import RealAnalyzer

    a = RealAnalyzer(default_models_dir(), threads=None)
    a.preload()
    return a


@pytest.fixture(scope="module")
def song(tmp_path_factory):
    s = synth_song(("C:maj", "G:maj", "A:min", "F:maj"), bpm=120, bars=8)
    p = tmp_path_factory.mktemp("synth") / "cgaf.wav"
    write_wav(p, s.audio, s.sr)
    return s, p


def test_synthetic_song(analyzer, song):
    s, path = song
    t0 = time.perf_counter()
    sheet = analyzer.analyze(path, Quality.STANDARD, lambda st, p: None, lambda: False)
    took = time.perf_counter() - t0
    right = 0
    for start, end, label in s.chords:
        mid = (start + end) / 2
        got = next(c for c in sheet.chords if c.start <= mid < c.end)
        right += theory.simplify_label(got.label) == theory.simplify_label(label)
    assert right / len(s.chords) >= 0.9
    assert abs(sheet.tempo_bpm - 120) <= 120 * 0.02
    assert sheet.beats_per_bar == 4
    assert sheet.key is not None and (sheet.key.tonic, sheet.key.mode) == ("C", "major")
    assert abs(sheet.tuning_hz - 440) <= 1
    assert took <= 2 * TARGET_S_PER_SONG_S * sheet.duration_s + 5


def test_song_tuned_to_432(analyzer, song, tmp_path):
    # The same song played back a third of a semitone flat: the tuning is found, and the chords
    # are still named as the nearest ones.
    import librosa

    s, _ = song
    flat = librosa.resample(s.audio, orig_sr=s.sr, target_sr=s.sr * 440 / 432, res_type="soxr_hq")
    path = tmp_path / "flat.wav"
    write_wav(path, flat, s.sr)
    sheet = analyzer.analyze(path, Quality.STANDARD, lambda st, p: None, lambda: False)
    assert abs(sheet.tuning_hz - 432) <= 1
    assert theory.off_standard(sheet.tuning_hz)
    right = 0
    for start, end, label in s.chords:
        mid = (start + end) * 440 / 432 / 2  # slower too
        got = next(c for c in sheet.chords if c.start <= mid < c.end)
        right += theory.simplify_label(got.label) == theory.simplify_label(label)
    assert right / len(s.chords) >= 0.9


def test_chords_on_given_beats(analyzer, song):
    # Beats and bar lines corrected by hand are kept as they are (here: bar lines a beat late),
    # the chords are found on them, and finding the beat (most of the time) is skipped.
    from chordlark.analysis.base import GivenBeats

    s, path = song
    t0 = time.perf_counter()
    found = analyzer.analyze(path, Quality.STANDARD, lambda st, p: None, lambda: False)
    took_found = time.perf_counter() - t0
    lines = list(range(1, len(found.beats), 4))
    given = GivenBeats(beats=found.beats, bar_lines=lines, beats_per_bar=4)
    t0 = time.perf_counter()
    sheet = analyzer.analyze(path, Quality.STANDARD, lambda st, p: None, lambda: False, beats=given)
    took_given = time.perf_counter() - t0
    assert sheet.beats == found.beats
    assert sheet.beats_per_bar == 4
    assert sheet.downbeats == [found.beats[i] for i in lines]
    assert sheet.made_with.beats == "corrected by hand"
    right = 0
    for start, end, label in s.chords:
        mid = (start + end) / 2
        got = next(c for c in sheet.chords if c.start <= mid < c.end)
        right += theory.simplify_label(got.label) == theory.simplify_label(label)
    assert right / len(s.chords) >= 0.9
    assert took_given < took_found
