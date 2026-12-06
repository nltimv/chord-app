"""Exports: ChordPro (bar-grid chart), plain text and JSON. The API and the CLI share this code."""

from __future__ import annotations

import json
from dataclasses import dataclass

from . import theory
from .sheet import ChordSegment, ChordSheet, chord_at, sheet_bars

FORMATS = ("chordpro", "txt", "json")
MEDIA_TYPES = {
    "chordpro": "application/vnd.chordpro; charset=utf-8",
    "txt": "text/plain; charset=utf-8",
    "json": "application/json",
}
EXTENSIONS = {"chordpro": "cho", "txt": "txt", "json": "json"}
ACCURACY_NOTE = "Chords detected automatically by Chordlark. Some may be wrong."
BARS_PER_LINE = 4


@dataclass(frozen=True)
class ExportOptions:
    transpose: int = 0
    capo: int = 0
    simple: bool = False

    def __post_init__(self) -> None:
        if not -6 <= self.transpose <= 6:
            raise ValueError("transpose must be between -6 and 6")
        if not 0 <= self.capo <= 9:
            raise ValueError("capo must be between 0 and 9")


def _shape_key(sheet: ChordSheet, opts: ExportOptions) -> tuple[int | None, theory.Mode | None]:
    """The key the displayed chord shapes are in (spelling follows it)."""
    if not sheet.key:
        return None, None
    return (sheet.key.tonic_pc + opts.transpose - opts.capo) % 12, sheet.key.mode


def chord_name(label: str, sheet: ChordSheet, opts: ExportOptions, unicode: bool = False) -> str:
    tonic, mode = _shape_key(sheet, opts)
    shown = theory.display_label(label, transpose=opts.transpose, capo=opts.capo,
                                 simple=opts.simple)
    return theory.format_chord(shown, tonic, mode, unicode=unicode)


def sounding_key_name(sheet: ChordSheet, opts: ExportOptions, unicode: bool = False) -> str | None:
    if not sheet.key:
        return None
    return theory.format_key((sheet.key.tonic_pc + opts.transpose) % 12, sheet.key.mode, unicode)


def _fmt_time(t: float) -> str:
    m, s = divmod(int(t), 60)
    return f"{m}:{s:02d}"


def bar_cells(sheet: ChordSheet, opts: ExportOptions) -> list[tuple[int, list[str]]]:
    """Each bar as (bar number, cells). A cell holds a chord name where the chord changes (and at
    the start of every bar), otherwise '.'."""
    bars = sheet_bars(sheet)
    out = []
    prev_label = None
    for start, end, number in bars:
        cells = []
        for i in range(start, end):
            c = chord_at(sheet.chords, sheet.beats[i])
            label = c.label if c else "N"
            name = chord_name(label, sheet, opts)
            if i == start or label != prev_label:
                cells.append(name)
            else:
                cells.append(".")
            prev_label = label
        out.append((number, cells))
    return out


def _edge_chords(sheet: ChordSheet) -> tuple[list[ChordSegment], list[ChordSegment]]:
    """Chords (other than N) entirely before the first beat or after the last one."""
    if not sheet.beats:
        return [], []
    first, last = sheet.beats[0], sheet.beats[-1]
    before = [c for c in sheet.chords if c.end <= first + 1e-3 and c.label != "N"]
    after = [c for c in sheet.chords if c.start > last + 1e-3 and c.label != "N"]
    return before, after


def _header(sheet: ChordSheet, opts: ExportOptions) -> list[str]:
    parts = []
    key = sounding_key_name(sheet, opts)
    if key:
        parts.append(f"Key: {key}")
    if sheet.tempo_bpm:
        parts.append(f"{round(sheet.tempo_bpm)} BPM")
    if sheet.beats_per_bar:
        parts.append(f"{sheet.beats_per_bar}/4")
    if opts.capo:
        parts.append(f"Capo {opts.capo} (chords shown as you play them)")
    if opts.simple:
        parts.append("simple chords")
    return parts


def to_text(sheet: ChordSheet, title: str, opts: ExportOptions) -> str:
    lines = [title, " · ".join(_header(sheet, opts)), ACCURACY_NOTE, ""]
    bars = bar_cells(sheet, opts)
    before, after = _edge_chords(sheet)
    if bars:
        width = max(4, max((len(c) for _, cells in bars for c in cells), default=1) + 2)
        if before:
            lines.append("Before the first beat: " + " ".join(
                chord_name(c.label, sheet, opts) for c in before))
        rows = []
        if bars[0][0] == 0:  # the pickup gets its own line
            rows.append(("pickup", bars[:1]))
            bars = bars[1:]
        rows += [(str(bars[i][0]), bars[i : i + BARS_PER_LINE])
                 for i in range(0, len(bars), BARS_PER_LINE)]
        for label, group in rows:
            row = "".join("| " + "".join(c.ljust(width) for c in cells) for _, cells in group)
            lines.append(f"{label:>6}  {row}|")
        if after:
            lines.append("After the last beat: " + " ".join(
                chord_name(c.label, sheet, opts) for c in after))
    else:
        if sheet.beats:
            lines.append("No bar lines were found; chords are listed by time.")
        for c in sheet.chords:
            lines.append(f"{_fmt_time(c.start):>6}  {chord_name(c.label, sheet, opts)}")
    return "\n".join(lines).rstrip() + "\n"


