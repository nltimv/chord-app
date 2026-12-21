"""The chord sheet: the result of an analysis, and what users edit (plan §6).

Mirrored as a TypeScript type in ``web/src/lib/types.ts``.
"""

from __future__ import annotations

import bisect
import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from . import theory

MAX_SHEET_BYTES = 2 * 1024 * 1024
MAX_BEATS = 20_000
MAX_CHORDS = 5_000
MAX_SECTIONS = 500
MAX_KEY_REGIONS = 100
LOW_CONFIDENCE = 0.5  # chords below this are subtly marked in the UI
TIME_TOLERANCE = 1e-3  # seconds
SECTION_NAMES = (
    "Intro", "Verse", "Pre-chorus", "Chorus", "Bridge", "Solo", "Instrumental", "Outro",
)  # fmt: skip


class SheetError(ValueError):
    """The sheet is invalid. The message is safe to show to users."""


class Key(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tonic: str
    mode: Literal["major", "minor"]
    confidence: float = Field(ge=0, le=1)

    @field_validator("tonic")
    @classmethod
    def _tonic(cls, v: str) -> str:
        theory.parse_note(v)
        return v

    @property
    def tonic_pc(self) -> int:
        return theory.parse_note(self.tonic)

    @property
    def spelling(self) -> theory.Spelling:
        """C♯ or D♭ major, for a key with two names (see theory.key_spelling)."""
        return theory.key_spelling(self.tonic, self.mode)


class KeyRegion(BaseModel):
    """A part of the song in its own key (only when the key changes)."""

    model_config = ConfigDict(extra="forbid")

    start: float = Field(ge=0)
    end: float = Field(ge=0)
    tonic: str
    mode: Literal["major", "minor"]
    confidence: float = Field(default=1.0, ge=0, le=1)

    @field_validator("tonic")
    @classmethod
    def _tonic(cls, v: str) -> str:
        theory.parse_note(v)
        return v

    @property
    def tonic_pc(self) -> int:
        return theory.parse_note(self.tonic)

    @property
    def spelling(self) -> theory.Spelling:
        """C♯ or D♭ major, for a key with two names (see theory.key_spelling)."""
        return theory.key_spelling(self.tonic, self.mode)


class ChordSegment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: float = Field(ge=0)
    end: float = Field(ge=0)
    label: str
    confidence: float = Field(default=1.0, ge=0, le=1)
    alts: list[tuple[str, float]] = Field(default_factory=list, max_length=5)

    @field_validator("label")
    @classmethod
    def _label(cls, v: str) -> str:
        if not theory.is_valid_label(v):
            raise ValueError(f"unknown chord label {v!r}")
        return v

    @field_validator("alts")
    @classmethod
    def _alts(cls, v: list[tuple[str, float]]) -> list[tuple[str, float]]:
        for label, p in v:
            if not theory.is_valid_label(label):
                raise ValueError(f"unknown chord label {label!r}")
            if not 0 <= p <= 1:
                raise ValueError("alternative probabilities must be between 0 and 1")
        return v


class Section(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: float = Field(ge=0)
    end: float = Field(ge=0)
    name: str = Field(min_length=1, max_length=40)


class MadeWith(BaseModel):
    model_config = ConfigDict(extra="forbid")

    chords: str | None = None
    beats: str | None = None
    separation: str | None = None
    helper: str | None = None


class ChordSheet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    duration_s: float = Field(gt=0, le=6 * 3600)
    tempo_bpm: float | None = Field(default=None, gt=0, le=400)
    # What A above middle C is tuned to in the recording (standard: 440), as found with the
    # chords; None in sheets from before 0.4.
    tuning_hz: float | None = Field(default=None, ge=400, le=480)
    beats_per_bar: int | None = Field(default=None, ge=2, le=12)
    bar_offset: int = Field(default=0, ge=-11, le=11)
    key: Key | None = None  # the main key (where the key changes: the one most of the song is in)
    keys: list[KeyRegion] = Field(default_factory=list)  # empty when the song keeps one key
    beats: list[float] = Field(default_factory=list)
    downbeats: list[float] = Field(default_factory=list)
    chords: list[ChordSegment] = Field(default_factory=list)
    sections: list[Section] = Field(default_factory=list)
    made_with: MadeWith = Field(default_factory=MadeWith)

    @model_validator(mode="after")
    def _check(self) -> ChordSheet:
        d = self.duration_s
        tol = TIME_TOLERANCE
        if len(self.beats) > MAX_BEATS:
            raise ValueError(f"too many beats (at most {MAX_BEATS})")
        if len(self.chords) > MAX_CHORDS:
            raise ValueError(f"too many chords (at most {MAX_CHORDS})")
        if len(self.sections) > MAX_SECTIONS:
            raise ValueError(f"too many sections (at most {MAX_SECTIONS})")
        if len(self.keys) > MAX_KEY_REGIONS:
            raise ValueError(f"too many key changes (at most {MAX_KEY_REGIONS})")
        _check_times(self.beats, d, "beats")
        _check_times(self.downbeats, d, "downbeats")
        for t in self.downbeats:
            i = bisect.bisect_left(self.beats, t - tol)
            if i >= len(self.beats) or abs(self.beats[i] - t) > tol:
                raise ValueError("every downbeat must also be a beat")
        _check_segments(self.chords, d, "chords")
        _check_segments(self.sections, d, "sections")
        _check_segments(self.keys, d, "key regions")
        return self


def _check_times(times: list[float], duration: float, what: str) -> None:
    prev = -1.0
    for t in times:
        if not (0 <= t <= duration + TIME_TOLERANCE):
            raise ValueError(f"{what} must be inside the song")
        if t <= prev:
            raise ValueError(f"{what} must be sorted and must not repeat")
        prev = t


def _check_segments(segs: list, duration: float, what: str) -> None:
    prev_end = 0.0
    for s in segs:
        if s.end <= s.start:
            raise ValueError(f"{what} must end after they start")
        if s.end > duration + TIME_TOLERANCE:
            raise ValueError(f"{what} must be inside the song")
        if s.start < prev_end - TIME_TOLERANCE:
            raise ValueError(f"{what} must be sorted and must not overlap")
        prev_end = s.end


def parse_sheet(data: bytes | str | dict) -> ChordSheet:
    """Validate untrusted sheet data (analysis output or a user's edit)."""
    if isinstance(data, (bytes, str)):
        raw = data.encode() if isinstance(data, str) else data
        if len(raw) > MAX_SHEET_BYTES:
            raise SheetError("The chord sheet is too large (at most 2 MB).")
        try:
            data = json.loads(raw)
        except ValueError as e:
            raise SheetError("The chord sheet is not valid JSON.") from e
    elif len(json.dumps(data)) > MAX_SHEET_BYTES:
        raise SheetError("The chord sheet is too large (at most 2 MB).")
    try:
        return ChordSheet.model_validate(data)
    except ValueError as e:
        raise SheetError(_plain_error(e)) from e


def _plain_error(e: ValueError) -> str:
    errors = getattr(e, "errors", None)
    if callable(errors):
        first = errors()[0]
        loc = ".".join(str(p) for p in first.get("loc", ()))
        msg = first.get("msg", "invalid value").removeprefix("Value error, ")
        return f"The chord sheet is not valid: {msg}" + (f" ({loc})" if loc else "")
    return f"The chord sheet is not valid: {e}"


def dump_sheet(sheet: ChordSheet) -> str:
    return sheet.model_dump_json()


# ---------------------------------------------------------------------------------------------
# Bars. The same rule is in web/src/lib/bars.ts (shared cases in tests/fixtures).


def downbeat_indices(beats: list[float], downbeats: list[float]) -> list[int]:
    out = []
    for t in downbeats:
        i = bisect.bisect_left(beats, t - TIME_TOLERANCE)
        if i < len(beats) and abs(beats[i] - t) <= TIME_TOLERANCE:
            out.append(i)
    return out


def compute_bars(
    n_beats: int, downbeat_idx: list[int], beats_per_bar: int | None, bar_offset: int
) -> list[tuple[int, int, int]]:
    """Bars as (first beat index, end beat index exclusive, bar number).

    Bar lines sit at the downbeats, each moved by ``bar_offset`` beats. Beats before the first
    bar line form a pickup, numbered 0. With no meter (``beats_per_bar`` None) or no downbeats
    there are no bars.
    """
    if not beats_per_bar or not downbeat_idx or n_beats <= 0:
        return []
    starts = sorted({d + bar_offset for d in downbeat_idx if 0 <= d + bar_offset < n_beats})
    if not starts:
        return []
    bars: list[tuple[int, int, int]] = []
    number = 1
    if starts[0] > 0:
        bars.append((0, starts[0], 0))
    for i, s in enumerate(starts):
        end = starts[i + 1] if i + 1 < len(starts) else n_beats
        bars.append((s, end, number))
        number += 1
    return bars


def sheet_bars(sheet: ChordSheet) -> list[tuple[int, int, int]]:
    return compute_bars(
        len(sheet.beats),
        downbeat_indices(sheet.beats, sheet.downbeats),
        sheet.beats_per_bar,
        sheet.bar_offset,
    )


def key_at(sheet: ChordSheet, t: float) -> Key | KeyRegion | None:
    """The key at time t: its key region if the key changes, otherwise the song's key."""
    for k in sheet.keys:
        if k.start - TIME_TOLERANCE <= t < k.end - TIME_TOLERANCE / 2:
            return k
    return sheet.key


def chord_at(chords: list[ChordSegment], t: float) -> ChordSegment | None:
    """The chord sounding at time t (binary search)."""
    starts = [c.start for c in chords]
    i = bisect.bisect_right(starts, t + TIME_TOLERANCE) - 1
    if i >= 0 and chords[i].end > t + TIME_TOLERANCE / 2:
        return chords[i]
    return None
