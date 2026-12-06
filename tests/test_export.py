"""Exports against golden files. Regenerate with: UPDATE_GOLDEN=1 pytest tests/test_export.py"""

import json
import os
from pathlib import Path

import pytest

from chordlark.export import ExportOptions, export, safe_filename
from chordlark.sheet import parse_sheet

GOLDEN = Path(__file__).parent / "fixtures" / "export"
SHEET = {
    "duration_s": 12.0,
    "tempo_bpm": 96.0,
    "beats_per_bar": 4,
    "bar_offset": 0,
    "key": {"tonic": "A", "mode": "major", "confidence": 0.7},
    # A one-beat pickup, then three bars of 4/4 at 120 BPM.
    "beats": [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5],
    "downbeats": [1.0, 3.0, 5.0],
    "chords": [
        {"start": 0.0, "end": 1.0, "label": "N"},
        {"start": 1.0, "end": 3.0, "label": "A:maj", "confidence": 0.9, "alts": [["F#:min", 0.05]]},
        {"start": 3.0, "end": 4.0, "label": "F#:min7", "confidence": 0.4},
        {"start": 4.0, "end": 5.0, "label": "D:maj/3", "confidence": 0.7},
        {"start": 5.0, "end": 12.0, "label": "E:7", "confidence": 0.8},
    ],
    "made_with": {"chords": "test"},
}
CASES = [
    ("plain", ExportOptions()),
    ("capo2-simple", ExportOptions(capo=2, simple=True)),
    ("transpose-1", ExportOptions(transpose=-1)),
]


@pytest.mark.parametrize("fmt", ["chordpro", "txt", "json"])
@pytest.mark.parametrize("name, opts", CASES, ids=[c[0] for c in CASES])
def test_golden(fmt, name, opts):
    out = export(parse_sheet(SHEET), fmt, "Test Song", opts)
    path = GOLDEN / f"{name}.{fmt}"
    if os.environ.get("UPDATE_GOLDEN"):
        path.write_text(out, encoding="utf-8")
    assert out == path.read_text(encoding="utf-8")


def test_json_export_is_a_valid_sheet():
    out = json.loads(export(parse_sheet(SHEET), "json", "T", ExportOptions(transpose=2)))
    sheet = parse_sheet(out["sheet"])
    assert sheet.chords[1].label == "B:maj"
    assert sheet.key.tonic == "B"


def test_no_bar_lines_lists_by_time():
    s = dict(SHEET, beats_per_bar=None)
    out = export(parse_sheet(s), "txt", "T", ExportOptions())
    assert "listed by time" in out
    assert "0:05" in out


def test_options_are_checked():
    with pytest.raises(ValueError):
        ExportOptions(transpose=7)
    with pytest.raises(ValueError):
        ExportOptions(capo=10)


def test_safe_filename():
    assert safe_filename("../../etc/passwd", "txt") == "etc_passwd.txt"
    assert safe_filename("Héllo wörld?", "cho") == "Héllo wörld.cho"
    assert safe_filename("", "json") == "song.json"
