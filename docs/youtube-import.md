# YouTube import (experimental)

Chordlark can fetch a song from a YouTube link with [yt-dlp](https://github.com/yt-dlp/yt-dlp).
It is **off by default** and **experimental**:

- It is the only part of Chordlark that connects to the internet after the image is built.
- YouTube changes often, and downloads break until yt-dlp catches up. Rebuilding the image picks
  up the newest yt-dlp version allowed by the lock file; updating Chordlark updates the lock file.
- **Only import videos you have the right to download.** YouTube's terms of service restrict
  downloading, and the music in most videos is copyrighted. You are responsible for what you
  import.

## Turning it on

Set `EXPERIMENTAL_YOUTUBE_IMPORT=true`, for example in `.env`:

```
APP_PASSWORD=pick-a-long-password
EXPERIMENTAL_YOUTUBE_IMPORT=true
```

and restart (`docker compose up -d`). "Import from YouTube" then appears in the library. Paste a
link, choose whether to keep the video, and press **Import**. When it is done the song opens like
any upload, and its chords are found straight away.

Outside Docker, install the extra (`uv sync --extra youtube`) and have Node.js, Deno or Bun on the
`PATH`: yt-dlp needs a JavaScript runtime for YouTube. The Docker image includes Node.js for this.

## What it does, exactly

- Only links to a single YouTube video are accepted (`youtube.com/watch?v=…`, `youtu.be/…`,
  `/shorts/…`, `/live/…`, `/embed/…`). The link is reduced to the 11-character video id and
  rebuilt, so nothing else in the link (playlists, tracking parameters, other sites) reaches
  yt-dlp.
- yt-dlp runs as a separate process with `--ignore-config` (no config files are read),
  `--no-playlist`, and the same limits as uploads: `MAX_SONG_MINUTES` (live streams are refused)
  and `MAX_UPLOAD_MB`. A download that takes longer than 15 minutes is stopped.
- Without "keep the video", only the sound is downloaded (M4A if available). With it, video up to
  720p is downloaded.
- The downloaded file then goes through exactly the same checks and conversion as an upload, and
  is deleted afterwards. The song's title is the video's title; its page shows the source link.
- One import runs at a time. An import that was running when the server stopped is marked as
  failed on the next start.

## When it fails

The message says why when yt-dlp tells us: too long or live, too big, private, age-restricted or
needing a login (logins and cookies are not supported), or not available. Anything else is shown
as "The download from YouTube failed": usually YouTube changed something, and a newer yt-dlp is
needed.
