"""BTC over overlapping windows of CQT features → per-frame chord probabilities (plan §5.4)."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .. import theory
from .bass import bass_frames_from_cqt

SAMPLE_RATE = 22050
HOP = 2048
N_BINS = 144
BINS_PER_OCTAVE = 24
FRAME_S = HOP / SAMPLE_RATE
WINDOW = 108  # frames per model window (about 10 s), as in training
WINDOW_HOP = 54  # windows overlap by half; overlapping outputs are averaged with a taper
BATCH = 16

# BTC's 170-class order: 12 roots × 14 qualities (min first, then maj, ...), then X and N.
_BTC_QUALITIES = ("min", "maj", "dim", "aug", "min6", "maj6", "min7", "minmaj7",
                  "maj7", "7", "dim7", "hdim7", "sus2", "sus4")  # fmt: skip
BTC_LABELS: tuple[str, ...] = tuple(
    f"{theory.SHARP_NAMES[i // 14]}:{_BTC_QUALITIES[i % 14]}" for i in range(168)
) + ("X", "N")
X_INDEX = 168


@dataclass
class ChordFrames:
    probs: np.ndarray  # (frames, classes), rows sum to 1, X removed
    times: np.ndarray  # frame centre times in seconds
    labels: tuple[str, ...]
    chroma: np.ndarray  # 12-vector of pitch-class energy for key finding
    chroma_frames: np.ndarray | None = None  # (frames, 12): the same per frame, for key changes
    bass_frames: np.ndarray | None = None  # (frames, 12): bass-register energy, for slash chords


def cqt_features(y: np.ndarray, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Log-magnitude CQT, shape (frames, 144), as BTC was trained on."""
    import librosa

    c = librosa.cqt(y, sr=sr, n_bins=N_BINS, bins_per_octave=BINS_PER_OCTAVE, hop_length=HOP)
    return np.log(np.abs(c) + 1e-6).T.astype(np.float32)


def chroma_frames_from_cqt(log_cqt: np.ndarray) -> np.ndarray:
    """Pitch-class energy per frame from the CQT (bin 0 is C1, two bins per semitone)."""
    mag = np.exp(log_cqt.astype(np.float64)) - 1e-6
    power = mag**2
    pcs = (np.arange(power.shape[1]) // 2) % 12
    out = np.zeros((power.shape[0], 12))
    for pc in range(12):
        out[:, pc] = power[:, pcs == pc].sum(axis=1)
    return out


def chroma_from_cqt(log_cqt: np.ndarray) -> np.ndarray:
    """Pitch-class energy of the whole song, normalised to sum to 1."""
    chroma = chroma_frames_from_cqt(log_cqt).sum(axis=0)
    s = chroma.sum()
    return chroma / s if s > 0 else chroma


def _load_checkpoint(path: Path) -> tuple[dict, float, float]:
    """Load a BTC checkpoint without running pickled code (weights_only=True).

    The original BTC file stores mean/std as numpy scalars, which are allowlisted explicitly.
    """
    import torch

    allow = [
        (np._core.multiarray.scalar, "numpy.core.multiarray.scalar"),
        np.dtype,
        np.dtypes.Float64DType,
        np.dtypes.Float32DType,
    ]
    with torch.serialization.safe_globals(allow):
        ck = torch.load(path, map_location="cpu", weights_only=True)
    state = ck.get("model_state_dict", ck.get("model"))
    norm = ck.get("normalization", {})
    mean = norm.get("mean", ck.get("mean", 0.0))
    std = norm.get("std", ck.get("std", 1.0))
    return state, float(mean), max(float(std), 1e-8)


class ChordRecognizer:
    def __init__(self, checkpoint: Path):
        import torch

        from .btc import BTCModel

        state, self.mean, self.std = _load_checkpoint(checkpoint)
        self.model = BTCModel()
        self.model.load_state_dict(state, strict=True)
        self.model.eval()
        self._torch = torch

    def frame_probs(self, feats: np.ndarray) -> np.ndarray:
        """Softmax probabilities per frame, shape (frames, 170)."""
        torch = self._torch
        n = feats.shape[0]
        x = (feats - self.mean) / self.std
        if n < WINDOW:
            starts = [0]
        else:
            starts = list(range(0, n - WINDOW + 1, WINDOW_HOP))
            if starts[-1] + WINDOW < n:
                starts.append(n - WINDOW)
        padded = np.zeros((max(n, WINDOW), x.shape[1]), dtype=np.float32)
        padded[:n] = x
        # Taper so each frame is mostly decided by windows where it is near the middle.
        taper = np.hanning(WINDOW + 2)[1:-1].astype(np.float64) + 1e-3
        acc = np.zeros((padded.shape[0], len(BTC_LABELS)))
        wsum = np.zeros(padded.shape[0])
        with torch.inference_mode():
            for b in range(0, len(starts), BATCH):
                batch_starts = starts[b : b + BATCH]
                xb = np.stack([padded[s : s + WINDOW] for s in batch_starts])
                logits = self.model(torch.from_numpy(xb))
                probs = torch.softmax(logits, dim=-1).numpy().astype(np.float64)
                for s, p in zip(batch_starts, probs, strict=True):
                    w = taper.copy()
                    if s == 0:
                        w[: WINDOW // 2] = 1.0  # nothing earlier covers the start
                    if s + WINDOW >= n:
                        w[WINDOW // 2 :] = 1.0  # nothing later covers the end
                    acc[s : s + WINDOW] += p * w[:, None]
                    wsum[s : s + WINDOW] += w
        out = acc[:n] / np.maximum(wsum[:n, None], 1e-12)
        return out

    def recognize(self, y: np.ndarray, sr: int = SAMPLE_RATE) -> ChordFrames:
        feats = cqt_features(y, sr)
        probs = self.frame_probs(feats)
        # "X" (unknown chord) is not useful to show: fold it away and renormalise.
        probs[:, X_INDEX] = 0.0
        probs /= np.maximum(probs.sum(axis=1, keepdims=True), 1e-12)
        times = np.arange(probs.shape[0]) * FRAME_S
        frames = chroma_frames_from_cqt(feats)
        total = frames.sum(axis=0)
        chroma = total / total.sum() if total.sum() > 0 else total
        return ChordFrames(probs.astype(np.float32), times, BTC_LABELS, chroma,
                           frames.astype(np.float32),
                           bass_frames_from_cqt(feats).astype(np.float32))
