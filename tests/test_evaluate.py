"""Scoring chords against known ones (chordlark eval), without models."""

import json
from pathlib import Path

import pytest

from chordlark.analysis.mock import MockAnalyzer
from chordlark.db import Database
from chordlark.evaluate import (
    evaluate,
    folder_cases,
    library_cases,
    read_lab,
    same,
    score,
    to_vocab,
)
from tests.test_api import analysed_song


@pytest.mark.parametrize(("label", "expected"), [
    ("C:maj", "C:maj"), ("Bb:min7", "A#:min7"), ("C", "C:maj"), ("N", "N"),
    ("C:9", "C:7"), ("C:maj9", "C:maj7"), ("C:min11", "C:min7"), ("C:maj(9)", "C:maj"),
    ("C:7(b9,*5)/1", "C:7"), ("D#:sus2(7)/1", "D#:sus2"), ("C:(1,b3,5)", "C:min"),
    ("E:min7/b7", "E:min7/b7"), ("C:maj/3", "C:maj/3"), ("C:(1,5)", "X"), ("C:5", "X"),
    ("H:maj", "X"), ("C:wat", "X"),
])
def test_reference_labels_map_to_the_nearest_chord(label, expected):
    assert to_vocab(label) == expected


def test_what_counts_as_right():
    assert same("simple", "C:maj7", "C:maj") and same("simple", "C:maj/3", "C:maj")
    assert not same("simple", "A:min", "C:maj")
    assert same("majmin", "C:7", "C:maj") and not same("majmin", "C:maj", "C:min")
    assert same("majmin", "C:sus4", "C:maj") is None  # neither major nor minor: left out
    assert same("majmin", "C:sus4", "N") is None
    assert same("root", "C:min", "C:maj") and not same("root", "C:maj", "N")
    assert same("exact", "C:7/3", "C:7") and not same("exact", "C:7", "C:maj")
    assert same("bass", "C:maj/3", "C:maj/3") and not same("bass", "C:maj/3", "C:maj")
    assert same("simple", "N", "N") and not same("simple", "N", "C:maj")
    assert same("root", "X", "C:maj") is None


def test_score_weights_by_time():
    ref = [(0.0, 2.0, "C:maj"), (2.0, 4.0, "G:maj")]
    est = [(0.0, 3.0, "C:maj7"), (3.0, 4.0, "G:7")]
    s = score(ref, est, 0.0, 4.0)
    assert s["simple"] == (3.0, 4.0)  # 2-3 s is wrong
    assert s["exact"] == (0.0, 4.0)
    # Time not covered by either side counts as no chord on that side.
    s = score([(1.0, 2.0, "C:maj")], [(0.0, 2.0, "C:maj")], 0.0, 2.0)
    assert s["simple"] == (1.0, 2.0)


def test_folder_cases_and_a_whole_run(tmp_path, media_files):
    audio = tmp_path / "song.wav"
    audio.write_bytes(Path(media_files["wav"]).read_bytes())
    (tmp_path / "song.lab").write_text("0.0 0.5 N\n0.5 2.5 C\n2.5 4.5 G:7\n")
    (tmp_path / "no-lab.wav").write_bytes(b"")
    cases = folder_cases(tmp_path)
    assert [c.name for c in cases] == ["song.wav"]
    assert read_lab(tmp_path / "song.lab")[2] == (2.5, 4.5, "G:7")
    report = evaluate(cases, MockAnalyzer(0), "standard", None)
    overall = report.overall()["standard"]
    # The mock finds C then G: right but for the 7 in "exact" (the mock's song is longer).
    assert overall["simple"] is not None and overall["simple"] > 0
    assert report.variants == ["standard"] and len(report.songs) == 1


def test_checked_songs_are_the_library_cases(client, media_files, settings):
    song = analysed_song(client, media_files)
    url = f"/api/songs/{song['id']}/chords"
    assert client.get(url).json()["checked"] is False
    assert client.put(f"{url}/checked", json={"checked": True}).status_code == 428

    # Checking chords that were never edited keeps the detected ones as the checked version.
    r = client.put(f"{url}/checked", json={"checked": True}, headers={"If-Match": "0"})
    assert r.status_code == 200, r.text
    view = r.json()
    assert view["checked"] is True and view["version"] == 1
    assert view["edited"] == view["detected"]

    db = Database(settings.db_path)
    cases = library_cases(db, settings.media_dir)
    assert [c.name for c in cases] == ["My Song"] and cases[0].audio.is_file()
    assert cases[0].chords[0][2] == view["detected"]["chords"][0]["label"]

    # Saving an edit keeps the mark; going back to the detected chords removes it.
    edited = json.loads(json.dumps(view["edited"]))
    edited["chords"][1]["label"] = "E:min"
    r = client.put(url, json=edited, headers={"If-Match": "1"})
    assert r.json()["checked"] is True
    assert library_cases(db, settings.media_dir)[0].chords[1][2] == "E:min"
    client.delete(f"{url}/edits", headers={"If-Match": "2"})
    assert client.get(url).json()["checked"] is False
    assert library_cases(db, settings.media_dir) == []

    # A stale version is refused; unchecking with nothing checked changes nothing.
    r = client.put(f"{url}/checked", json={"checked": True}, headers={"If-Match": "1"})
    assert r.status_code == 409
    r = client.put(f"{url}/checked", json={"checked": False}, headers={"If-Match": "3"})
    assert r.status_code == 200 and r.json()["version"] == 3


def test_scores_agree_with_mir_eval():
    """The research measures (major/minor, root) match the standard implementation."""
    import random

    import mir_eval
    import numpy as np

    rng = random.Random(4)
    labels = ["C:maj", "A:min", "G:7", "F:maj7", "D:min7", "E:sus4", "B:hdim7", "C:maj/3", "N",
              "F#:min", "Bb:maj"]

    def chords():
        cuts = sorted({0.0, 60.0, *(round(rng.uniform(0, 60), 2) for _ in range(40))})
        return [(a, b, rng.choice(labels)) for a, b in zip(cuts, cuts[1:], strict=False)]

    for _ in range(5):
        ref, est = chords(), chords()
        ours = score(ref, est, 0.0, 60.0)
        iv, r, e = mir_eval.util.merge_labeled_intervals(
            np.array([c[:2] for c in ref]), [c[2] for c in ref],
            np.array([c[:2] for c in est]), [c[2] for c in est])
        d = mir_eval.util.intervals_to_durations(iv)
        for metric, fn in (("majmin", mir_eval.chord.majmin), ("root", mir_eval.chord.root)):
            c = fn(r, e)
            theirs = float(np.sum(d * (c > 0) * c)) / float(np.sum(d * (c >= 0)))
            right, counted = ours[metric]
            assert right / counted == pytest.approx(theirs, abs=1e-9), metric
