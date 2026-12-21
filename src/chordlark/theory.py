"""Chord labels and music-theory rules: parse, spell, transpose, simplify, suggest a capo.

The same rules live in ``web/src/lib/theory.ts``. Both are tested against
``tests/fixtures/theory_cases.json`` so they cannot drift apart.

Labels use Harte syntax as mir_eval does: ``G:maj``, ``E:min7``, ``D:maj/3``, ``N`` (no chord),
``X`` (unknown).
"""

from __future__ import annotations

import functools
import math
import re
from dataclasses import dataclass
from typing import Literal

Mode = Literal["major", "minor"]

QUALITIES: tuple[str, ...] = (
    "maj", "min", "dim", "aug", "min6", "maj6", "min7", "minmaj7",
    "maj7", "7", "dim7", "hdim7", "sus2", "sus4",
)  # fmt: skip

SHARP_NAMES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
FLAT_NAMES = ("C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B")
# Keys without sharps or flats (C major, A minor) and unknown keys use the most common spelling
# of each black key in chord charts.
NEUTRAL_NAMES = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")
# A minor: G♯ is the leading tone, so it wins over A♭.
NEUTRAL_MINOR_NAMES = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B")

# Pitch classes of the tonics of flat keys (plan §7.4).
FLAT_MAJOR_TONICS = frozenset({5, 10, 3, 8, 1, 6})  # F Bb Eb Ab Db Gb
FLAT_MINOR_TONICS = frozenset({2, 7, 0, 5, 10, 3})  # D G C F Bb Eb

NOTE_PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
LETTERS = "CDEFGAB"

# Bass intervals allowed after the slash, relative to the root, in semitones.
DEGREE_SEMITONES = {
    "1": 0, "b2": 1, "2": 2, "#2": 3, "b3": 3, "3": 4, "4": 5, "#4": 6, "b5": 6, "5": 7,
    "#5": 8, "b6": 8, "6": 9, "bb7": 9, "b7": 10, "7": 11, "b9": 1, "9": 2, "11": 5, "13": 9,
}  # fmt: skip
SEMITONE_DEGREE = {0: "1", 1: "b2", 2: "2", 3: "b3", 4: "3", 5: "4", 6: "b5", 7: "5", 8: "b6",
                   9: "6", 10: "b7", 11: "7"}  # fmt: skip

# Display suffix for each quality.
SUFFIX = {
    "maj": "", "min": "m", "dim": "dim", "aug": "aug", "min6": "m6", "maj6": "6",
    "min7": "m7", "minmaj7": "m(maj7)", "maj7": "maj7", "7": "7", "dim7": "dim7",
    "hdim7": "m7b5", "sus2": "sus2", "sus4": "sus4",
}  # fmt: skip

SIMPLE_QUALITY = {
    "maj": "maj", "maj6": "maj", "maj7": "maj", "7": "maj", "sus2": "maj", "sus4": "maj",
    "aug": "maj", "min": "min", "min6": "min", "min7": "min", "minmaj7": "min",
    "dim": "min", "dim7": "min", "hdim7": "min",
}  # fmt: skip

# Chord tones (semitones above the root), used for key finding and piano diagrams.
CHORD_TONES = {
    "maj": (0, 4, 7), "min": (0, 3, 7), "dim": (0, 3, 6), "aug": (0, 4, 8),
    "min6": (0, 3, 7, 9), "maj6": (0, 4, 7, 9), "min7": (0, 3, 7, 10),
    "minmaj7": (0, 3, 7, 11), "maj7": (0, 4, 7, 11), "7": (0, 4, 7, 10),
    "dim7": (0, 3, 6, 9), "hdim7": (0, 3, 6, 10), "sus2": (0, 2, 7), "sus4": (0, 5, 7),
}  # fmt: skip

# Open guitar shapes, used to score capo positions: (root pitch class, quality).
OPEN_SHAPES = frozenset(
    [(pc, q) for pc in (0, 9, 7, 4, 2) for q in ("maj", "7", "maj7")]  # C A G E D
    + [(pc, q) for pc in (9, 4, 2) for q in ("min", "min7")]  # Am Em Dm
    + [(9, "sus2"), (2, "sus2"), (9, "sus4"), (2, "sus4"), (4, "sus4")]
)

