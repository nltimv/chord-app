"""Synthesise simple test songs with known chords and beats (numpy additive synthesis).

Used by the model tests, the phase-0 measurements and ``scripts/eval.py``. Not used at runtime.
"""

from __future__ import annotations

import wave
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import theory


@dataclass(frozen=True)
class SynthSong:
    audio: np.ndarray  # mono float32
    sr: int
    chords: list[tuple[float, float, str]]  # (start, end, Harte label)
    beats: list[float]
    downbeats: list[float]


def _tone(freq: float, n: int, sr: int, harmonics: int = 6) -> np.ndarray:
    t = np.arange(n) / sr
    out = np.zeros(n)
    for h in range(1, harmonics + 1):
        if freq * h < sr / 2:
            out += np.sin(2 * np.pi * freq * h * t) / (h**1.3)
    return out


def _kick(n: int, sr: int) -> np.ndarray:
    t = np.arange(n) / sr
    freq = 50 + 100 * np.exp(-t * 40)
    phase = 2 * np.pi * np.cumsum(freq) / sr
    return np.sin(phase) * np.exp(-t * 18)


def _hat(n: int, sr: int, rng: np.random.Generator) -> np.ndarray:
    t = np.arange(n) / sr
    noise = rng.standard_normal(n)
    noise = np.diff(noise, prepend=0)  # crude high-pass
    return noise * np.exp(-t * 60) * 0.15


def midi_freq(m: float) -> float:
    return 440.0 * 2 ** ((m - 69) / 12)


def synth_song(
    progression: Sequence[str] = ("C:maj", "G:maj", "A:min", "F:maj"),
    bpm: float = 120.0,
    bars: int = 8,
    beats_per_bar: int = 4,
    sr: int = 22050,
    lead_in: float = 0.5,
    seed: int = 0,
) -> SynthSong:
    """One chord per bar, cycling through ``progression``, with a kick on every beat."""
    rng = np.random.default_rng(seed)
    period = 60.0 / bpm
    total = lead_in + bars * beats_per_bar * period + 1.0
    n = int(total * sr)
    y = np.zeros(n)
    chords: list[tuple[float, float, str]] = []
    beats: list[float] = []
    downbeats: list[float] = []
    beat_n = int(period * sr)
    kick = _kick(min(beat_n, int(0.3 * sr)), sr)
    hat = _hat(int(0.08 * sr), sr, rng)
    for bar in range(bars):
        label = progression[bar % len(progression)]
        c = theory.parse(label)
        start = lead_in + bar * beats_per_bar * period
        end = start + beats_per_bar * period
        chords.append((round(start, 3), round(end, 3), label))
        i0, i1 = int(start * sr), int(end * sr)
        seg = np.zeros(i1 - i0)
        # Bass on the root (octave 2), chord tones around middle C.
        seg += 0.5 * _tone(midi_freq(36 + c.root), i1 - i0, sr, 4)
        for iv in theory.CHORD_TONES[c.quality]:
            seg += 0.3 * _tone(midi_freq(60 + ((c.root + iv) % 12)), i1 - i0, sr)
        env = np.ones(i1 - i0)
        fade = int(0.01 * sr)
        env[:fade] = np.linspace(0, 1, fade)
        env[-fade:] = np.linspace(1, 0, fade)
        y[i0:i1] += seg * env
        for b in range(beats_per_bar):
            bt = start + b * period
            beats.append(round(bt, 3))
            if b == 0:
                downbeats.append(round(bt, 3))
            j = int(bt * sr)
            y[j : j + len(kick)] += 0.9 * kick[: max(0, min(len(kick), n - j))]
            h = int((bt + period / 2) * sr)
            y[h : h + len(hat)] += hat[: max(0, min(len(hat), n - h))]
    y /= np.max(np.abs(y)) * 1.1
    return SynthSong(y.astype(np.float32), sr, chords, beats, downbeats)


def write_wav(path: Path, y: np.ndarray, sr: int) -> None:
    pcm = (np.clip(y, -1, 1) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())


def write_lab(path: Path, chords: list[tuple[float, float, str]], duration: float) -> None:
    lines = []
    t = 0.0
    for s, e, lab in chords:
        if s > t + 1e-3:
            lines.append(f"{t:.3f} {s:.3f} N")
        lines.append(f"{s:.3f} {e:.3f} {lab}")
        t = e
    if duration > t + 1e-3:
        lines.append(f"{t:.3f} {duration:.3f} N")
    path.write_text("\n".join(lines) + "\n")
