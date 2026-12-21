# Chordlark

Chordlark finds the chords of a song on your own computer. Give it an audio or video file and it
finds the beat, the bars, the chords, the key and the tempo, then plays the song with the current
chord lit up as it goes. No GPU, no cloud service, no account.

**Chords are detected automatically, and some will be wrong.** Chordlark is built to make fixing
them quick: choose **Chords** above the grid, click a chord to see what else it might be (or type
the right one), save.

## What it does

- **Library**: upload songs (audio or video), search, rename, delete.
- **Find chords**: as soon as a song is added (songs added together wait their turn), the beat
  and the bar lines, then the chords, with two chord models listening together and a correction
  for recordings that are a little sharp or flat. A 4-minute song takes about 10 seconds on a
  4-core machine (see [docs/phase0.md](docs/phase0.md)).
- **Play along**: the current chord large, the next chord, the beat within the bar, and either a
  bar grid (numbered bars, one cell per beat) or a timeline. The view follows the music until you
  scroll; "Back to now" takes you back. Playback can be slowed down without changing pitch. The
  screen stays on while a song plays (where the browser allows it: over HTTPS, or on localhost).
- **Sound** (the speaker beside the speed): the song's volume, **auto volume** (every song at
  about the same loudness: each song is measured once when it's added, and turned up or down
  towards −16 LUFS, never so far up that it would distort), and two things to play along with,
  each with its own volume: **the chords** as shown (a soft keyboard sound, in the recording's
  key and tuning, struck at each chord and each bar) and a **metronome** (a click on every beat,
  higher where a bar starts). Remembered in the browser.
- **Chord shapes** for guitar and ukulele (from chords-db) and piano, with a left-handed option.
- **Keys**: the grid and the timeline show the key at the start and at every key change, and
  chords are named in the key they are in (B♭, not A♯, after a step up from A). Click a key to
  change it, move the key change or remove it. A key with two names can be written either way:
  C♯ or D♭ major, F♯ or G♭, B or C♭ (and D♯ or E♭ minor, G♯ or A♭, A♯ or B♭); its chords
  follow, with E♯ in C♯ major and F♭ in C♭ major.
- **Tuning**: what A is tuned to in the recording (standard is A = 440 Hz). A recording tuned
  10 cents or more away, such as A = 432 Hz or an old tape running a little fast, says so, with
  what to set your tuner to; its chords are named as the nearest ones. Songs whose chords were
  found before 0.4 show it after "Find chords again".
- **Transpose**, **capo** (with a suggestion for open shapes, such as "Capo 2: play G, C, D, Em"),
  and **simple chords** (on by default: G7 shows as G, Am7 as Am, D/F♯ as D).
- **Slash chords**: where the bass clearly plays another note than the root, the chord is written
  with it (D/F♯, Am/G), shown with simple chords off. Found conservatively; see
  [docs/accuracy.md](docs/accuracy.md).
- **Three modes** above the grid: **Play** (the default: a click only plays from there, so playing
  along never changes anything), **Chords** and **Beat**. In both edit modes, click a beat to
  select it, or select a stretch: Shift-click, drag, or click a bar number (on a phone: tap a
  beat, then **Select to…**). Undo, redo and save are in the same place in both, and "Back to
  detected" in the ⋯ menu beside them.
- **Fix chords** in Chords mode: from one beat, a chord changes from there on, to the model's
  alternatives, any root, chord type and bass note, or a name you type (Am, F♯7, B♭/D); for a
  stretch, one chord for just that stretch. Move where a chord starts by a beat, remove a change,
  start a new key from a beat.
