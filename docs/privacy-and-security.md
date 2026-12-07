# Privacy and security

## What stays where

Everything Chordlark knows is in its data folder (`DATA_DIR`, the `chordlark-data` volume in
Docker):

- `chordlark.db` (SQLite): song titles, lengths, the original file name, analysis results and
  timings, your edited chords, login sessions, and the Argon2 hash of the password. With single
  sign-on, also each user's id at the provider, email address and name, as the provider sends
  them.
- `media/<song>/`: the sound of each song as AAC (`audio.m4a`), and for videos the video copied
  into an MP4 or WebM file. Metadata (artist, album, cover art, GPS tags, chapters) is removed when
  a song is added. The uploaded file itself is deleted once these copies are made.

Deleting a song deletes its files and every row about it. Your browser also remembers, per song,
the view settings (transpose, capo, simple chords, instrument, view) in its local storage.

## Network

- **No telemetry, no update checks, no analytics, no fonts or scripts from other sites.** The web
  app loads only from the Chordlark server, and its Content Security Policy forbids anything else.
- **Models are downloaded when the image is built**, each checked against a SHA-256 pinned in the
  source. The running app never downloads anything. CI checks this by running the image with
  `--network none`.
- **The exceptions are single sign-on and the experimental YouTube import**, both off by
  default. With single sign-on, the server connects to your provider while someone logs in (its
  discovery document, signing keys, token endpoint and user info). With YouTube import on and a
  video imported, the container connects to YouTube. See [youtube-import.md](youtube-import.md).

## Logging in

- With `APP_PASSWORD` set, every page and API call needs a login. The password is stored as an
  Argon2 hash; changing `APP_PASSWORD` logs out every session.
- Sessions are random 256-bit tokens in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` over HTTPS.
- Every change (upload, edit, delete) needs a CSRF token that only the app's own pages can read.
- Login attempts are rate-limited per address and in total.
- `AUTH=none` is only allowed on `127.0.0.1`, or behind a proxy that asks for a login
  (`I_HAVE_A_PROXY=true`).

With a password there are no user accounts: everyone who logs in sees the same library.

### Single sign-on

With `AUTH=oidc` (see [configuration.md](configuration.md#single-sign-on-authoidc)):

- Logging in uses the authorization code flow with PKCE. The `state`, `nonce` and PKCE verifier
  stay in a short-lived `HttpOnly` cookie in the browser that started; a code opened in any other
  browser signs nobody in, and a code works once.
- The ID token's signature is checked with the provider's published keys (asymmetric
  algorithms only: never `none`, never a shared secret), as are its issuer, audience, expiry and
  nonce.
- The allowlists (`OIDC_ALLOWED_EMAILS`, `OIDC_ALLOWED_GROUPS`) only count email addresses the
  provider says are verified, unless told otherwise.
- When logging in fails, the page says only whether it was refused, expired or failed; the
  details (which may quote the provider) go to the server log.
- **Each user only reaches their own songs**: every request for a song, its audio or video, its
  analyses, chords, edits, exports and imports checks the owner, and someone else's song reads
  as missing. A test walks every such route to keep it that way.
- What users share: the analysis queue (you see how many songs are ahead of yours, not whose),
  the time estimates, and the server's CPU. Whoever runs the server can read every user's songs
  in the data folder.

## Uploaded files are treated as untrusted

- Uploads are streamed to disk with a hard size limit (`MAX_UPLOAD_MB`).
- `ffprobe` checks the container and codecs against an allowlist of common audio and video
  formats before anything else reads the file.
- ffmpeg and ffprobe run as separate processes limited to 4 GB of memory and a CPU-time budget,
  with a timeout, at most `MAX_FFMPEG_JOBS` at once, and may only read local files (no network
  protocols, so a crafted playlist can't make the server fetch URLs).
- Analysis runs in a separate process that is restarted if it crashes, runs too long or has
  handled `SONGS_PER_WORKER` songs.
- Model weights are loaded with PyTorch's `weights_only` loader, which does not run code stored
  in a checkpoint.
- In Docker, the app runs as an unprivileged user; `compose.yaml` also drops all Linux
  capabilities and sets `no-new-privileges`.

## Using it from other devices

`compose.yaml` publishes the port on `127.0.0.1` only. To use Chordlark from a phone or another
computer, put a reverse proxy with HTTPS in front, so the password and session cookie never cross
the network in plain text. For example with [Caddy](https://caddyserver.com/), on the same Docker
network:

```
chords.example.com {
    reverse_proxy chordlark:8080
}
```

Then set `FORWARDED_ALLOW_IPS` to the proxy's address so Chordlark sees the real client address
(for the login rate limit) and knows the request came over HTTPS (for `Secure` cookies). Other
proxies work too: allow request bodies up to `MAX_UPLOAD_MB`, and don't buffer responses on
`/api/analyses/*/events` (progress is streamed as server-sent events).

On a home network without HTTPS, changing the port mapping to `"8080:8080"` works, but the password
then travels unencrypted.

On Kubernetes, the [Helm chart](../charts/chordlark/README.md) covers the same ground: an ingress
with HTTPS, trusted forwarded headers, and a network policy that keeps out everything but the
ingress controller and blocks all outbound connections.

## Reporting a problem

Please open an issue for security problems that are not sensitive; for anything that could put
users at risk, contact the maintainers privately first.
