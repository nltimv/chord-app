# Phase 0 notes: timings and choices

Measured on 2026-12-06 in a cloud container: 4 vCPUs (x86-64), 15 GB RAM, no GPU, Python 3.12,
torch 2.11.0+cpu. Your machine will differ; the app measures itself after each run and updates
its estimates.

Since 0.3 there is one level, Standard. There was also *Fast* (beat_this's small model and one
chord model), but it was only about 2 seconds quicker for a 4-minute song (table below) and
Standard is quick enough for everything, so it was removed. Its measurements below are kept as
they were taken.

## Stack checks

| Question from the plan | Answer |
|---|---|
| CPU torch installs without CUDA | Yes: `torch==2.11.0+cpu`, `torchaudio==2.11.0+cpu` from the PyTorch CPU index. torchaudio stops at 2.11 (it is in maintenance), and beat_this needs it for its mel spectrogram, so torch is pinned to 2.11. |
| beat_this weights' terms | MIT, like the code. The beat_this README: "The code and the published model weights are released under the MIT license." |
| beat_this DBN (madmom) | Not used: `dbn=False`, madmom is not installed. |
| BTC weights load in the vendored code | Yes, `strict=True`, with `torch.load(weights_only=True)`. The original file stores its mean/std as numpy scalars, which are allowlisted explicitly; no pickled code runs. |
| ChordMini "BTC-CL" checkpoint loads in BTC's code | Yes, `strict=True`, `weights_only=True`, same 170-class order. MIT. |
| arm64 | CPU wheels for torch 2.11.0 and torchaudio 2.11.0 exist for `manylinux_2_28_aarch64`. Not run on real arm64 hardware here; CI builds the arm64 image with QEMU. |

## Timings (4-minute synthetic song, 241.5 s)

| Level | Threads | Model load (once per worker) | Analysis | Of which: beats | chords | Peak memory |
|---|---|---|---|---|---|---|
| Fast (small0 + BTC-CL) | 4 | 1.2 s | 6.6 s | 4.9 s | 1.5 s | 0.53 GB |
| Standard (final0 + BTC-CL) | 4 | 1.3 s | 8.8 s | 7.1 s | 1.4 s | 0.59 GB |
| Standard | 1 | 1.4 s | 22.8 s | 20.6 s | 2.0 s | 0.60 GB |

Decoding takes about 0.25 s. Finding the beat is about 80% of the time.

**Updated targets (plan §5), 4-minute song on 4 cores:** Fast ≤ 10 s, Standard ≤ 15 s. These are
well under the plan's guesses (20 s / 45 s). A Raspberry-Pi-class machine will be several times
slower. The UI's first estimate uses 0.03 s (Fast) and 0.04 s (Standard) per second of song and
then learns from each run.

**Memory:** about 0.6 GB per analysis worker, plus the web server. 2 GB of RAM is plenty for
Standard with one analysis at a time.

## Results

Synthetic songs (numpy additive synthesis + kick and hi-hat), chord at the middle of each bar:

| Song | Fast | Standard | Tempo (true) | Meter |
|---|---|---|---|---|
| C–G–Am–F, 120 BPM, 8 bars | 8/8 | 8/8 | 120.0 (120) | 4/4 |
| D–Bm–G–A7, 95 BPM, 12 bars | 12/12 | 12/12 | ≈94–95 (95) | 4/4 |
| G–C–D–Em, 140 BPM, 3/4, 12 bars | 12/12 | 12/12 | ≈140 (140) | Fast: none; Standard: 3/4 |
| Dm7–G7–Cmaj7–A7, 100 BPM | 8/8 maj/min (6/8 exact: Cmaj7 heard as C) | same | 100.0 | 4/4 |

BTC and BTC-CL gave the same answers on the synthetic songs. On a real 4-minute recording (the
example clip in the BTC repository, used locally only) both gave the same, sensible progression;
BTC-CL was more confident and switched less between near-identical chords (F♯ / F♯7, Bmaj7 / B6).

Tempo: the median beat interval is quantised by beat_this's 20 ms frames (140 BPM read as 136 or
143), so the tempo is the mean of the intervals within 15% of the median instead.