- **Fix the beat** in Beat mode, for the whole song or just a stretch: twice or half as many
  beats, even out beats that wobble (to a number of beats, or to a tempo you set, in BPM), move
  beats a little or half a beat, beats per bar and the bar lines; at a single beat, start a bar
  there, remove it or add a missed one. A tempo line above the grid shows where the tempo jumps or
  wobbles, uneven beats are striped, and the metronome lets you hear whether they're right. Then find the chords again on the corrected
  beats (see [Fixing the beat](docs/accuracy.md#fixing-the-beat)).
- **Log in** with one password, or with **single sign-on** (OpenID Connect: Authentik, Keycloak,
  Google, …) where everyone has their own songs (see
  [configuration](docs/configuration.md#single-sign-on-authoidc)).
- **Measure** how well chords are found on your own music: mark the songs whose chords you have
  checked, and `chordlark eval --library` scores them (see
  [Measuring it yourself](docs/accuracy.md#measuring-it-yourself)).
- **Export** a ChordPro chart, plain text or JSON, or print / save as PDF.
- **Keyboard**: space plays or pauses, and in Play mode ← and → move one bar. Ctrl/⌘+Z undoes an
  edit, Ctrl/⌘+Shift+Z redoes it. In the edit modes, ← and → choose a beat and ↑ and ↓ a bar (with
  Shift, a stretch), and space plays from the selection. In Chords mode, type a chord name and
  Enter to set it and go on to the next chord; [ and ] start the chord a beat earlier or later,
  Delete joins it to the chord before. In Beat mode, D, H and E double, halve and even out the
  selected beats (the full list is under "Keyboard shortcuts" in each edit mode).
- **Version**: at the bottom of every page (signed in), such as "Chordlark 1.2.3 · build 42", so
  it's clear which release is deployed ("development version" for a build of your own).
- **Experimental**: import from YouTube with yt-dlp (off by default; see
  [docs/youtube-import.md](docs/youtube-import.md)).

It works on phones too: the grid wraps, the chord shapes and editor open in a sheet from the
bottom, and in Beat mode the most used fixes sit in a bar at the bottom of the screen.

## Run it

You need Docker with Compose, about 4 GB of free disk for the image, and 2 GB of RAM. The image is
for x86-64 and arm64 (64-bit Raspberry Pi OS, Apple silicon through Docker Desktop).

```bash
echo "APP_PASSWORD=pick-a-long-password" > .env
```

```bash
docker compose up --build
```

Then open <http://localhost:8080> and log in with that password. The first build downloads the
Python packages and the model weights (about 140 MB, each checked against a pinned SHA-256) and
takes a few minutes. After that the container needs no internet access at all.

If Docker Hub refuses with "429 Too Many Requests", build from Google's mirror of the same base
images instead:

```bash
docker compose build --build-arg PYTHON_IMAGE=mirror.gcr.io/library/python:3.12-slim-bookworm --build-arg NODE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim
```

Songs, chords and settings are kept in the `chordlark-data` volume. To reach Chordlark from other
devices, put it behind a reverse proxy with HTTPS; see
[docs/privacy-and-security.md](docs/privacy-and-security.md). Over plain HTTP on another device,
the app works, but the screen can dim while a song plays: browsers only let pages keep the
screen on over HTTPS.

### On Kubernetes

A Helm chart is in [charts/chordlark](charts/chordlark/README.md): one pod with a volume for the
library, a generated password, an optional ingress, and a network policy that blocks all outbound
traffic. Releases publish it, with the image for x86-64 and arm64, to the GitHub Container
Registry:

```bash
helm install chordlark oci://ghcr.io/nltimv/charts/chordlark --namespace chordlark --create-namespace
```

## Command line

The same analysis is available without the web app:

```bash
docker compose run --rm -v "$PWD:/songs:ro" chordlark chordlark analyze /songs/song.mp3 --format chordpro
```

`chordlark analyze --help` lists the options: `--format chordpro|txt|json`, `--transpose`,
`--capo N|auto`, `--simple`, `--out FILE`.

## Documentation

- [Configuration](docs/configuration.md): every setting.
- [Accuracy](docs/accuracy.md): what to expect, and what goes wrong.
- [Releasing](docs/releasing.md): tagging a version publishes the image and the chart.
- [Privacy and security](docs/privacy-and-security.md): what is stored, network access, running
  it on a server.
- [YouTube import (experimental)](docs/youtube-import.md).
- [Helm chart](charts/chordlark/README.md): running it on Kubernetes.
- [Phase 0 notes](docs/phase0.md): models chosen, timings, measurements.
- [Third-party notices](THIRD_PARTY_NOTICES.md): every component and its license.

## Develop

Requirements: Python 3.12 with [uv](https://docs.astral.sh/uv/), Node.js 22, ffmpeg.

```bash
uv sync --extra youtube
```

```bash
uv run chordlark fetch-models --dir models
```

```bash
cd web && npm ci && npm run build && cd ..
```

```bash
DATA_DIR=./data APP_PASSWORD=dev-password uv run chordlark serve
```

For UI work, `ANALYZER=mock` skips the models (it returns C–G–Am–F at 120 BPM), and `npm run dev`
in `web/` serves the UI with hot reload on port 5173, passing `/api` to the server on port 8080.

Tests:

```bash
uv run ruff check src tests scripts && uv run pytest
```

```bash
uv run pytest -m models
```

```bash
cd web && npm test && npm run build && npx playwright test
```

```bash
scripts/check_chart.sh
```

`pytest -m models` runs the real models on generated songs. The Playwright walkthrough starts the
server with the mock analyzer and runs at desktop and phone size. `scripts/check_chart.sh` lints and
validates the Helm chart (it needs helm and kubeconform); `scripts/test_chart.sh IMAGE` installs it
into a [kind](https://kind.sigs.k8s.io/) cluster (`kind create cluster --name chordlark`) and checks
it there. `chordlark eval` scores the chords found against known ones: the songs you marked as
checked in the app (`--library`) or a folder of songs with `.lab` files; see
[Measuring it yourself](docs/accuracy.md#measuring-it-yourself).

## License

MIT, see [LICENSE](LICENSE). The model weights and the other components are listed with their
licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
