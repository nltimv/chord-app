"""A deterministic fake analyzer for tests and UI work (ANALYZER=mock). No models, no torch.

Only the tuning is found for real (it takes plain numpy), so the app can be tested with songs
that are not tuned to A = 440 Hz."""

from __future__ import annotations

import os
import time
from pathlib import Path

from .. import media, theory
from ..sheet import ChordSegment, ChordSheet, Key, KeyRegion, MadeWith
from .base import (
    STAGE_START,
    AnalysisError,
    CancelFn,
    Cancelled,
    GivenBeats,
    ProgressFn,
    Quality,
    Stage,
)
from .recognize import SAMPLE_RATE, estimate_tuning

TEMPO = 120.0
FIRST_BEAT = 0.5
PROGRESSION = [
    ("C:maj", [("A:min", 0.12), ("C:maj7", 0.06)]),
    ("G:maj", [("E:min", 0.1), ("G:7", 0.05)]),
    ("A:min", [("C:maj", 0.2), ("A:min7", 0.08)]),
    ("F:maj", [("D:min", 0.15), ("F:maj7", 0.07)]),
]
# Songs at least this long step up a semitone at bar MODULATION_BAR (to D♭, named with sharps
# as the chord model does), so the UI's key changes can be seen and tested.
MODULATION_MIN_S = 60.0
MODULATION_BAR = 17


class MockAnalyzer:
    name = "mock"

    def __init__(self, delay_s: float | None = None):
        if delay_s is None:
            delay_s = float(os.environ.get("MOCK_DELAY_S", "0.05"))
        self.delay_s = delay_s

    def analyze(
        self,
        audio_path: Path,
        quality: Quality,
        on_progress: ProgressFn,
        should_cancel: CancelFn,
        beats: GivenBeats | None = None,
    ) -> ChordSheet:
        if quality == Quality.BEST:
            raise AnalysisError("Best quality (with instrument separation) is not available yet.")
        if audio_path.name == "crash-me.m4a":  # used by the job tests
            os._exit(3)
        duration = media.probe(audio_path).duration_s
        tuning = theory.a4_hz(estimate_tuning(media.decode(audio_path, SAMPLE_RATE), SAMPLE_RATE))
        stages = (Stage.READING, Stage.BEATS, Stage.CHORDS, Stage.FINISHING)
        for stage in stages if beats is None else [s for s in stages if s != Stage.BEATS]:
            if should_cancel():
                raise Cancelled()
            on_progress(stage, STAGE_START[stage])
            time.sleep(self.delay_s)
        return mock_sheet(duration, quality, beats, tuning)


def mock_sheet(duration: float, quality: Quality = Quality.STANDARD,
               given: GivenBeats | None = None, tuning_hz: float = 440.0) -> ChordSheet:
    """C–G–Am–F, one chord per 4/4 bar at 120 BPM, starting with a half-second pickup (and a
    step up to D♭ at bar 17 in songs of a minute or more). With ``given`` beats, one chord per
    bar of those (every four beats without bar lines)."""
    from .grid import estimate_tempo

    if given is None:
        period = 60.0 / TEMPO
        beats = []
        t = FIRST_BEAT
        while t < duration - 1e-6:
            beats.append(round(t, 3))
            t += period
        starts = list(range(0, len(beats), 4))
        bpb: int | None = 4
        tempo = TEMPO
        beats_model = "mock final0"
    else:
        beats = list(given.beats)
        bpb = given.beats_per_bar if given.bar_lines else None
        starts = sorted(given.bar_lines) if bpb else list(range(0, len(beats), 4))
        tempo = estimate_tempo(beats)
        beats_model = given.name
    downbeats = [beats[i] for i in starts] if bpb else []
    modulate = duration >= MODULATION_MIN_S and len(starts) >= MODULATION_BAR
    chords: list[ChordSegment] = []
    first = beats[starts[0]] if starts else duration
    if first > 0:
        chords.append(ChordSegment(start=0.0, end=first, label="N", confidence=0.9))
    for bar, start_i in enumerate(starts):
        start = beats[start_i]
        end = beats[starts[bar + 1]] if bar + 1 < len(starts) else duration
        label, alts = PROGRESSION[bar % len(PROGRESSION)]
        if modulate and bar >= MODULATION_BAR - 1:
            label = theory.transpose_label(label, 1)
            alts = [(theory.transpose_label(a, 1), p) for a, p in alts]
        # Every 5th bar is marked uncertain, so the UI shows low-confidence styling.
        conf = 0.42 if bar % 5 == 4 else 0.86
        chords.append(ChordSegment(start=start, end=round(end, 3), label=label, confidence=conf,
                                   alts=alts))
    if chords and chords[-1].end < duration:
        chords.append(ChordSegment(start=chords[-1].end, end=duration, label="N", confidence=0.9))
    keys = []
    if modulate:
        change = beats[starts[MODULATION_BAR - 1]]
        keys = [KeyRegion(start=0.0, end=change, tonic="C", mode="major", confidence=0.8),
                KeyRegion(start=change, end=duration, tonic="Db", mode="major", confidence=0.8)]
    return ChordSheet(
        duration_s=duration,
        tempo_bpm=tempo,
        tuning_hz=tuning_hz,
        beats_per_bar=bpb,
        key=Key(tonic="C", mode="major", confidence=0.8),
        keys=keys,
        beats=beats,
        downbeats=downbeats,
        chords=chords,
        made_with=MadeWith(chords="mock", beats=beats_model),
    )


def get_analyzer(kind: str, models_dir: Path, threads: int | None = None):
    if kind == "mock":
        return MockAnalyzer()
    from .pipeline import RealAnalyzer

    return RealAnalyzer(models_dir, threads)