def _chordpro_escape(s: str) -> str:
    return s.replace("{", "(").replace("}", ")").replace("\n", " ")


def to_chordpro(sheet: ChordSheet, title: str, opts: ExportOptions) -> str:
    lines = [f"{{title: {_chordpro_escape(title)}}}"]
    key = sounding_key_name(sheet, opts)
    if key:
        lines.append(f"{{key: {key}}}")
    if sheet.tempo_bpm:
        lines.append(f"{{tempo: {round(sheet.tempo_bpm)}}}")
    if sheet.beats_per_bar:
        lines.append(f"{{time: {sheet.beats_per_bar}/4}}")
    if opts.capo:
        lines.append(f"{{capo: {opts.capo}}}")
        lines.append(f"{{comment: Capo {opts.capo}: chords are shown as you play them}}")
    lines.append(f"{{comment: {ACCURACY_NOTE}}}")
    bars = bar_cells(sheet, opts)
    before, after = _edge_chords(sheet)
    if bars:
        if before:
            lines.append("{comment: Before the first beat}")
            lines.append(" ".join(f"[{chord_name(c.label, sheet, opts)}]" for c in before))
        bpb = sheet.beats_per_bar or 4
        lines.append(f"{{start_of_grid: shape=\"{BARS_PER_LINE}x{bpb}\"}}")
        for i in range(0, len(bars), BARS_PER_LINE):
            group = bars[i : i + BARS_PER_LINE]
            lines.append("| " + " | ".join(" ".join(cells) for _, cells in group) + " |")
        lines.append("{end_of_grid}")
        if after:
            lines.append("{comment: After the last beat}")
            lines.append(" ".join(f"[{chord_name(c.label, sheet, opts)}]" for c in after))
    else:
        lines.append("{comment: No bar lines were found; chords are listed in order}")
        names = [chord_name(c.label, sheet, opts) for c in sheet.chords]
        for i in range(0, len(names), 8):
            lines.append(" ".join(f"[{n}]" for n in names[i : i + 8]))
    return "\n".join(lines) + "\n"


def transformed_sheet(sheet: ChordSheet, opts: ExportOptions) -> ChordSheet:
    """The sheet with transpose and simple applied to every label (sounding pitch, no capo)."""
    def tr(label: str) -> str:
        return theory.display_label(label, transpose=opts.transpose, simple=opts.simple)

    data = sheet.model_dump()
    for c in data["chords"]:
        c["label"] = tr(c["label"])
        alts: dict[str, float] = {}
        for lab, p in c["alts"]:
            t = tr(lab)
            if t != c["label"]:
                alts[t] = round(alts.get(t, 0.0) + p, 3)
        c["alts"] = sorted(alts.items(), key=lambda kv: -kv[1])[:3]
    if sheet.key and opts.transpose:
        pc = (sheet.key.tonic_pc + opts.transpose) % 12
        data["key"]["tonic"] = theory.format_note(pc, pc, sheet.key.mode, unicode=False)
    return ChordSheet.model_validate(data)


def to_json(sheet: ChordSheet, title: str, opts: ExportOptions) -> str:
    out = transformed_sheet(sheet, opts)
    doc = {
        "title": title,
        "transpose": opts.transpose,
        "capo": opts.capo,
        "simple": opts.simple,
        "note": ACCURACY_NOTE,
        "shapes": [
            {"start": c.start, "end": c.end, "name": chord_name(c.label, sheet, opts)}
            for c in sheet.chords
        ],
        "sheet": json.loads(out.model_dump_json()),
    }
    return json.dumps(doc, indent=2, ensure_ascii=False) + "\n"


def export(sheet: ChordSheet, fmt: str, title: str, opts: ExportOptions) -> str:
    if fmt == "chordpro":
        return to_chordpro(sheet, title, opts)
    if fmt == "txt":
        return to_text(sheet, title, opts)
    if fmt == "json":
        return to_json(sheet, title, opts)
    raise ValueError(f"unknown export format {fmt!r}")


def safe_filename(title: str, ext: str) -> str:
    keep = "".join(ch if ch.isalnum() or ch in " -_." else "_" for ch in title).strip(" ._")
    return f"{(keep or 'song')[:80]}.{ext}"
