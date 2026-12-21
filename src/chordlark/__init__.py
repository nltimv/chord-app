"""Chordlark: find the chords of a song, on CPU."""

import os

# Release images set CHORDLARK_VERSION from the git tag and build number (such as 1.2.3+42).
# Anything else (run from source, or an image built without a tag) is "dev".
__version__ = os.environ.get("CHORDLARK_VERSION") or "dev"
