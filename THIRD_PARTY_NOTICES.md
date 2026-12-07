# Third-party notices

Chordlark itself is MIT-licensed (see [LICENSE](LICENSE)). It is built on the work below. The
full license text of every Python package is installed with it (in `site-packages/*.dist-info/`
inside the image); the texts of the model and data licenses are linked here.

## Models (downloaded when the image is built, checked by SHA-256)

| Model | Used for | License | Source |
|---|---|---|---|
| BTC chord recognition, large vocabulary (`btc_model_large_voca.pt`) | Comparison and `chord_model="btc"` | MIT, © 2019 Jonggwon Park | <https://github.com/jayg996/BTC-ISMIR19> |
| ChordMini "BTC-CL" checkpoint (`btc_model_best.pth`) | Finding the chords | MIT, © 2026 ChordMini contributors | <https://github.com/ptnghia-j/ChordMini> |
| beat_this `final0` and `small0` | Finding the beat (Standard / Fast) | MIT (code and published weights), © 2024 Institute of Computational Perception, JKU Linz | <https://github.com/CPJKU/beat_this> |

The exact download URLs (pinned to commits) and checksums are in
`src/chordlark/analysis/weights.py`.

## Code and data in this repository

| Component | Where | License |
|---|---|---|
| BTC model code (inference path, adapted) | `src/chordlark/analysis/btc/` | MIT, © 2019 Jonggwon Park; the license is in `src/chordlark/analysis/btc/LICENSE` |
| chords-db guitar and ukulele chord shapes (converted by `scripts/build_shapes.py`, commit `df06fa7`) | `web/src/data/shapes.json` | MIT, © 2016 David Rubert, <https://github.com/tombatossals/chords-db> |

## Python packages in the image

| Package | License |
|---|---|
| beat-this | MIT |
| torch, torchaudio (CPU builds) | BSD-3-Clause |
| librosa | ISC |
| numpy | BSD-3-Clause (bundled parts: 0BSD, MIT, Zlib, CC0-1.0) |
| scipy | BSD-3-Clause |
| scikit-learn, joblib, threadpoolctl | BSD-3-Clause |
| numba | BSD-2-Clause |
| llvmlite | BSD-2-Clause and Apache-2.0 WITH LLVM-exception |
| soundfile | BSD-3-Clause |
| soxr (python-soxr, with libsoxr) | **LGPL-2.1-or-later** (see below) |
| pooch, lazy-loader, decorator, platformdirs, packaging | BSD / MIT / Apache-2.0 |
| msgpack | Apache-2.0 |
| einops, rotary-embedding-torch | MIT |
| sympy, mpmath, networkx, jinja2, markupsafe, fsspec, filelock (torch dependencies) | BSD / MIT |
| fastapi, pydantic, pydantic-core, annotated-types, annotated-doc, typing-inspection | MIT |
| starlette | BSD-3-Clause |
| uvicorn, httptools, uvloop, watchfiles, websockets, python-dotenv, pyyaml, h11, anyio, click | BSD-3-Clause / MIT / Apache-2.0 |
| python-multipart | Apache-2.0 |
| argon2-cffi, argon2-cffi-bindings | MIT |
| PyJWT | MIT |
| cryptography | Apache-2.0 OR BSD-3-Clause |
| cffi, pycparser | MIT-0 / BSD-3-Clause |
| requests, urllib3, idna, charset-normalizer | Apache-2.0 / MIT / BSD-3-Clause |
| certifi | **MPL-2.0** (see below) |
| typing-extensions | PSF-2.0 |
| setuptools | MIT |
| opentelemetry-api | Apache-2.0 |
| narwhals, cloudpickle | MIT / BSD-3-Clause |

Only for the experimental YouTube import:

| Package | License |
|---|---|
| yt-dlp | Unlicense (public domain) |
| yt-dlp-ejs | Unlicense, MIT and ISC |
| brotli | MIT |
| pycryptodomex | BSD-2-Clause and public domain |

yt-dlp's optional `mutagen` dependency (GPL) is deliberately not installed.

The exact versions are in `uv.lock`.

## Web app (bundled into the page)

| Package | License |
|---|---|
| React, React DOM, scheduler | MIT, © Meta Platforms, Inc. and affiliates |
| Tailwind CSS (generated CSS, including its base styles) | MIT, © Tailwind Labs, Inc. |

Build and test tools (Vite, TypeScript, vitest, Playwright, ruff, pytest, httpx, mir_eval and
their dependencies) are used to build and test Chordlark and are not shipped.

## Programs in the Docker image

| Program | License |
|---|---|
| Debian 12 base system (from the official `python:3.12-slim-bookworm` image) | Various free licenses, see `/usr/share/doc/*/copyright` in the image |
| Python 3.12 | PSF-2.0 |
| FFmpeg and ffprobe (Debian package) | **GPL-2.0-or-later as built by Debian** (see below) |
| tini | MIT |
| prlimit (util-linux, part of the Debian base) | GPL-2.0-or-later |
| Node.js 22 (from the official `node:22-bookworm-slim` image; only used by yt-dlp) | MIT, with bundled components under their own licenses (see the Node.js `LICENSE`) |

## Components that are not MIT, BSD or Apache-2.0

Chordlark's own code, its models and its chord data are all MIT. A few parts of the stack it runs
on use other free licenses. They are used unmodified, as separate programs or as dynamically
loaded libraries, and their source is available from the links below:

- **FFmpeg** (Debian's build, GPL-2.0-or-later because Debian enables GPL parts) is run as a
  separate program to read and convert files; Chordlark does not link to it. Source:
  <https://packages.debian.org/source/bookworm/ffmpeg>.
- **soxr** (LGPL-2.1-or-later) is a required dependency of librosa, used unmodified as a Python
  extension; it can be replaced by another build of the same library. Source:
  <https://github.com/dofuuz/python-soxr>.
- **certifi** (MPL-2.0) is the CA certificate bundle used by `requests` (a dependency of librosa's
  `pooch` and of yt-dlp). Source: <https://github.com/certifi/python-certifi>.
- **util-linux** (`prlimit`, GPL-2.0-or-later) is part of the Debian base system and is run as a
  separate program to limit ffmpeg's memory and CPU time.
- **typing-extensions** (PSF-2.0), **librosa** (ISC) and **yt-dlp** (Unlicense) are permissive
  licenses with the same effect as MIT.
