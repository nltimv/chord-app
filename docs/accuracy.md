# Accuracy: what to expect

Chordlark detects chords automatically. It gets many songs mostly right and some songs badly
wrong. The app says so on every song page, marks the chords it is least sure of with a dotted
underline, and makes fixing a chord a two-click job. Treat the result as a first draft.

## How it works

1. **Reading the song.** ffmpeg decodes the file to mono audio.
2. **Finding the beat.** [beat_this](https://github.com/CPJKU/beat_this) (JKU Linz, 2024) finds
   the beats and the downbeats (the first beat of each bar). *Fast* uses its small model,
   *Standard* its full one. From these Chordlark works out the tempo and whether the song is in
   3 or 4 (other meters are not detected; the grid then shows beats in groups of four).
3. **Finding the chords.** A BTC transformer (Park et al., ISMIR 2019) with the
   [ChordMini](https://github.com/ptnghia-j/ChordMini) "BTC-CL" weights listens to a
   constant-Q spectrogram and gives, about every 0.09 seconds, a probability for each of 170
   chords: 12 roots × 14 types (major, minor, 7, maj7, m7, 6, m6, sus2, sus4, dim, aug, dim7, m7♭5,
   m(maj7)), "no chord" and "unclear".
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

On generated test songs (clean synthesised chords with drums) every bar comes out right at both
levels; see [phase0.md](phase0.md). Real recordings are harder, and there is no public number for
"your songs".

## What tends to go wrong

- **Related chords get mixed up**: Am and C, Em and G, Dm and F share two of their three notes.
  The model's second guess is often the right one; it is listed first when you click a chord.
- **Extended chords** (7ths, 6ths, sus) are often reported as the plain chord, or the other way
  round.
- **Slash chords** are only shown with **Simple chords** off. They are found conservatively: it
  is better to show G than a wrong G/B. Missed
  most often: a bass that changes within the bar (C – C/E in two beats), songs without a bass
  instrument (where the guitar's lowest note is the bass), and bass notes that the chord model
  hides by naming a different chord (G/D heard as D). A pedal note that is not in the chord (G
  over a C bass) is not written either.
- **Bar lines one beat off.** If the downbeat is found on the wrong beat, every chord change looks
  shifted. Use **Move bar lines** (← 1 beat / 1 beat →) to fix the whole song at once.
- **Tempo changes, rubato and free time** (solo piano, classical) confuse the beat finder; chords
  are then fitted to a poor grid.
- **Songs where the voice carries the harmony**, a cappella, heavy distortion, or dense
  orchestration.
- **Meters other than 3 and 4**, such as 6/8 or 7/8, are shown as 3 or 4, or as plain beats.
- **Tuning**: a song tuned noticeably away from A = 440 Hz may come out a semitone off.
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

## Measuring it yourself

`chordlark eval DIR` analyses every audio file in `DIR` that has a matching `.lab` file (Harte
chord labels, as in the Isophonics and Billboard datasets) and prints the mir_eval scores (root,
major/minor, MIREX and sevenths), weighted by duration.
