import numpy as np

from chordlark.analysis import grid
from chordlark.analysis.key import find_key
from chordlark.analysis.pipeline import build_sheet
from chordlark.sheet import MadeWith, sheet_bars

LABELS = ("C:maj", "G:maj", "A:min", "F:maj", "N")


def frames_for(segments, duration, frame_s=0.1, noise=0.0, seed=0, flips=()):
    """Frame probabilities that favour the given (start, end, label index) segments."""
    rng = np.random.default_rng(seed)
    times = np.arange(0, duration, frame_s)
    probs = np.full((len(times), len(LABELS)), 0.05)
    for s, e, k in segments:
        probs[(times >= s) & (times < e), k] = 0.8
    for t, k in flips:  # a single noisy frame voting for another chord
        i = int(round(t / frame_s))
        probs[i] = 0.05
        probs[i, k] = 0.8
    probs += noise * rng.random(probs.shape)
    return probs / probs.sum(axis=1, keepdims=True), times


def test_tempo():
    beats = [0.5 + i * 0.5 for i in range(20)]
    assert grid.estimate_tempo(beats) == 120.0
    jitter = [b + (0.02 if i % 2 else -0.0) for i, b in enumerate(beats)]
    assert abs(grid.estimate_tempo(jitter) - 120.0) < 2.4
    assert grid.estimate_tempo([1.0]) is None


def test_meter():
    assert grid.estimate_meter(16, [0, 4, 8, 12]) == 4
    assert grid.estimate_meter(12, [0, 3, 6, 9]) == 3
    assert grid.estimate_meter(20, [0, 5, 10, 15]) is None  # 5/4: no bar lines
    assert grid.estimate_meter(8, [0, 4]) is None  # too few downbeats


def test_regularize_fills_missed_and_ignores_stray_downbeats():
    # 4/4 from beat 1; the tracker missed the downbeat at 9 and added a stray one at 14.
    got = grid.regularize_downbeats(24, [1, 5, 13, 14, 17, 21], 4)
    assert got == [1, 5, 9, 13, 17, 21]


def test_regularize_follows_a_phase_change():
    # Bars on beats 0,4,8,12 then a two-beat bar: 14,18,22,26,30.
    dets = [0, 4, 8, 12, 14, 18, 22, 26, 30]
    got = grid.regularize_downbeats(32, dets, 4)
    assert got == [0, 4, 8, 12, 14, 18, 22, 26, 30]


def test_regularize_extends_back_to_pickup():
    assert grid.regularize_downbeats(12, [5, 9], 4) == [1, 5, 9]


def test_unit_boundaries_extend_to_cover_song():
    b = grid.unit_boundaries([2.0, 2.5, 3.0], 5.0)
    assert b[0] == 0.0 and b[-1] == 5.0
    assert np.all(np.diff(b) > 0)
    assert 1.5 in b and 3.5 in b


def test_segments_snap_to_beats_and_smooth_a_flip():
    beats = [i * 0.5 for i in range(1, 16)]
    probs, times = frames_for([(0, 2.0, 0), (2.0, 4.0, 1), (4.0, 8.0, 2)], 8.0,
                              flips=[(5.3, 3)])
    bounds = grid.unit_boundaries(beats, 8.0)
    segs = grid.segments(grid.unit_probs(probs, times, bounds), bounds, LABELS)
    assert [s.label for s in segs] == ["C:maj", "G:maj", "A:min"]
    assert [s.start for s in segs] == [0.0, 2.0, 4.0]
    assert segs[-1].end == 8.0
    for s in segs:
        assert 0 <= s.confidence <= 1
        assert len(s.alts) <= 3
        assert all(lab != s.label for lab, _ in s.alts)


def test_minimum_length_is_one_beat():
    beats = [i * 0.5 for i in range(1, 16)]
    probs, times = frames_for([(0, 8.0, 0)], 8.0)
    bounds = grid.unit_boundaries(beats, 8.0)
    segs = grid.segments(grid.unit_probs(probs, times, bounds), bounds, LABELS)
    assert len(segs) == 1
    for s in segs:
        assert s.end - s.start >= 0.5 - 1e-6


