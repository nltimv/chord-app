"""Real models on CPU (pytest -m models). Needs the weights: `chordlark fetch-models`."""

import time

import pytest

from chordlark import theory
from chordlark.analysis.base import Quality
from chordlark.config import default_models_dir
from chordlark.synth import synth_song, write_wav

pytestmark = pytest.mark.models

# Plan §5 target for Fast is per 4-minute song; scale it to the test song's length, × 2 for CI.
FAST_TARGET_S_PER_SONG_S = 10 / 240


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


@pytest.mark.parametrize("quality", [Quality.FAST, Quality.STANDARD])
def test_synthetic_song(analyzer, song, quality):
    s, path = song
    t0 = time.perf_counter()
    sheet = analyzer.analyze(path, quality, lambda st, p: None, lambda: False)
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
    if quality == Quality.FAST:
        assert took <= 2 * FAST_TARGET_S_PER_SONG_S * sheet.duration_s + 5
