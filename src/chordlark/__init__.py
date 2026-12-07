"""Chordlark: find the chords of a song, on CPU."""

import os

# Release images set CHORDLARK_VERSION from the git tag and build number (such as 1.2.3+42).
__version__ = os.environ.get("CHORDLARK_VERSION") or "0.1.0"