def _sheet(beats, downbeats, segs, duration):
    probs, times = frames_for(segs, duration, frame_s=0.05)
    return build_sheet(duration=duration, beats=beats, downbeats=downbeats, frame_probs=probs,
                       frame_times=times, labels=LABELS, chroma=None,
                       made_with=MadeWith(chords="test"))


def test_pushed_chord_goes_on_the_bar_line():
    # 4/4 at 120 BPM, bars at 0, 2, 4, 6 s. G is played half a beat early (at 1.75 s), as a
    # "push" into bar 2; a chart writes it on the bar line.
    beats = [i * 0.5 for i in range(16)]
    sheet = _sheet(beats, [0.0, 2.0, 4.0, 6.0], [(0, 1.75, 0), (1.75, 4.0, 1), (4.0, 8.0, 2)], 8.0)
    assert [(c.start, c.label) for c in sheet.chords] == [
        (0.0, "C:maj"), (2.0, "G:maj"), (4.0, "A:min")]


def test_changes_on_weak_beats_stay_there():
    # A chord on every beat, and a change on beat 4 that starts on the beat: all kept in place.
    beats = [i * 0.5 for i in range(16)]
    segs = [(0, 0.5, 0), (0.5, 1.0, 1), (1.0, 1.5, 2), (1.5, 2.0, 3), (2.0, 3.5, 0), (3.5, 8.0, 1)]
    sheet = _sheet(beats, [0.0, 2.0, 4.0, 6.0], segs, 8.0)
    assert [(c.start, c.label) for c in sheet.chords] == [
        (0.0, "C:maj"), (0.5, "G:maj"), (1.0, "A:min"), (1.5, "F:maj"), (2.0, "C:maj"),
        (3.5, "G:maj")]


def test_switch_costs_follow_the_bar():
    beats = [1.0 + i * 0.5 for i in range(12)]  # bars from beat 1 (1.5 s): beat 0 is a pickup
    bounds = grid.unit_boundaries(beats, 8.0)
    costs = grid.switch_costs(bounds, beats, [1, 5, 9], 4)
    starts = bounds[1:-1]
    strong = {round(float(t), 3) for t, c in zip(starts, costs[1:], strict=True)
              if c == grid.SWITCH_PENALTY}
    # Bar lines and mid-bar beats, also in the extrapolated units before and after the beats.
    assert strong == {0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5}
    assert set(costs[1:]) == {grid.SWITCH_PENALTY, grid.SWITCH_PENALTY + grid.WEAK_BEAT_PENALTY}
    assert (grid.switch_costs(bounds, beats, [], None) == grid.SWITCH_PENALTY).all()


def test_build_sheet_with_pickup():
    # Beat 0 is a pickup; bars of four from beat 1.
    beats = [0.5 + i * 0.5 for i in range(17)]
    downbeats = [beats[i] for i in (1, 5, 9, 13)]
    probs, times = frames_for([(0, 1.0, 4), (1.0, 3.0, 0), (3.0, 5.0, 1), (5.0, 9.5, 2)], 9.5)
    sheet = build_sheet(duration=9.5, beats=beats, downbeats=downbeats, frame_probs=probs,
                        frame_times=times, labels=LABELS, chroma=None,
                        made_with=MadeWith(chords="test"))
    assert sheet.beats_per_bar == 4
    assert sheet.tempo_bpm == 120.0
    bars = sheet_bars(sheet)
    assert bars[0] == (0, 1, 0)  # the pickup
    assert bars[1] == (1, 5, 1)
    assert sheet.key is not None


def test_key_from_synthetic_chroma():
    # A G-major scale's chroma, tonic and fifth emphasised.
    chroma = np.zeros(12)
    for pc, w in [(7, 3), (9, 1), (11, 1.5), (0, 1), (2, 2), (4, 1), (6, 1)]:
        chroma[pc] = w
    k = find_key(chroma, [])
    assert (k.tonic, k.mode) == (7, "major")
    # E minor: same notes, but the chords point at E minor.
    k = find_key(chroma, [("E:min", 8), ("B:7", 3), ("A:min", 2), ("E:min", 4)])
    assert (k.tonic, k.mode) == (4, "minor")
    assert 0 <= k.confidence <= 1


def test_key_none_without_input():
    assert find_key(None, []) is None
    assert find_key(None, [("N", 3.0)]) is None
