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
  Chords mode.
- **Extended chords** (7ths, 6ths, sus) are often reported as the plain chord, or the other way
  round.
- **Slash chords** are only shown with **Simple chords** off. They are found conservatively: it
  is better to show G than a wrong G/B. Missed
  most often: a bass that changes within the bar (C – C/E in two beats), songs without a bass
  instrument (where the guitar's lowest note is the bass), and bass notes that the chord model
  hides by naming a different chord (G/D heard as D). A pedal note that is not in the chord (G
  over a C bass) is not written either.
- **Bar lines one beat off.** If the downbeat is found on the wrong beat, every chord change looks
  shifted. In Beat mode, select the whole song (or the stretch where it is off) and move the
  **Bar lines** by a beat, or select the beat where a bar should start and choose **A bar starts
  here** (see [Fixing the beat](#fixing-the-beat)).
- **The beat at half or twice the speed**, or **between the real beats**: a ballad counted at
  double time, a shuffle counted on the off-beats, sometimes only in one section. The tempo line
  in Beat mode shows such a stretch as a jump to twice or half the song's tempo. Select it (or the
  whole song) and use **Twice as many beats**, **Half as many beats** or **Half a beat →**.
- **A change a beat early or late.** A single chord change can land a beat off, mostly where the
  harmony moves on a weak beat. In Chords mode, click the chord and use **Move where it starts**
  (or [ and ]) to shift it by a beat.
- **Tempo changes, rubato and free time** (solo piano, classical) confuse the beat finder; chords
  are then fitted to a poor grid. Where the music is steady but the beats found wobble, **Even
  out** in Beat mode spaces them evenly.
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

- Choose **Chords** above the grid, then click (or tap) any chord in the bar grid or the
  timeline. Playback jumps there and the editor opens.
- **Maybe it's…** lists the model's next guesses with their probabilities.
- Or choose a **root**, a **type** and a **bass note** (/B makes G into G/B; **Root** removes it).
  Changing the root or the type keeps the bass note. With **Simple chords** on, a bass note is
  kept but not shown.
- From one beat, the chord changes from there on, up to the next change (splitting the chord if
  you clicked inside it). Select a stretch instead (Shift-click, drag, or click a bar number; on
  a phone, **Select to…** or **This bar**) to set one chord for just that stretch: the chord after
  it carries on after it. Typing a chord and Enter goes on to the next chord, or for a stretch to
  the next stretch as long.
- **Remove change** joins the chord to the one before it.
- **New key from here** starts a key change at the beat you clicked.
- Click a **key** above the grid (or on the timeline) to fix it: choose its **key note** and
  **major or minor**, **move the key change** by a bar or a beat, or **remove** it, so the key
  before it carries on. Chord names follow the keys you set. A key with two names (D♭ or C♯
  major, G♭ or F♯, B or C♭; E♭ or D♯ minor, G♯ or A♭, B♭ or A♯) shows **Written as** to choose
  one. Chords are spelled as the key's scale is written: C♯ major has E♯m and B♯dim, C♭ major
  F♭ and C♭ (so do G♭ major and E♭ minor). Transposed, the key keeps its sharps or flats where it
  can: C♯ major up a fourth is F♯ major, not G♭. Keys found by the analysis use the usual name.
- **Save** stores your version; **Back to detected** (in the ⋯ menu beside Save) throws it away.
  Undo and redo bring back the selection with each edit. Exports and prints use the saved chords.

## Fixing the beat

Chords are fitted to the beats and bars that were found first, so a wrong beat makes the chords
look wrong too. Choose **Beat** above the grid. The grid then draws each beat as wide as it is
long, shows each bar's tempo (in amber where it is far from the song's), and stripes the beats
that are uneven: more than 15 % longer or shorter than the beats on each side of them (the three
before and the three after). A clean tempo change is not marked, because each beat is like the
beats on one side of it. Above the grid, a tempo line shows the whole song, with the song's
tempo, twice it and half it marked; click it to go there. **Metronome** plays a click on every
beat as the song plays, higher where a bar starts (on a phone it is in the ⋯ menu; its volume is
in the Sound menu beside the speed), so you can hear whether the beats are right.

Select what to fix: a beat, a stretch (Shift-click, drag, or click a bar number; on a phone, tap
a beat and then **Select to…**, or under **More** choose **This bar**, **8 bars**, **To the
end** or **Whole song**), or the whole song (Ctrl/⌘+A). The fixes work on the selection:

- **Twice as many beats** adds a beat between each two (the beat was found at half the speed);
  **Half as many beats** keeps every other one, those on the side of the first bar line. The
  bars keep their number of beats, so the selection gets twice or half as many bars, laid out
  from its first bar line; the bars after it follow on.
- **Even out** spaces the beats evenly. Even out to **Beats**: the first selected beat and the
  beat after the selection stay where they are (at the end of the song: the first and the last
  selected beat), and the number of beats stays the same unless you change it with − and +. Even
  out to **Tempo**: the beats are laid out at exactly the tempo you set (20 to 300 BPM, typed or
  with − and +), from the first selected beat, as many as fit before the beat after the selection
  (only the last gap, to that beat, can be a little longer or shorter); at the end of the song, as
  far as the last selected beat. It starts at the selection's own tempo. The note under it says
  how many beats that makes. On a phone, Even out in the bar at the bottom keeps the number of
  beats; the tempo is under **More**.
- **← A little** and **A little →** move the beats by a tenth of a beat; **Half a beat →** moves
  them half a beat later (beats found between the real ones).
- **Beats per bar** (2 to 12): for the whole song, a song in 3/4 shown in 4 or the other way
  round; for a stretch, its bars get that many beats, and the bars after it start where they did.
- **Bar lines** (← A beat / A beat →) moves the bar lines in the selection by a beat.
- At a single beat: **A bar starts here** (the bars from there on start on it), **Remove this
  beat** (a beat found where there is none), **Add a beat after it** (one that was missed: halfway
  to the next beat), and on the first beat **Add a beat before it** too. For a stretch: **Remove
  these beats**.

A note above the fixes says when a selection looks like the beat at half or twice the speed, or
has uneven beats. **N** goes to the next uneven beat.

Chords and keys stay where they are in the song: a chord that changed on a removed beat changes
on the next one. Undo works as for chords.

Once the beats are right, **Find chords on these beats** (beside Save; on a phone, in the ⋯ menu)
saves your changes and runs the chord models on your beats and bars (skipping the beat finder, so
it takes a few seconds). The chords you had stay on screen until you choose **Show the new
chords**, which replaces the chords and keys you changed by hand with the new ones, on your beats.

## Measuring it yourself

There is no public number for "your songs", but you can make one:

1. Open a song, correct its chords until every one is right, and **Save**.
2. Switch on **I've checked every chord**, in the ⋯ menu beside Save (it shows once your
   changes are saved). If the chords found were all right, you can switch it on without changing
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