## Choices

- **Chords:** ChordMini's BTC-CL checkpoint at Fast. Same network and speed as BTC, the paper
  reports +1.55% and our checks agree it is at least as good. Standard averages BTC-CL and the
  original BTC weights, and both levels correct for tuning (see [Accuracy work](#accuracy-work)).
- **Beats:** `small0` at Fast, `final0` at Standard. small0 is only about 30% faster on this CPU.
- **Windows:** BTC runs on 108-frame windows that overlap by half; outputs are blended with a
  taper so each frame is decided mostly by windows where it sits near the middle.
- **Smoothing:** the per-beat chord probabilities go through a Viterbi pass where every change
  costs 0.7 (log-probability). This removes one-beat flickers without hiding real changes.
- **Pushed chords:** a chord played half a beat before the bar line used to land one whole beat
  early, because it fills half of the beat before. The second half of each beat now counts 0.3 in
  that beat's vote, and a change on a weak beat (not a bar line or the middle of a 4/4 bar) costs
  0.2 more. On generated songs (pushes, two chords a bar, changes on beats 2 and 4, a chord on
  every beat; 70–170 BPM; onsets moved by up to ±40 ms or 60 ms late) the changes that are not
  on the charted beat went from 156 to 59 out of 780; at 100 BPM with exact timing, from 44 to 0
  out of 260. What remains is mostly at 140 BPM and above (a chord on every beat, or pushed
  chords two to a bar), where a beat is only four or five of the model's 0.09-second frames.
- **Key:** Krumhansl–Kessler profiles on the CQT chroma, plus the chord-tone histogram and a bonus
  for the tonic chord's share of the song.
- **Bass notes:** the CQT's power per semitone from C1 up, weighted (full from C2 to E2, fading
  out by A3; the lowest octave at a quarter, because short notes there smear over two or three
  semitones and their octave says the same more sharply), folded to 12 pitch classes, and
  averaged per beat weighted by loudness. A chord gets a bass note when one note has at least
  35 % of the bass energy, 2.5 times the root's, and is a chord tone or a seventh; inside a
  chord a Viterbi pass over root and allowed bass notes (a change costs 2) may split it where a
  new bass lasts a bar. Measured per beat on 69 generated songs through the full pipeline
  (descending lines such as C – G/B – Am – Am/G, D/F♯, Em/G, B7/D♯; bass held, in eighths, or
  absent; guitar, piano or high chord voicings; 96–128 BPM; plain songs with held, root–fifth,
  walking and octave bass lines): 1015 of 1200 slash-chord beats found, none with the wrong
  bass, and no slash chord on any of 6112 plain beats. Peak-picking the low spectrum found
  slightly more but invented slash chords on eighth-note bass lines, so it was dropped.
- **Key changes:** each bar is scored for the 24 keys from itself and four bars either side, the
  scores are reduced to the 12 key signatures, and a Viterbi pass picks a signature per bar where a
  change costs 24 (three times that to a neighbouring signature, so ♭VII and IV sections don't
  count). Regions shorter than 8 bars are folded into a neighbour, each region gets its own key,
  and each change is moved up to 2 bars to where the bars on either side fit their keys best. On
  13 generated songs through the full pipeline (7 with changes: up a semitone, A to B♭, up a whole
  step, G to E♭ and back, a final chorus up; 6 without: pop, a verse in A minor with a chorus in
  C, rock with ♭VII, minor with V, secondary dominants, borrowed iv and ♭VI) every change was
  found at the right bar and no song without one got one. With 30 % of the chords replaced at
  random and noise added to the pitch content, 3 of 260 runs went wrong (two extra changes, one
  missed); 83 % of the changes found were on the right bar and 94 % within one bar.

## Accuracy work

Measured on 2026-12-07 (same machine) before turning anything on: three ideas for better chords,
each on its own and together. Test songs, used locally and not part of the repository:

- **GuitarSet** (Xi et al., ISMIR 2018, CC BY 4.0): 156 comping clips, solo acoustic guitar in
  five styles (bossa nova, funk, jazz, rock, singer-songwriter), 80 minutes, with the chords the
  players read: major, minor, 7 and m7♭5. Real recordings, but no band. The guitars
  are tuned up to 19 cents sharp (median +8).
- **AAM** (Ostermann et al., 2023, CC BY 4.0), its first 20 songs: generated full-band songs
  (drums, bass, keys, guitars, a melody), 52 minutes, major and minor chords exact to the beat.
  In tune.
- **AAM detuned**: the same 20 songs played 40 cents sharp or 35 cents flat (every other song),
  by resampling.

Share of time right as `chordlark eval` scores it (its majmin and root scores match mir_eval's to
the hundredth of a percent on these songs; a test checks they agree). Beats from Standard's beat
finder in every row; simple / majmin:

| Chords found with | GuitarSet | AAM | AAM detuned |
|---|---|---|---|
| BTC-CL (as before) | 78.3 / 79.8 | 93.0 / 92.6 | 90.4 / 90.2 |
| BTC-CL + tuning correction (**Fast now**) | 78.2 / 79.8 | 92.9 / 92.6 | 93.2 / 92.9 |
| Original BTC instead of BTC-CL | 78.0 / 79.5 | 94.1 / 93.9 | |
| BTC-CL and BTC averaged | 78.4 / 79.9 | 93.9 / 93.6 | 91.6 / 91.6 |
| BTC-CL and BTC averaged + tuning correction (**Standard now**) | 78.7 / 80.4 | 93.9 / 93.6 | 93.8 / 93.5 |
| BTC-CL, also heard a semitone up and down | 77.6 / 79.2 | 93.7 / 93.5 | 90.7 / 90.7 |
| Both models, each also a semitone up and down | 77.5 / 79.3 | 94.2 / 94.0 | |
| BTC-CL + repeated sections pooled | 78.7 / 80.1 | 92.4 / 92.1 | 90.4 / 90.2 |

What this says, and what was done:

- **Differences on songs in tune are small**, about a point either way, and they go up for some
  songs and down for others (Standard now against before on GuitarSet: 46 clips better, 36
  worse, by more than half a point majmin). Half a point is within the noise.
- **Tuning correction** (both levels): the peaks of an 8192-point spectrum, placed between bins
  by a parabola, are compared with the nearest equal-tempered note; the loudness-weighted average
  of the offsets (taken as angles, so +49 and −49 cents agree) moves the constant-Q bins. It finds
  a resampled song's detuning to within 2 cents and takes under 0.1 s. Neutral in tune, as it
  should be; on the detuned songs it brings the score back to where it is in tune (90.4 → 93.2).
- **Two models averaged** (Standard): the only change that lost on neither set. With tuning
  correction, +0.4 / +0.6 on GuitarSet, +0.9 / +1.0 on AAM, +3.4 / +3.3 detuned. The chord step
  for a 4-minute song goes from 0.54 to 0.87 s; finding the beat takes 7.7 s, so the whole
  analysis is no slower that one can tell.
- **Heard a semitone up and down** (the spectrogram moved by one semitone each way, the answers
  moved back, everything averaged): better on AAM, worse on GuitarSet, and three times the chord
  step. Not used. The original BTC weights on their own are best on AAM but below BTC-CL on
  GuitarSet. Not used alone.
- **Repeated sections pooled** (each beat's chord probabilities averaged with the same beat in
  sections a whole number of bars away whose chords, over four bars, are heard much the same,
  where the beats' pitch content is alike too): it finds repeats well, 96 to 99 % of the beats it
  pairs have the same chord in the reference, but there is little to fix. Where the model mishears
  a chorus, it mostly mishears every repeat the same way: on AAM only 39 of 3723 pairs had one
  beat heard right and the other wrong, while 126 joined a rightly heard beat to a different
  chord. It helped on GuitarSet (+0.4) and hurt on AAM (−0.6); with stricter matching (0.9 instead
  of 0.8) it changed almost nothing on either, and looser matching (0.7, or two bars instead of
  four) pairs more beats whose chords differ. Not used.

Shifted runs and repeats stay in `chordlark eval --compare`, which can show whether they help on
your own checked songs.
