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


# Two bars in A, then two in B flat (the model names every chord with sharps: A#, D#).
MODULATING = {
    "duration_s": 8.0,
    "tempo_bpm": 120.0,
    "beats_per_bar": 4,
    "key": {"tonic": "A", "mode": "major", "confidence": 0.8},
    "keys": [
        {"start": 0.0, "end": 4.0, "tonic": "A", "mode": "major"},
        {"start": 4.0, "end": 8.0, "tonic": "A#", "mode": "major"},
    ],
    "beats": [i * 0.5 for i in range(16)],
    "downbeats": [0.0, 2.0, 4.0, 6.0],
    "chords": [
        {"start": 0.0, "end": 2.0, "label": "A:maj"},
        {"start": 2.0, "end": 4.0, "label": "E:7"},
        {"start": 4.0, "end": 5.0, "label": "A#:maj"},
        {"start": 5.0, "end": 6.0, "label": "D#:maj"},
        {"start": 6.0, "end": 8.0, "label": "F:7/3"},
    ],
}


def test_chords_are_spelled_in_the_local_key():
    out = export(parse_sheet(MODULATING), "txt", "T", ExportOptions())
    assert "Key: A → Bb" in out
    assert "Key change: Bb" in out
    assert "A#" not in out and "D#" not in out
    assert "| Bb    .     Eb    .     |" in out
    assert "F7/A" in out
    # The change comes before bar 3, not before bar 1.
    lines = out.splitlines()
    change = next(i for i, line in enumerate(lines) if "Key change" in line)
    assert lines[change + 1].lstrip().startswith("3")


def test_chordpro_marks_the_key_change():
    out = export(parse_sheet(MODULATING), "chordpro", "T", ExportOptions(transpose=-1))
    keys = [line for line in out.splitlines() if line.startswith("{key:")]
    assert keys == ["{key: Ab}", "{key: A}"]
    assert out.count("{start_of_grid") == 2
    assert "| Ab . . . | Eb7 . . . |" in out
    assert "| A . D . | E7/G# . . . |" in out
    assert out.index("{key: A}") < out.index("| A . D .")


def test_json_transposes_every_key():
    out = json.loads(export(parse_sheet(MODULATING), "json", "T", ExportOptions(transpose=2)))
    sheet = parse_sheet(out["sheet"])
    assert [k.tonic for k in sheet.keys] == ["B", "C"]
    assert sheet.key.tonic == "B"
    assert [c["name"] for c in out["shapes"]][2:4] == ["C", "F"]


def _in_key(tonic: str) -> dict:
    """Two bars with the I, IV, V and iii chords of a major key on C♯ / D♭ or B / C♭."""
    pc = {"C#": 1, "Db": 1, "B": 11, "Cb": 11}[tonic]
    names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
    return {
        "duration_s": 4.0,
        "tempo_bpm": 120.0,
        "beats_per_bar": 4,
        "key": {"tonic": tonic, "mode": "major", "confidence": 1.0},
        "beats": [i * 0.5 for i in range(8)],
        "downbeats": [0.0, 2.0],
        "chords": [
            {"start": 0.0, "end": 1.0, "label": f"{names[pc]}:maj"},
            {"start": 1.0, "end": 2.0, "label": f"{names[(pc + 5) % 12]}:maj"},
            {"start": 2.0, "end": 3.0, "label": f"{names[(pc + 7) % 12]}:7"},
            {"start": 3.0, "end": 4.0, "label": f"{names[(pc + 4) % 12]}:min"},
        ],
    }


@pytest.mark.parametrize("tonic, key, chords", [
    ("Db", "Db", "| Db . Gb . | Ab7 . Fm . |"),
    ("C#", "C#", "| C# . F# . | G#7 . E#m . |"),
    ("B", "B", "| B . E . | F#7 . D#m . |"),
    ("Cb", "Cb", "| Cb . Fb . | Gb7 . Ebm . |"),
])
def test_keys_with_two_names_are_written_as_chosen(tonic, key, chords):
    out = export(parse_sheet(_in_key(tonic)), "chordpro", "T", ExportOptions())
    assert f"{{key: {key}}}" in out
    assert chords in out


def test_a_key_with_two_names_stays_that_way_when_transposed():
    out = json.loads(export(parse_sheet(_in_key("C#")), "json", "T", ExportOptions(transpose=5)))
    assert out["sheet"]["key"]["tonic"] == "F#"  # up a fourth: F♯, not G♭
    out = json.loads(export(parse_sheet(_in_key("Db")), "json", "T", ExportOptions(transpose=5)))
    assert out["sheet"]["key"]["tonic"] == "Gb"
    txt = export(parse_sheet(_in_key("Cb")), "txt", "T", ExportOptions(transpose=-5))
    assert "Key: Gb" in txt
