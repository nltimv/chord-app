"""The chord step's plumbing without the models: tuning, shifted runs and averaging."""

import numpy as np

from chordlark.analysis.recognize import (
    BTC_LABELS,
    LOG_FLOOR,
    N_BINS,
    cqt_features,
    estimate_tuning,
    frames_from,
    run_probs,
    shift_features,
    unshift_probs,
)
from chordlark.synth import synth_song


class LoudestNote:
    """A stand-in for the chord model: hears the major chord on the loudest pitch class."""

    def frame_probs(self, feats):
        energy = np.exp(feats)
        pcs = np.zeros((len(feats), 12))
        for b in range(feats.shape[1]):
            pcs[:, (b // 2) % 12] += energy[:, b]
        out = np.full((len(feats), len(BTC_LABELS)), 1e-4)
        out[np.arange(len(feats)), pcs.argmax(axis=1) * 14 + 1] = 1.0  # index 1: maj
        return out / out.sum(axis=1, keepdims=True)


def test_shifting_features_moves_whole_semitones():
    f = np.arange(2 * N_BINS, dtype=np.float32).reshape(2, N_BINS)
    up = shift_features(f, 1)
    assert (up[:, 2:] == f[:, :-2]).all() and (up[:, :2] == LOG_FLOOR).all()
    down = shift_features(f, -1)
    assert (down[:, :-2] == f[:, 2:]).all()
    assert shift_features(f, 0) is f


def test_probabilities_of_a_shifted_run_move_back():
    p = np.zeros((1, len(BTC_LABELS)))
    p[0, BTC_LABELS.index("C#:min7")] = 0.7
    p[0, BTC_LABELS.index("N")] = 0.3
    back = unshift_probs(p, 1)  # heard a semitone up: it was C:min7
    assert back[0, BTC_LABELS.index("C:min7")] == 0.7
    assert back[0, BTC_LABELS.index("N")] == 0.3
    assert unshift_probs(p, -11)[0, BTC_LABELS.index("C:min7")] == 0.7


def test_runs_on_shifted_songs_agree_with_the_plain_run():
    song = synth_song(progression=("D:maj", "A:maj"), bars=2, seed=1)
    feats = cqt_features(song.audio, song.sr)
    runs = run_probs([LoudestNote()], feats, (-1, 0, 1))
    assert len(runs) == 3
    # Heard a semitone up or down and moved back, the runs mostly name the same chords (the
    # stand-in loses the notes shifted off either end, so not always).
    for r in runs[::2]:
        assert (r.argmax(axis=1) == runs[1].argmax(axis=1)).mean() > 0.9
    frames = frames_from(feats, runs)
    assert np.allclose(frames.probs.sum(axis=1), 1.0, atol=1e-5)
    assert frames.probs[:, BTC_LABELS.index("X")].max() == 0


def test_spectrogram_is_librosas():
    import librosa

    from chordlark.analysis.recognize import _spectrogram

    y = synth_song(progression=("C:maj", "G:maj"), bars=2, seed=1).audio.astype(np.float32)
    want = np.abs(librosa.stft(y, n_fft=2048, hop_length=512, center=False))
    got = _spectrogram(y, 2048, 512, block=7)  # blocks that don't divide the frames evenly
    assert got.shape == want.shape
    assert np.allclose(got, want, atol=1e-4 * want.max())


def test_tuning_is_estimated_and_corrected():
    song = synth_song(progression=("C:maj", "G:maj"), bars=4, seed=2)
    assert abs(estimate_tuning(song.audio, song.sr)) < 0.03
    # Played back 35 cents sharp (resampled), the estimate says so.
    import librosa

    sharp = librosa.resample(song.audio, orig_sr=song.sr, target_sr=song.sr / 2 ** (35 / 1200),
                             res_type="soxr_hq")
    offset = estimate_tuning(sharp, song.sr)
    assert abs(offset - 0.35) < 0.03
    # Corrected, the sharp song's spectrum (averaged over time) is much closer to the original's
    # than without the correction.
    def spectrum(f):
        e = np.exp(f).mean(axis=0)
        return e / np.linalg.norm(e)

    plain = spectrum(cqt_features(song.audio, song.sr))

    def distance(offset):
        return np.linalg.norm(spectrum(cqt_features(sharp, song.sr, offset)) - plain)

    assert distance(offset) < 0.5 * distance(0.0)
    assert estimate_tuning(np.zeros(4096, dtype=np.float32), 22050) == 0.0
