"""The real analyzer: decode → beats → chords → grid → key → validated sheet (plan §5)."""

from __future__ import annotations

import time
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .. import media, theory
from ..sheet import ChordSheet, Key, KeyRegion, MadeWith, compute_bars
from . import bass, grid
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
from .key import find_key, find_key_regions
from .repeats import pool as repeats_pool
from .weights import weights_path

SAMPLE_RATE = 22050

BEAT_MODEL = "beat_this-final0"
# Phase 0 chose ChordMini's BTC-CL checkpoint: same network and speed as BTC, and better results
# in our checks (docs/phase0.md).
CHORD_MODEL = "btc-cl"
CHORD_MODEL_NAME = {"btc": "btc-170", "btc-cl": "btc-cl-170"}


@dataclass(frozen=True)
class ChordSettings:
    """How the chords are found. Each level has its own (``LEVELS``); ``chordlark eval --compare``
    tries others side by side."""

    models: tuple[str, ...] = (CHORD_MODEL,)  # their probabilities are averaged
    shifts: tuple[int, ...] = (0,)  # also run on the song moved this many semitones (and back)
    tuning: bool = True  # correct for recordings not tuned to A = 440 Hz
    repeats: bool = False  # pool the evidence of repeated sections (no level does: docs/phase0.md)

    def describe(self) -> str:
        """For MadeWith.chords: the models, and the shifted runs if any."""
        names = " + ".join(CHORD_MODEL_NAME.get(m, m) for m in self.models)
        extra = [f"{s:+d}" for s in self.shifts if s]
        return names + (f" (also shifted {', '.join(extra)})" if extra else "")


# Chosen on GuitarSet and on generated full-band songs (docs/phase0.md, "Accuracy work"): tuning
# correction, and the BTC-CL and the original BTC weights averaged.
LEVELS: dict[Quality, ChordSettings] = {
    Quality.STANDARD: ChordSettings(models=("btc-cl", "btc")),
}
# How chords were found before tuning correction and averaging (for comparisons).
BEFORE = ChordSettings(tuning=False)