_ROOT_RE = re.compile(r"^([A-G])((?:#|b)*)$")


class ChordLabelError(ValueError):
    """A chord label is not in the vocabulary."""


@dataclass(frozen=True)
class Chord:
    """A parsed chord. ``root`` is a pitch class 0–11, or None for N and X."""

    root: int | None
    quality: str | None
    bass: int | None = None  # interval above the root in semitones (slash chords)
    special: str | None = None  # "N" or "X"

    @property
    def is_chord(self) -> bool:
        return self.special is None


NO_CHORD = Chord(None, None, None, "N")
UNKNOWN = Chord(None, None, None, "X")


def parse_note(name: str) -> int:
    """'F#' → 6, 'Bb' → 10. Accepts ♯ and ♭ too."""
    name = name.replace("♯", "#").replace("♭", "b")
    m = _ROOT_RE.match(name)
    if not m:
        raise ChordLabelError(f"Not a note name: {name!r}")
    pc = NOTE_PC[m.group(1)]
    for acc in m.group(2):
        pc += 1 if acc == "#" else -1
    return pc % 12


def parse(label: str) -> Chord:
    """Parse a Harte label. Raises ChordLabelError for labels outside the vocabulary."""
    if label == "N":
        return NO_CHORD
    if label == "X":
        return UNKNOWN
    head, _, bass = label.partition("/")
    root_s, sep, quality = head.partition(":")
    if not sep:
        quality = "maj"
    if quality not in SUFFIX:
        raise ChordLabelError(f"Unknown chord type in {label!r}")
    root = parse_note(root_s)
    bass_iv = None
    if bass:
        if bass not in DEGREE_SEMITONES:
            raise ChordLabelError(f"Unknown bass degree in {label!r}")
        bass_iv = DEGREE_SEMITONES[bass]
        if bass_iv == 0:
            bass_iv = None
    return Chord(root, quality, bass_iv)


def is_valid_label(label: str) -> bool:
    try:
        parse(label)
    except ChordLabelError:
        return False
    return True


def to_label(chord: Chord) -> str:
    """Canonical Harte label, roots spelled with sharps: Chord(1, 'min7') → 'C#:min7'."""
    if chord.special:
        return chord.special
    s = f"{SHARP_NAMES[chord.root]}:{chord.quality}"
    if chord.bass is not None:
        s += "/" + SEMITONE_DEGREE[chord.bass]
    return s


def normalize_label(label: str) -> str:
    return to_label(parse(label))


# How a key with two names is written: "#" (C♯ major), "b" (C♭ major), or None for its usual name.
Spelling = Literal["#", "b"] | None

# Each key's usual name, and the other name of the keys that have two (both up to 7 sharps or
# flats): C♯/D♭, F♯/G♭ and B/C♭ major; D♯/E♭, G♯/A♭ and A♯/B♭ minor.
USUAL_TONICS: dict[str, tuple[str, ...]] = {
    "major": ("C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"),
    "minor": ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"),
}
OTHER_TONICS: dict[str, dict[int, str]] = {
    "major": {1: "C#", 6: "F#", 11: "Cb"},
    "minor": {3: "D#", 8: "Ab", 10: "A#"},
}
SCALE_STEPS = {"major": (0, 2, 4, 5, 7, 9, 11), "minor": (0, 2, 3, 5, 7, 8, 10)}


def other_tonic(tonic: int, mode: Mode) -> str | None:
    """The other name of a key that has two (C♯ for D♭ major, C♭ for B major), or None."""
    return OTHER_TONICS[mode].get(tonic % 12)


def tonic_name(tonic: int, mode: Mode, spelling: Spelling = None) -> str:
    """A key's tonic as written: its usual name, or its other name if it has one and
    ``spelling`` asks for it."""
    other = OTHER_TONICS[mode].get(tonic % 12)
    if other and spelling and other.endswith(spelling):
        return other
    return USUAL_TONICS[mode][tonic % 12]


