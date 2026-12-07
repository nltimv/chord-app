"""How well are chords found? ``chordlark eval``.

Scores the chords found for songs whose right chords are known: the songs you marked as checked
in the app (``--library``), or a folder of audio files with ``.lab`` files of the same name (Harte
chord labels, as in the Isophonics and Billboard datasets). With ``--compare`` it tries several
ways of finding chords side by side. Runs offline, with the app's own dependencies.

Scores are the share of the song's time where the chord found is right, in several ways:

- ``simple``: as shown with Simple chords on (major or minor, no extras, no bass note). If you
  checked your songs with Simple chords on, this is the score that means something.
- ``majmin``: root and major/minor, the usual research measure (chords that are neither major
  nor minor, such as sus4 or dim, are left out).
- ``root``: just the root.
- ``exact``: root and chord type (7, maj7, sus4, ...), without the bass note.
- ``bass``: root, chord type and bass note.
"""

from __future__ import annotations

import bisect
import re
import sys
import time
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import TextIO

from . import theory

AUDIO_EXT = {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".opus", ".webm", ".mp4"}
METRICS = ("simple", "majmin", "root", "exact", "bass")

MAJOR_FAMILY = frozenset({"maj", "maj6", "maj7", "7"})
MINOR_FAMILY = frozenset({"min", "min6", "min7", "minmaj7"})
# Chord types outside Chordlark's vocabulary, as the nearest one it has.
NEAREST_QUALITY = {
    "": "maj", "5": "X", "1": "X",
    "9": "7", "11": "7", "13": "7", "7sus4": "sus4", "sus": "sus4",
    "maj9": "maj7", "maj11": "maj7", "maj13": "maj7", "add9": "maj", "6/9": "maj6",
    "min9": "min7", "min11": "min7", "min13": "min7", "minmaj9": "minmaj7", "madd9": "min",
    "hdim": "hdim7", "dim9": "dim7",
}
_HARTE = re.compile(r"^([A-G][#b]*)(?::([^/(]*))?(?:\(([^)]*)\))?(?:/(.+))?$")


def to_vocab(label: str) -> str:
    """A Harte label from a reference file as the nearest label in Chordlark's vocabulary:
    C:9 → C:7, C:maj(9) → C:maj, C:(1,b3,5) → C:min; "X" where there's no near one."""
    label = label.strip()
    if label in ("N", "X", ""):
        return label or "N"
    if theory.is_valid_label(label):
        return theory.normalize_label(label)
    m = _HARTE.match(label)
    if not m:
        return "X"
    root_s, quality, intervals, bass = m.groups()
    quality = (quality or "").strip()
    if not quality and intervals:
        degrees = {d.strip() for d in intervals.split(",")}
        if {"3", "5"} <= degrees:
            quality = "maj"
        elif {"b3", "5"} <= degrees:
            quality = "min"
        else:
            return "X"
    quality = NEAREST_QUALITY.get(quality, quality)
    if quality not in theory.SUFFIX:
        return "X"
    try:
        root = theory.parse_note(root_s)
    except theory.ChordLabelError:
        return "X"
    bass_iv = theory.DEGREE_SEMITONES.get((bass or "").strip())
    return theory.to_label(theory.Chord(root, quality, bass_iv or None))


def _family(quality: str | None) -> str:
    return "maj" if quality in MAJOR_FAMILY else "min" if quality in MINOR_FAMILY else "other"


def same(metric: str, ref: str, est: str) -> bool | None:
    """Is ``est`` right for ``ref`` by this metric? None where the metric leaves ``ref`` out."""
    r, e = theory.parse(ref), theory.parse(est)
    if r.special == "X":
        return None
    if r.special == "N" or e.special:
        if metric == "majmin" and r.special is None and _family(r.quality) == "other":
            return None
        return r.special == e.special
    if metric == "simple":
        return theory.simplify_chord(r) == theory.simplify_chord(e)
    if metric == "majmin":
        fam = _family(r.quality)
        return None if fam == "other" else (r.root == e.root and fam == _family(e.quality))
    if metric == "root":
        return r.root == e.root
    if metric == "exact":
        return r.root == e.root and r.quality == e.quality
    return r.root == e.root and r.quality == e.quality and r.bass == e.bass


Chords = Sequence[tuple[float, float, str]]


def _label_at(chords: Chords, starts: list[float], t: float) -> str:
    i = bisect.bisect_right(starts, t) - 1
    return chords[i][2] if i >= 0 and chords[i][1] > t else "N"


def score(ref: Chords, est: Chords, start: float, end: float) -> dict[str, tuple[float, float]]:
    """Seconds right and seconds counted per metric, between ``start`` and ``end``. Where either
    side has no chord listed, it counts as "no chord"."""
    ref = sorted(ref)
    est = sorted(est)
    cuts = sorted({start, end, *(t for c in (*ref, *est) for t in c[:2] if start < t < end)})
    rs, es = [c[0] for c in ref], [c[0] for c in est]
    out = {m: [0.0, 0.0] for m in METRICS}
    for a, b in zip(cuts, cuts[1:], strict=False):
        mid = (a + b) / 2
        r, e = _label_at(ref, rs, mid), _label_at(est, es, mid)
        for m in METRICS:
            ok = same(m, r, e)
            if ok is not None:
                out[m][1] += b - a
                out[m][0] += (b - a) if ok else 0.0
    return {m: (v[0], v[1]) for m, v in out.items()}


