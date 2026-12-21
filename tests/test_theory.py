import json
import math
from pathlib import Path

import pytest

from chordlark import theory
from chordlark.sheet import compute_bars

CASES = json.loads((Path(__file__).parent / "fixtures" / "theory_cases.json").read_text())


def _key(k):
    """A key's tonic (pitch class), mode, and how it is written (C♯ or D♭ major)."""
    if k is None:
        return None, None, None
    return theory.parse_note(k["tonic"]), k["mode"], theory.key_spelling(k["tonic"], k["mode"])


@pytest.mark.parametrize("case", CASES["format"], ids=lambda c: f"{c['label']}-{c['key']}")
def test_format(case):
    tonic, mode, spelling = _key(case["key"])
    got = theory.format_chord(case["label"], tonic, mode, unicode=case["unicode"],
                              spelling=spelling)
    assert got == case["expected"]


@pytest.mark.parametrize("label", CASES["invalid"])
def test_invalid(label):
    assert not theory.is_valid_label(label)
    with pytest.raises(theory.ChordLabelError):
        theory.parse(label)


@pytest.mark.parametrize("case", CASES["key_name"], ids=lambda c: c["expected"])
def test_key_name(case):
    got = theory.format_key(case["tonic"], case["mode"], spelling=case.get("spelling"))
    assert got == case["expected"]


@pytest.mark.parametrize("case", CASES["key_spelling"], ids=lambda c: f"{c['tonic']}-{c['mode']}")
def test_key_spelling(case):
    assert theory.key_spelling(case["tonic"], case["mode"]) == case["expected"]


@pytest.mark.parametrize("case", CASES["transpose"], ids=lambda c: f"{c['label']}{c['semitones']}")
def test_transpose(case):
    assert theory.transpose_label(case["label"], case["semitones"]) == case["expected"]


@pytest.mark.parametrize("case", CASES["simplify"], ids=lambda c: c["label"])
def test_simplify(case):
    assert theory.simplify_label(case["label"]) == case["expected"]


@pytest.mark.parametrize("case", CASES["capo"], ids=lambda c: str(c["capo"]))
def test_capo(case):
    s = theory.suggest_capo([(lab, dur) for lab, dur in case["chords"]])
    assert s.capo == case["capo"]
    assert s.shapes == case["shapes"]


@pytest.mark.parametrize("case", CASES["display"], ids=lambda c: c["label"])
def test_display(case):
    tonic, mode, spelling = _key(case["key"])
    if tonic is not None:
        tonic = (tonic + case["transpose"] - case["capo"]) % 12
    lab = theory.display_label(case["label"], transpose=case["transpose"], capo=case["capo"],
                               simple=case["simple"])
    assert theory.format_chord(lab, tonic, mode, spelling=spelling) == case["expected"]


@pytest.mark.parametrize("case", CASES["bars"], ids=lambda c: str(c["bar_offset"]))
def test_bars(case):
    got = compute_bars(case["n_beats"], case["downbeat_indices"], case["beats_per_bar"],
                       case["bar_offset"])
    assert [list(b) for b in got] == case["expected"]


def test_vocabulary_round_trip():
    labels = theory.all_labels()
    assert len(labels) == 12 * 14 + 2
    for lab in labels:
        assert theory.normalize_label(lab) == lab


def test_flat_input_normalises_to_sharps():
    assert theory.normalize_label("Db:min7") == "C#:min7"
    assert theory.normalize_label("B") == "B:maj"


def test_capo_tie_goes_to_lower():
    # C and G are open at capo 0; at capo 5 they become G and D, also open: keep 0.
    assert theory.suggest_capo([("C:maj", 1), ("G:maj", 1)]).capo == 0


@pytest.mark.parametrize("case", CASES["tuning"], ids=lambda c: str(c["a4"]))
def test_tuning(case):
    assert theory.tuning_cents(case["a4"]) == case["cents"]
    assert theory.off_standard(case["a4"]) is case["off_standard"]
    assert theory.format_tuning(case["a4"]) == case["text"]


def test_tuning_from_the_estimate():
    assert theory.a4_hz(0) == 440.0
    assert theory.a4_hz(12 * math.log2(432 / 440)) == 432.0
    assert not theory.off_standard(None)
