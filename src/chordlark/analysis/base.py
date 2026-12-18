"""The analyzer interface shared by the real pipeline and the mock."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import Protocol

from ..sheet import ChordSheet


class Quality(StrEnum):
    # There was also "fast" (a smaller beat model and one chord model) until 0.3: Standard turned
    # out quick enough for everything. Old analyses keep "fast" in the database.
    STANDARD = "standard"
    BEST = "best"


class Stage(StrEnum):
    READING = "reading"
    SEPARATING = "separating"
    BEATS = "beats"
    CHORDS = "chords"
    FINISHING = "finishing"


STAGE_TEXT = {
    Stage.READING: "Reading the song",
    Stage.SEPARATING: "Separating instruments",
    Stage.BEATS: "Finding the beat",
    Stage.CHORDS: "Finding the chords",
    Stage.FINISHING: "Finishing",
}

# Overall progress at the start of each stage, for Standard. Measured in phase 0: beat
# finding takes about 80% of the time, chords most of the rest (docs/phase0.md).
STAGE_START = {
    Stage.READING: 0.0,
    Stage.BEATS: 0.03,
    Stage.CHORDS: 0.8,
    Stage.FINISHING: 0.97,
}

# Seconds of analysis per second of song, before any run has been measured on this machine
# (phase 0, 4 cores). Updated after each run with a moving average.
DEFAULT_SECONDS_PER_SONG_SECOND = {"standard": 0.04, "best": 1.6}

@dataclass(frozen=True)
class GivenBeats:
    """Beats and bar lines to use instead of finding them: the ones someone corrected by hand.
    ``bar_lines`` are indices into ``beats``; no bar lines (or no ``beats_per_bar``) means no
    meter."""

    beats: list[float]
    bar_lines: list[int] = field(default_factory=list)
    beats_per_bar: int | None = None
    name: str = "corrected by hand"  # for MadeWith.beats

    def to_json(self) -> dict:
        return {"beats": self.beats, "bar_lines": self.bar_lines,
                "beats_per_bar": self.beats_per_bar, "name": self.name}

    @classmethod
    def from_json(cls, d: dict) -> GivenBeats:
        return cls(
            beats=[float(t) for t in d["beats"]],
            bar_lines=[int(i) for i in d.get("bar_lines", [])],
            beats_per_bar=d.get("beats_per_bar"),
            name=str(d.get("name") or "corrected by hand"),
        )


ProgressFn = Callable[[Stage, float], None]
CancelFn = Callable[[], bool]


class Cancelled(Exception):
    """The analysis was cancelled by the user."""


class AnalysisError(Exception):
    """The analysis failed. The message is safe to show to users."""


class Analyzer(Protocol):
    name: str

    def analyze(
        self,
        audio_path: Path,
        quality: Quality,
        on_progress: ProgressFn,
        should_cancel: CancelFn,
        beats: GivenBeats | None = None,
    ) -> ChordSheet: ...


def noop_progress(stage: Stage, progress: float) -> None:
    pass


def never_cancel() -> bool:
    return False
