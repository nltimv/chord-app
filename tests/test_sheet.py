import json

import pytest

from chordlark.sheet import ChordSheet, SheetError, chord_at, key_at, parse_sheet


def base(**over):
    d = {
        "version": 1,
        "duration_s": 10.0,
        "tempo_bpm": 120.0,
        "beats_per_bar": 4,
        "bar_offset": 0,
        "key": {"tonic": "G", "mode": "major", "confidence": 0.7},
        "beats": [0.5, 1.0, 1.5, 2.0, 2.5],
        "downbeats": [0.5, 2.5],
        "chords": [
            {"start": 0.0, "end": 2.5, "label": "G:maj", "confidence": 0.8,
             "alts": [["E:min", 0.1]]},
            {"start": 2.5, "end": 10.0, "label": "D:maj", "confidence": 0.6, "alts": []},
        ],
        "sections": [],
        "made_with": {"chords": "btc-cl-170", "beats": "beat_this final0"},
    }
    d.update(over)
    return d


def test_valid_sheet_round_trips():
    s = parse_sheet(json.dumps(base()))
    assert isinstance(s, ChordSheet)
    assert parse_sheet(s.model_dump_json()) == s


@pytest.mark.parametrize(
    "over, words",
    [
        ({"beats": [1.0, 0.5]}, "sorted"),
        ({"beats": [0.5, 0.5]}, "sorted"),
        ({"beats": [0.5, 11.0]}, "inside"),
        ({"downbeats": [0.7]}, "downbeat"),
        ({"chords": [{"start": 0, "end": 11, "label": "G:maj"}]}, "inside"),
        ({"chords": [{"start": 0, "end": 3, "label": "G:maj"},
                     {"start": 2, "end": 4, "label": "C:maj"}]}, "overlap"),
        ({"chords": [{"start": 2, "end": 2, "label": "G:maj"}]}, "end after"),
        ({"chords": [{"start": 0, "end": 2, "label": "G:min9"}]}, "label"),
        ({"chords": [{"start": 0, "end": 2, "label": "G:maj", "alts": [["Q", 0.1]]}]}, "label"),
        ({"key": {"tonic": "H", "mode": "major", "confidence": 0.5}}, "note"),
        ({"keys": [{"start": 0, "end": 6, "tonic": "G", "mode": "major"},
                   {"start": 5, "end": 10, "tonic": "Ab", "mode": "major"}]}, "overlap"),
        ({"keys": [{"start": 0, "end": 10, "tonic": "G", "mode": "dorian"}]}, "mode"),
        ({"beats_per_bar": 1}, "beats_per_bar"),
        ({"version": 2}, "version"),
        ({"surprise": True}, "surprise"),
    ],
)
def test_invalid_sheets(over, words):
    with pytest.raises(SheetError) as e:
        parse_sheet(base(**over))
    assert words.lower() in str(e.value).lower()


def test_limits():
    with pytest.raises(SheetError, match="beats"):
        parse_sheet(base(duration_s=3000, beats=[i * 0.1 for i in range(1, 20002)],
                         downbeats=[]))
    chords = [{"start": i, "end": i + 1, "label": "C:maj"} for i in range(5001)]
    with pytest.raises(SheetError, match="chords"):
        parse_sheet(base(duration_s=6000, chords=chords))
    with pytest.raises(SheetError, match="too large"):
        parse_sheet(b" " * (2 * 1024 * 1024 + 1))


def test_not_json():
    with pytest.raises(SheetError, match="JSON"):
        parse_sheet(b"{nope")


def test_chord_at():
    s = parse_sheet(base())
    assert chord_at(s.chords, 0.0).label == "G:maj"
    assert chord_at(s.chords, 2.5).label == "D:maj"
    assert chord_at(s.chords, 2.49).label == "G:maj"
    assert chord_at(s.chords, 10.5) is None


def test_key_at():
    s = parse_sheet(base())
    assert key_at(s, 3.0).tonic == "G"  # no changes: the song's key
    s = parse_sheet(base(keys=[{"start": 0, "end": 5, "tonic": "G", "mode": "major"},
                               {"start": 5, "end": 10, "tonic": "Ab", "mode": "major"}]))
    assert key_at(s, 4.99).tonic == "G"
    assert key_at(s, 5.0).tonic == "Ab"
    assert key_at(s, 10.0).tonic == "G"  # past the end: the main key
