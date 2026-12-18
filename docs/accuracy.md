# Accuracy: what to expect

Chordlark detects chords automatically. It gets many songs mostly right and some songs badly
wrong. The app says so on every song page, marks the chords it is least sure of with a dotted
underline, and makes fixing a chord a two-click job. Treat the result as a first draft.

## How it works

1. **Reading the song.** ffmpeg decodes the file to mono audio.
2. **Finding the beat.** [beat_this](https://github.com/CPJKU/beat_this) (JKU Linz, 2024) finds
   the beats and the downbeats (the first beat of each bar), with its full model. From these
   Chordlark works out the tempo and whether the song is in 3 or 4 (other meters are not
   detected; the grid then shows beats in groups of four).
3. **Finding the chords.** A BTC transformer (Park et al., ISMIR 2019) with the
   [ChordMini](https://github.com/ptnghia-j/ChordMini) "BTC-CL" weights listens to a
   constant-Q spectrogram and gives, about every 0.09 seconds, a probability for each of 170
   chords: 12 roots × 14 types (major, minor, 7, maj7, m7, 6, m6, sus2, sus4, dim, aug, dim7, m7♭5,
   m(maj7)), "no chord" and "unclear". First, Chordlark measures how far the recording is tuned
   from A = 440 Hz and lines the spectrogram up with that, so a song that is a little sharp or
   flat is still heard on the right notes. Chordlark also runs the original BTC weights on the
   same spectrogram and averages the two models' probabilities: they make different mistakes.
4. **Fitting chords to the beat.** The probabilities are averaged per beat and smoothed so a chord
   only changes when the evidence is clear (a short flicker costs more than it gains). The start
   of each beat counts more than its second half, and a change on the bar line is slightly
   preferred, so a chord that is played half a beat early (a "push") is written on the beat it
   leads into, as a chord chart would.
5. **Finding the bass note.** The low end of the spectrum (roughly 30 to 200 Hz) is folded into
   a "bass chroma" per beat. A chord becomes a slash chord (Em/G, D/F♯, Am/G) only when one note
   clearly dominates the bass: at least 35 % of the bass energy and 2.5 times as much as the
   root, and it has to be the chord's third, fifth or seventh (or a seventh below a triad, as in
   C/B♭). The chord model can't tell Am from Am/G (same notes), so where the bass changes under a
   held chord the chord is split, but only if the new bass lasts at least a bar: a walking bass
   line or a bass that alternates between root and fifth is not written out.
6. **Finding the key.** Krumhansl–Kessler key profiles on the song's pitch content, weighted by
   the chords found. For songs of 24 bars or more Chordlark also looks for **key changes**: it
   scores every bar (with its neighbours) for all keys and only accepts a change that lasts at
   least 8 bars and is clearly better than staying put. Chord names follow the key they are in, so
   a step up from A to B♭ reads B♭, E♭, F rather than A♯, D♯, F. The bar grid and the timeline
   show the key at the start and where it changes, and the exports mark key changes too.

Nothing is sent anywhere; everything runs on your CPU.

## What tends to go right

- Songs with a clear band sound: guitar, piano or keyboard chords with bass and drums.
- Pop, rock, folk and singer-songwriter songs with steady tempos.
- Major and minor chords. With **Simple chords** on (the default), most remaining errors are about
  the extras (7, sus4, and so on), which simple mode hides anyway.

On public test songs, Chordlark has the root and major/minor right about 80 % of the time on
solo acoustic guitar recordings (GuitarSet) and about 94 % on generated full-band songs (AAM); on
simple generated songs (clean synthesised chords with drums) every bar comes out right. See
[phase0.md](phase0.md#accuracy-work). Your songs may do better or worse; you can
[measure it yourself](#measuring-it-yourself).

## What tends to go wrong

- **Related chords get mixed up**: Am and C, Em and G, Dm and F share two of their three notes.
  The model's second guess is often the right one; it is listed first when you click a chord in
  Edit mode.
- **Extended chords** (7ths, 6ths, sus) are often reported as the plain chord, or the other way
  round.
- **Slash chords** are only shown with **Simple chords** off. They are found conservatively: it
  is better to show G than a wrong G/B. Missed
  most often: a bass that changes within the bar (C – C/E in two beats), songs without a bass
  instrument (where the guitar's lowest note is the bass), and bass notes that the chord model
  hides by naming a different chord (G/D heard as D). A pedal note that is not in the chord (G
  over a C bass) is not written either.
- **Bar lines one beat off.** If the downbeat is found on the wrong beat, every chord change looks
  shifted. Use **Move bar lines** (← 1 beat / 1 beat →, in Edit mode) to fix the whole song at
  once, or **Start a bar here** where it goes wrong (see [Fixing the beat](#fixing-the-beat)).
- **The beat at half or twice the speed**, or **between the real beats**: a ballad counted at
  double time, a shuffle counted on the off-beats. Fix it with **Twice as many beats**, **Half as
  many beats** or **Move beats half a beat**.
- **A change a beat early or late.** A single chord change can land a beat off, mostly where the
  harmony moves on a weak beat. In Edit mode, click the chord and use **Move where it starts**
  (or [ and ]) to shift it by a beat.
- **Tempo changes, rubato and free time** (solo piano, classical) confuse the beat finder; chords
  are then fitted to a poor grid.
- **Songs where the voice carries the harmony**, a cappella, heavy distortion, or dense
  orchestration.
- **Meters other than 3 and 4**, such as 6/8 or 7/8, are shown as 3 or 4, or as plain beats.
- **Tuning**: a recording tuned up to almost a quarter tone (50 cents) sharp or flat is corrected,
  and its page shows what A is tuned to (to the nearest hertz; on resampled test songs the
  tuning is found to within 2 cents, about 0.5 Hz). From 10 cents off (A = 437 or 443 Hz), the
  page says so and what to set your tuner to. Further than a quarter tone off, a recording is
  closer to the next semitone: its chords are named a semitone up or down, and its tuning is
  measured from there. A guitar tuned down a half step sounds a semitone lower, and its chords are named as they
  sound (E♭, not E): use **Transpose** +1 to see the shapes played. A recording whose tuning
  drifts is corrected by its average.
- **Key changes** are found by key signature, so a change between a minor key and its relative
  major (A minor and C major) is not reported: both are spelled the same anyway. A section that
  leans on the IV or ♭VII chord is not reported as a change either, which means a real change by
  one sharp or flat (C to G) needs a clear, long new section to be found. A change may be placed a
  bar early or late.

## Fixing chords

- Click (or tap) any chord in the bar grid or the timeline. Playback jumps there and the editor
  opens.
- **Maybe it's…** lists the model's next guesses with their probabilities.
- Or choose a **root**, a **type** and a **bass note** (/B makes G into G/B; **Root** removes it).
  Changing the root or the type keeps the bass note. With **Simple chords** on, a bass note is
  kept but not shown. **From** (a time) changes the chord only
  from the beat you clicked, splitting it in two.
- **Remove change** joins the chord to the one before it.
- **New key from here** starts a key change at the beat you clicked.
- Click a **key** above the grid (or on the timeline) to fix it: choose its **key note** and
  **major or minor**, **move the key change** by a bar or a beat, or **remove** it, so the key
  before it carries on. Chord names follow the keys you set.
- **Save** stores your version; **Back to detected** throws it away. Exports and prints use the
  saved chords.

## Fixing the beat

Chords are fitted to the beats and bars that were found first, so a wrong beat makes the chords
look wrong too. In **Edit mode**, under **Beat and bars**:

- **Beats per bar** (2 to 12): for a song in 3/4 shown in 4, or the other way round.
- **Move bar lines** by a beat earlier or later, for the whole song.
- **Twice as many beats** adds a beat between each two; **Half as many beats** keeps every other
  one; **Move beats half a beat** moves every beat half a beat later. Each keeps the bars the
  same number of beats long.
- Click a beat for fixes there (under **This beat**): **Start a bar here** (the bars from there
  on start on it), **Remove this beat** (a beat found where there is none), **Add a beat after
  it** (one that was missed: halfway to the next beat), and on the first beat **Add a beat
  before it** too.

Chords and keys stay where they are in the song: a chord that changed on a removed beat changes
on the next one. Undo works as for chords.

Once the beats are right, **Find the chords again on these beats** saves your changes and runs the
chord models on your beats and bars (skipping the beat finder, so it takes a few seconds). The
chords you had stay on screen until you choose **Show the new chords**, which replaces the chords
and keys you changed by hand with the new ones, on your beats.

## Measuring it yourself

There is no public number for "your songs", but you can make one:

1. Open a song, correct its chords until every one is right, and **Save**.
2. Switch on **I've checked every chord**, just above the chords (it shows once your changes
   are saved). If the chords found were all right, you can switch it on without changing
   anything.
3. Do this for a handful of songs, ideally of different kinds. Saving later changes keeps the
   mark; **Back to detected** removes it.
4. Run `chordlark eval --library` where the app runs, for example:

   ```bash
   docker compose exec chordlark chordlark eval --library --compare
   ```

   ```bash
   kubectl exec deploy/chordlark -- chordlark eval --library --compare
   ```

   (With Helm, use your release's deployment name.)

It analyses every checked song again (changing nothing in the library) and prints, per song and
overall, the share of the song's time where the chord found is right:

- **simple**: as shown with **Simple chords** on: major or minor, no extras, no bass note. If you
  checked your songs with Simple chords on, this is the score that means something.
- **majmin**: root and major or minor, the usual research measure (chords that are neither, such
  as sus4 or dim, are left out).
- **root**: the root only.
- **exact**: root and chord type (7, maj7, sus4, …), without the bass note.
- **bass**: root, chord type and bass note.

With `--compare` it also shows the chords found as before tuning correction and averaging
(**before**), with each change on its own, and as Chordlark finds them now (**standard now**).
Two of the changes (**+ shifted**, the song also heard a semitone up and down; **+ repeats**,
repeated sections sharing their evidence) are not used, because they did not help on the test
songs, but they may on yours. `--json` prints every score. It takes about as long
as analysing the songs again (`--compare` adds a few seconds per song: the beat is found once),
so run it when the app is quiet.

Checking starts from the chords that were found, so where a chord could go either way you have
probably kept the one you were shown. Songs analysed with an older version give its way of
finding chords (the **before** row) a small head start.

`chordlark eval DIR` does the same for a folder of audio files with a `.lab` file of the same
name (Harte chord labels, as in the Isophonics and Billboard datasets).