def key_spelling(tonic: str, mode: Mode) -> Spelling:
    """How a key is written, from its tonic as stored: under its other name (C♯ major, C♭ major),
    with that name's sharps or flats (also when transposed); under any other name, as usual."""
    try:
        pc = parse_note(tonic)
    except ChordLabelError:
        return None
    name = tonic.replace("♯", "#").replace("♭", "b")
    if OTHER_TONICS[mode].get(pc) != name:
        return None
    return "#" if name.endswith("#") else "b"


@functools.cache
def note_names(key_tonic: int | None, key_mode: Mode | None,
               spelling: Spelling = None) -> tuple[str, ...]:
    """The names of the 12 pitch classes in a key: its scale as written in it (C♯ major has E♯
    and B♯, C♭ major F♭ and C♭), the other notes with the key's sharps or flats."""
    if key_tonic is None or key_mode is None:
        return NEUTRAL_NAMES
    name = tonic_name(key_tonic, key_mode, spelling)
    if key_mode == "major" and key_tonic == 0:
        base = NEUTRAL_NAMES
    elif key_mode == "minor" and key_tonic == 9:
        base = NEUTRAL_MINOR_NAMES
    else:
        flats = FLAT_MAJOR_TONICS if key_mode == "major" else FLAT_MINOR_TONICS
        flat = "b" in name or (len(name) == 1 and key_tonic in flats)
        base = FLAT_NAMES if flat else SHARP_NAMES
    names = list(base)
    first = LETTERS.index(name[0])
    for i, step in enumerate(SCALE_STEPS[key_mode]):
        pc = (key_tonic + step) % 12
        letter = LETTERS[(first + i) % 7]
        diff = (pc - NOTE_PC[letter]) % 12
        if diff in (0, 1, 11):
            names[pc] = letter + {0: "", 1: "#", 11: "b"}[diff]
    return tuple(names)


def _accidentals(s: str, unicode: bool) -> str:
    if not unicode:
        return s
    return s.replace("#", "♯").replace("b", "♭")


def format_note(pc: int, key_tonic: int | None = None, key_mode: Mode | None = None,
                unicode: bool = True, spelling: Spelling = None) -> str:
    return _accidentals(note_names(key_tonic, key_mode, spelling)[pc % 12], unicode)


# Letter steps from the root for each bass interval (semitones), as its degree is written.
BASS_LETTER_STEPS = (0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6)
_AWKWARD = frozenset({"Fb", "Cb", "E#", "B#"})


def spell_bass(root_name: str, bass: int, names: tuple[str, ...] | list[str]) -> str:
    """The bass note of a slash chord, spelled from its root: the fifth of C♯ is G♯, not A♭.
    Notes that would need a double accidental, or F♭, C♭, E♯, B♯, use the key's spelling."""
    root_pc = parse_note(root_name)
    target = (root_pc + bass) % 12
    letter = LETTERS[(LETTERS.index(root_name[0]) + BASS_LETTER_STEPS[bass % 12]) % 7]
    diff = (target - NOTE_PC[letter]) % 12
    name = {0: letter, 1: letter + "#", 11: letter + "b"}.get(diff)
    if name is None or name in _AWKWARD:
        return names[target]
    return name


def format_chord(label: str, key_tonic: int | None = None, key_mode: Mode | None = None,
                 unicode: bool = True, spelling: Spelling = None) -> str:
    """'E:min7' → 'Em7'; 'D:maj/3' → 'D/F♯'; 'N' → 'N.C.'."""
    c = parse(label)
    if c.special == "N":
        return "N.C."
    if c.special == "X":
        return "?"
    names = note_names(key_tonic, key_mode, spelling)
    root = names[c.root]
    suffix = SUFFIX[c.quality]
    if unicode:
        root = _accidentals(root, True)
        suffix = suffix.replace("b5", "♭5")
    s = root + suffix
    if c.bass is not None:
        s += "/" + _accidentals(spell_bass(names[c.root], c.bass, names), unicode)
    return s


def format_key(tonic: int, mode: Mode, unicode: bool = True, spelling: Spelling = None) -> str:
    """Key name: (6, 'major') → 'G♭', (6, 'major', '#') → 'F♯', (9, 'minor') → 'Am'."""
    name = _accidentals(tonic_name(tonic, mode, spelling), unicode)
    return name + ("m" if mode == "minor" else "")