# ---------------------------------------------------------------------------------------------
# Songs with known chords


@dataclass
class Case:
    name: str
    audio: Path
    chords: list[tuple[float, float, str]]  # the right chords, in Chordlark's vocabulary


def read_lab(path: Path) -> list[tuple[float, float, str]]:
    out = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.split()
        if len(parts) >= 3:
            out.append((float(parts[0]), float(parts[1]), to_vocab(parts[2])))
    return out


def folder_cases(directory: Path) -> list[Case]:
    """Audio files with a .lab file of the same name."""
    cases = []
    for audio in sorted(directory.iterdir()):
        lab = audio.with_suffix(".lab")
        if audio.suffix.lower() in AUDIO_EXT and lab.is_file():
            cases.append(Case(audio.name, audio, read_lab(lab)))
    return cases


def library_cases(db, media_dir: Path) -> list[Case]:
    """The songs marked as checked in the app, with their saved chords as the right ones."""
    from .sheet import parse_sheet

    rows = db.query(
        "SELECT songs.title, songs.audio_path, edits.sheet FROM edits "
        "JOIN songs ON songs.id = edits.song_id "
        "WHERE edits.checked = 1 AND edits.sheet IS NOT NULL ORDER BY songs.title"
    )
    cases = []
    for r in rows:
        sheet = parse_sheet(r["sheet"])
        cases.append(Case(r["title"], media_dir / r["audio_path"],
                          [(c.start, c.end, c.label) for c in sheet.chords]))
    return cases


# ---------------------------------------------------------------------------------------------
# Running and reporting


def compare_variants(quality: str) -> dict:
    """The ways of finding chords ``--compare`` tries: as before the accuracy work, each change on
    its own (including two that no level uses, because they did not help on the test songs: they
    may on yours), and the level as it is now."""
    from dataclasses import replace

    from .analysis.base import Quality
    from .analysis.pipeline import BEFORE, LEVELS

    return {
        "before": BEFORE,
        "+ tuning": replace(BEFORE, tuning=True),
        "+ two models": replace(BEFORE, models=("btc-cl", "btc")),
        "+ shifted": replace(BEFORE, shifts=(-1, 0, 1)),
        "+ repeats": replace(BEFORE, repeats=True),
        f"{quality} now": LEVELS[Quality(quality)],
    }


@dataclass
class Report:
    variants: list[str]
    songs: list[dict] = field(default_factory=list)
    totals: dict[str, dict[str, list[float]]] = field(default_factory=dict)
    seconds: dict[str, float] = field(default_factory=dict)

    def add(self, name: str, variant: str, scores: Mapping[str, tuple[float, float]]) -> None:
        t = self.totals.setdefault(variant, {m: [0.0, 0.0] for m in METRICS})
        for m, (right, counted) in scores.items():
            t[m][0] += right
            t[m][1] += counted
        self.songs.append({"song": name, "variant": variant,
                           **{m: _ratio(r, c) for m, (r, c) in scores.items()}})

    def overall(self) -> dict[str, dict[str, float | None]]:
        return {v: {m: _ratio(*t[m]) for m in METRICS} for v, t in self.totals.items()}

    def table(self) -> str:
        overall = self.overall()
        width = max(len(v) for v in self.variants) + 2
        lines = [f"{'':<{width}}" + "".join(f"{m:>9}" for m in METRICS)]
        for v in self.variants:
            row = overall.get(v, {})
            lines.append(f"{v:<{width}}" + "".join(
                f"{_pct(row.get(m)):>9}" for m in METRICS))
        return "\n".join(lines)


def _ratio(right: float, counted: float) -> float | None:
    return round(right / counted, 4) if counted > 0 else None


def _pct(x: float | None) -> str:
    return "–" if x is None else f"{100 * x:.1f}%"


def evaluate(cases: Iterable[Case], analyzer, quality: str, variants: Mapping[str, object] | None,
             out: TextIO = sys.stderr) -> Report:
    """Analyse every case (once per variant, sharing what the variants have in common) and score
    it. ``variants`` maps names to ChordSettings; None scores the level's own settings only."""
    from .analysis.base import Quality, never_cancel, noop_progress

    q = Quality(quality)
    names = list(variants) if variants else [quality]
    report = Report(names)
    for case in cases:
        if not case.audio.is_file():
            print(f"{case.name}: audio file missing, left out", file=out)
            continue
        t0 = time.perf_counter()
        if variants and hasattr(analyzer, "analyze_variants"):
            sheets = analyzer.analyze_variants(case.audio, q, variants)
        else:
            sheet = analyzer.analyze(case.audio, q, noop_progress, never_cancel)
            sheets = {n: sheet for n in names}
        report.seconds[case.name] = round(time.perf_counter() - t0, 2)
        line = []
        for name in names:
            sheet = sheets[name]
            est = [(c.start, c.end, c.label) for c in sheet.chords]
            scores = score(case.chords, est, 0.0, sheet.duration_s)
            report.add(case.name, name, scores)
            r, c = scores["simple"]
            line.append(f"{name} {_pct(_ratio(r, c))}")
        print(f"{case.name}: simple chords " + ", ".join(line), file=out)
    return report
