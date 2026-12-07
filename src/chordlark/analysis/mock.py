"""A deterministic fake analyzer for tests and UI work (ANALYZER=mock). No models, no torch."""

from __future__ import annotations

import os
import time
from pathlib import Path

from .. import media, theory
from ..sheet import ChordSegment, ChordSheet, Key, KeyRegion, MadeWith
from .base import STAGE_START, AnalysisError, CancelFn, Cancelled, ProgressFn, Quality, Stage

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
    ) -> ChordSheet:
        if quality == Quality.BEST:
            raise AnalysisError("Best quality (with instrument separation) is not available yet.")
        if audio_path.name == "crash-me.m4a":  # used by the job tests
            os._exit(3)
        duration = media.probe(audio_path).duration_s
        for stage in (Stage.READING, Stage.BEATS, Stage.CHORDS, Stage.FINISHING):
            if should_cancel():
                raise Cancelled()
            on_progress(stage, STAGE_START[stage])
            time.sleep(self.delay_s)
        return mock_sheet(duration, quality)


def mock_sheet(duration: float, quality: Quality = Quality.STANDARD) -> ChordSheet:
    """C–G–Am–F, one chord per 4/4 bar at 120 BPM, starting with a half-second pickup (and a
    step up to D♭ at bar 17 in songs of a minute or more)."""
    period = 60.0 / TEMPO
    beats = []
    t = FIRST_BEAT
    while t < duration - 1e-6:
        beats.append(round(t, 3))
        t += period
    downbeats = beats[::4]
    modulate = duration >= MODULATION_MIN_S and len(beats) > (MODULATION_BAR - 1) * 4
    chords: list[ChordSegment] = []
    if beats and beats[0] > 0:
        chords.append(ChordSegment(start=0.0, end=beats[0], label="N", confidence=0.9))
    for bar, start_i in enumerate(range(0, len(beats), 4)):
        start = beats[start_i]
        end = beats[start_i + 4] if start_i + 4 < len(beats) else duration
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
    beats_model = "mock small0" if quality == Quality.FAST else "mock final0"
    keys = []
    if modulate:
        change = beats[(MODULATION_BAR - 1) * 4]
        keys = [KeyRegion(start=0.0, end=change, tonic="C", mode="major", confidence=0.8),
                KeyRegion(start=change, end=duration, tonic="Db", mode="major", confidence=0.8)]
    return ChordSheet(
        duration_s=duration,
        tempo_bpm=TEMPO,
        beats_per_bar=4,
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