def transpose_chord(chord: Chord, semitones: int) -> Chord:
    if not chord.is_chord:
        return chord
    return Chord((chord.root + semitones) % 12, chord.quality, chord.bass)


def transpose_label(label: str, semitones: int) -> str:
    return to_label(transpose_chord(parse(label), semitones))


def simplify_chord(chord: Chord) -> Chord:
    """Major or minor, without a bass note (D/F♯ → D, Am7/G → Am)."""
    if not chord.is_chord:
        return chord
    return Chord(chord.root, SIMPLE_QUALITY[chord.quality], None)


def simplify_label(label: str) -> str:
    return to_label(simplify_chord(parse(label)))


@dataclass(frozen=True)
class CapoSuggestion:
    capo: int
    score: float  # duration-weighted share of chords with an open shape, 0–1
    shapes: list[str]  # Harte labels of the shapes to play, in order of first appearance


def suggest_capo(chords: list[tuple[str, float]], max_capo: int = 9) -> CapoSuggestion:
    """Pick the capo that lets the most of the song be played with open shapes.

    ``chords`` is a list of (label, duration). Ties go to the lower capo.
    """
    parsed = [(parse(lbl), dur) for lbl, dur in chords]
    total = sum(d for c, d in parsed if c.is_chord and d > 0)
    best = CapoSuggestion(0, 0.0, [])
    best_score = -1.0
    for capo in range(0, max_capo + 1):
        open_dur = 0.0
        for c, d in parsed:
            if c.is_chord and d > 0:
                shape = transpose_chord(c, -capo)
                if (shape.root, shape.quality) in OPEN_SHAPES:
                    open_dur += d
        score = open_dur / total if total > 0 else 0.0
        if score > best_score + 1e-9:
            best_score = score
            best = CapoSuggestion(capo, round(score, 4), [])
    shapes: list[str] = []
    for c, _ in parsed:
        if c.is_chord:
            lbl = to_label(transpose_chord(c, -best.capo))
            if lbl not in shapes:
                shapes.append(lbl)
    return CapoSuggestion(best.capo, best.score, shapes)


def display_label(label: str, *, transpose: int = 0, capo: int = 0, simple: bool = False) -> str:
    """The Harte label to show for a detected label: transposed, simplified, minus the capo."""
    c = parse(label)
    if simple:
        c = simplify_chord(c)
    return to_label(transpose_chord(c, transpose - capo))


def all_labels() -> list[str]:
    """The full vocabulary without slash chords: 12 roots × 14 qualities, plus N and X."""
    return [f"{SHARP_NAMES[r]}:{q}" for r in range(12) for q in QUALITIES] + ["N", "X"]


# Tuning: what A above middle C is tuned to. Standard pitch is A = 440 Hz; some recordings are a
# little higher or lower (A = 432 Hz, old tapes running fast, a band that tuned to a piano).
STANDARD_A4_HZ = 440.0
# From this many cents (hundredths of a semitone) off, an instrument tuned to A = 440 Hz is
# heard to be out of tune with the recording.
OFF_STANDARD_CENTS = 10


def _round_half_up(x: float) -> int:
    return math.floor(x + 0.5)  # as JavaScript's Math.round, so both sides show the same


def a4_hz(semitones: float) -> float:
    """A above middle C, to 0.1 Hz, in a recording tuned ``semitones`` away from standard."""
    return _round_half_up(STANDARD_A4_HZ * 2 ** (semitones / 12) * 10) / 10


def tuning_cents(a4: float) -> int:
    """How far A = ``a4`` Hz is from A = 440 Hz, in cents (negative: flat)."""
    return _round_half_up(1200 * math.log2(a4 / STANDARD_A4_HZ))


def off_standard(a4: float | None) -> bool:
    """Whether a recording tuned to A = ``a4`` Hz is out of tune with standard pitch."""
    return a4 is not None and abs(tuning_cents(a4)) >= OFF_STANDARD_CENTS


def format_tuning(a4: float) -> str:
    return f"A = {_round_half_up(a4)} Hz"