class RealAnalyzer:
    name = "real"

    def __init__(self, models_dir: Path, threads: int | None = None):
        self.models_dir = models_dir
        self.threads = threads
        self._beats: dict[str, object] = {}
        self._chords: dict[str, object] = {}
        self._torch_ready = False

    def _setup_torch(self) -> None:
        if self._torch_ready:
            return
        import torch

        if self.threads:
            torch.set_num_threads(self.threads)
        self._torch_ready = True

    def beat_tracker(self):
        from .beats import BeatTracker

        name = BEAT_MODEL
        if name not in self._beats:
            self._beats[name] = BeatTracker(weights_path(self.models_dir, name))
        return name, self._beats[name]

    def chord_recognizer(self, name: str = CHORD_MODEL):
        from .recognize import ChordRecognizer

        if name not in self._chords:
            self._chords[name] = ChordRecognizer(weights_path(self.models_dir, name))
        return self._chords[name]

    def preload(self) -> None:
        self._setup_torch()
        self.beat_tracker()
        for m in LEVELS[Quality.STANDARD].models:
            self.chord_recognizer(m)

    def analyze(
        self,
        audio_path: Path,
        quality: Quality,
        on_progress: ProgressFn,
        should_cancel: CancelFn,
        beats: GivenBeats | None = None,
        settings: ChordSettings | None = None,
    ) -> ChordSheet:
        """With ``beats``, the chords are found on those beats and bar lines (someone corrected
        them by hand) instead of on the ones found here, which also skips the slowest step."""
        if quality == Quality.BEST:
            raise AnalysisError("Best quality (with instrument separation) is not available yet.")

        def check() -> None:
            if should_cancel():
                raise Cancelled()

        self._setup_torch()
        from .recognize import recognize

        settings = settings or LEVELS.get(quality, BEFORE)
        on_progress(Stage.READING, STAGE_START[Stage.READING])
        y, duration = self._decode(audio_path)
        check()

        meter = None
        if beats is None:
            on_progress(Stage.BEATS, STAGE_START[Stage.BEATS])
            beat_name, found, downbeats = self._find_beats(y, duration)
            check()
        else:
            beat_name, found, downbeats, meter = _given(beats, duration)

        on_progress(Stage.CHORDS, STAGE_START[Stage.CHORDS])
        recognizers = [self.chord_recognizer(m) for m in settings.models]
        frames = recognize(recognizers, y, SAMPLE_RATE, settings.shifts, settings.tuning)
        check()

        on_progress(Stage.FINISHING, STAGE_START[Stage.FINISHING])
        return _sheet(frames, duration, found, downbeats, settings, beat_name, meter)

    def _decode(self, audio_path: Path) -> tuple[np.ndarray, float]:
        y = media.decode(audio_path, SAMPLE_RATE)
        duration = round(len(y) / SAMPLE_RATE, 3)
        if duration < 1:
            raise AnalysisError("The song is too short to analyse.")
        return y, duration

    def _find_beats(self, y: np.ndarray, duration: float) -> tuple[str, list[float], list[float]]:
        beat_name, tracker = self.beat_tracker()
        beats, downbeats = tracker.track(y, SAMPLE_RATE)
        beats = [t for t in beats if 0 <= t < duration]
        downbeats = [t for t in downbeats if 0 <= t < duration]
        return beat_name, beats, downbeats

    def analyze_variants(self, audio_path: Path,
                         variants: Mapping[str, ChordSettings]) -> dict[str, ChordSheet]:
        """One sheet per variant, sharing the work they have in common: the beat, the features
        and every model run (for ``chordlark eval --compare``)."""
        from .recognize import cqt_features, estimate_tuning, frames_from, run_probs

        self._setup_torch()
        y, duration = self._decode(audio_path)
        beat_name, beats, downbeats = self._find_beats(y, duration)
        feats: dict[bool, tuple[np.ndarray, float]] = {}
        runs: dict[tuple[bool, str, int], np.ndarray] = {}
        out = {}
        for name, v in variants.items():
            if v.tuning not in feats:
                offset = estimate_tuning(y, SAMPLE_RATE) if v.tuning else 0.0
                feats[v.tuning] = (cqt_features(y, SAMPLE_RATE, offset), offset)
            f, offset = feats[v.tuning]
            for m in v.models:
                for s in v.shifts:
                    if (v.tuning, m, s) not in runs:
                        runs[(v.tuning, m, s)] = run_probs([self.chord_recognizer(m)], f, [s])[0]
            frames = frames_from(f, [runs[(v.tuning, m, s)] for m in v.models for s in v.shifts],
                                 offset)
            out[name] = _sheet(frames, duration, beats, downbeats, v, beat_name)
        return out


def _given(given: GivenBeats, duration: float):
    """Given beats inside the song, their bar lines as times, and the meter to keep."""
    beats = [t for t in given.beats if 0 <= t < duration]
    lines = sorted({i for i in given.bar_lines if 0 <= i < len(beats)})
    bpb = given.beats_per_bar if lines else None
    downbeats = [beats[i] for i in lines] if bpb else []
    return given.name, beats, downbeats, (bpb, lines if bpb else [])


def _sheet(frames, duration: float, beats: list[float], downbeats: list[float],
           settings: ChordSettings, beat_name: str,
           meter: tuple[int | None, list[int]] | None = None) -> ChordSheet:
    return build_sheet(
        duration=duration,
        beats=beats,
        downbeats=downbeats,
        frame_probs=frames.probs,
        frame_times=frames.times,
        labels=frames.labels,
        chroma=frames.chroma,
        chroma_frames=frames.chroma_frames,
        bass_frames=frames.bass_frames,
        repeats=settings.repeats,
        made_with=MadeWith(chords=settings.describe(), beats=beat_name.replace("-", " ")),
        meter=meter,
        tuning_hz=theory.a4_hz(frames.tuning) if settings.tuning else None,
    )


