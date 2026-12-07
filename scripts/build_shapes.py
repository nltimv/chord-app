"""Build web/src/data/shapes.json from chords-db (MIT, https://github.com/tombatossals/chords-db).

Usage: python scripts/build_shapes.py PATH_TO_CHORDS_DB_CHECKOUT
Keeps up to three positions for each of Chordlark's 14 chord types on guitar and ukulele.
"""

import json
import sys
from pathlib import Path

QUALITY_TO_SUFFIX = {
    "maj": "major", "min": "minor", "dim": "dim", "aug": "aug", "min6": "m6", "maj6": "6",
    "min7": "m7", "minmaj7": "mmaj7", "maj7": "maj7", "7": "7", "dim7": "dim7",
    "hdim7": "m7b5", "sus2": "sus2", "sus4": "sus4",
}  # fmt: skip
NAMES = [["C"], ["Csharp", "C#", "Db"], ["D"], ["Eb", "Dsharp", "D#"], ["E"], ["F"],
         ["Fsharp", "F#", "Gb"], ["G"], ["Ab", "Gsharp", "G#"], ["A"], ["Bb", "Asharp", "A#"],
         ["B"]]  # fmt: skip
POSITIONS = 3


def build(db_dir: Path) -> dict:
    out = {"source": "chords-db (MIT) by David Rubert, commit df06fa7", "instruments": {}}
    for inst in ("guitar", "ukulele"):
        data = json.loads((db_dir / "lib" / f"{inst}.json").read_text())
        table = {}
        missing = []
        for pc, names in enumerate(NAMES):
            entries = next((data["chords"][n] for n in names if n in data["chords"]), [])
            by_suffix = {e["suffix"]: e for e in entries}
            for q, suffix in QUALITY_TO_SUFFIX.items():
                e = by_suffix.get(suffix)
                if not e:
                    missing.append(f"{names[0]}{suffix}")
                    continue
                table[f"{pc}:{q}"] = [
                    {"frets": p["frets"], "fingers": p.get("fingers", []),
                     "baseFret": p.get("baseFret", 1), "barres": p.get("barres", [])}
                    for p in e["positions"][:POSITIONS]
                ]  # fmt: skip
        out["instruments"][inst] = {
            "strings": data["main"]["strings"],
            "tuning": data["tunings"]["standard"],
            "chords": table,
        }
        if missing:
            print(f"{inst}: no shape for {', '.join(missing)}", file=sys.stderr)
    return out


if __name__ == "__main__":
    shapes = build(Path(sys.argv[1]))
    dest = Path(__file__).resolve().parents[1] / "web" / "src" / "data" / "shapes.json"
    dest.write_text(json.dumps(shapes, separators=(",", ":")))
    print(f"wrote {dest} ({dest.stat().st_size} bytes)")