def build_sheet(
    *,
    duration: float,
    beats: list[float],
    downbeats: list[float],
    frame_probs,
    frame_times,
    labels,
    chroma,
    made_with: MadeWith,
    chroma_frames=None,
    bass_frames=None,
    repeats: bool = False,
    meter: tuple[int | None, list[int]] | None = None,
    tuning_hz: float | None = None,
) -> ChordSheet:
    """The code-only part of the pipeline: beat-synchronous chords, bars, tempo and key.

    ``chroma_frames`` (pitch content per chord frame) is needed to find key changes, and
    ``bass_frames`` (bass-register energy per chord frame) to find slash chords. With
    ``repeats``, the chord evidence of repeated sections is pooled (needs ``chroma_frames``).
    ``meter`` (beats per bar, bar line beat indices) is used as it is instead of being worked
    out from ``downbeats``: bar lines someone set by hand. ``tuning_hz`` is what A was found to
    be tuned to.
    """
    if meter is None:
        db_idx = grid.snap_to_beats(beats, downbeats)
        bpb = grid.estimate_meter(len(beats), db_idx)
        reg = grid.regularize_downbeats(len(beats), db_idx, bpb)
    else:
        bpb, reg = meter
    bounds = grid.unit_boundaries(beats, duration)
    probs = grid.unit_probs(frame_probs, frame_times, bounds)
    if repeats and chroma_frames is not None:
        probs = repeats_pool(probs, labels, chroma_frames, frame_times, bounds, bpb)
    costs = grid.switch_costs(bounds, beats, reg, bpb)
    chords = grid.segments(probs, bounds, labels, costs)
    if bass_frames is not None:
        units = bass.unit_bass(np.asarray(bass_frames), np.asarray(frame_times), bounds)
        chords = bass.add_bass(chords, bounds, units, bpb)
    key = find_key(chroma, [(c.label, c.end - c.start) for c in chords])
    main = Key(tonic=key.tonic_name, mode=key.mode, confidence=key.confidence) if key else None
    regions = _key_regions(beats, reg, bpb, duration, chroma_frames, frame_times, chords)
    if regions:
        # The main key is the one most of the song is in.
        time_in: dict[tuple[str, str], float] = {}
        for r in regions:
            time_in[(r.tonic, r.mode)] = time_in.get((r.tonic, r.mode), 0.0) + r.end - r.start
        tonic, mode = max(time_in, key=lambda k: time_in[k])
        conf = max(r.confidence for r in regions if (r.tonic, r.mode) == (tonic, mode))
        main = Key(tonic=tonic, mode=mode, confidence=conf)
    return ChordSheet(
        duration_s=duration,
        tempo_bpm=grid.estimate_tempo(beats),
        tuning_hz=tuning_hz,
        beats_per_bar=bpb,
        bar_offset=0,
        key=main,
        keys=regions,
        beats=beats,
        downbeats=[beats[i] for i in reg],
        chords=chords,
        made_with=made_with,
    )


def _key_regions(beats, bar_lines, bpb, duration, chroma_frames, frame_times, chords):
    """Key regions over bars (or groups of four beats without a meter), covering the song."""
    if chroma_frames is None or not beats:
        return []
    bars = compute_bars(len(beats), bar_lines, bpb, 0)
    spans = [(s, e) for s, e, _ in bars] or [
        (i, min(i + 4, len(beats))) for i in range(0, len(beats), 4)]
    units = [(beats[s], beats[e] if e < len(beats) else duration) for s, e in spans]
    found = find_key_regions(units, chroma_frames, frame_times,
                             [(c.start, c.end, c.label) for c in chords])
    out = []
    for i, k in enumerate(found):
        start = 0.0 if i == 0 else round(k.start, 3)
        end = duration if i == len(found) - 1 else round(found[i + 1].start, 3)
        out.append(KeyRegion(start=start, end=end, tonic=k.key.tonic_name, mode=k.key.mode,
                             confidence=k.key.confidence))
    return out


def timed_analyze(analyzer, path: Path, quality: Quality) -> tuple[ChordSheet, float]:
    t0 = time.perf_counter()
    sheet = analyzer.analyze(path, quality, lambda s, p: None, lambda: False)
    return sheet, time.perf_counter() - t0
