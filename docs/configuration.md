# Configuration

Chordlark is configured with environment variables. In Docker Compose, put them in `.env` (next
to `compose.yaml`) and pass them through in `compose.yaml`'s `environment:` list, or set them there
directly. A bad value stops the server at start with a message that says what to fix.

## Access

| Variable | Default | What it does |
|---|---|---|
| `APP_PASSWORD` | (none) | The password for the web app, at least 8 characters. It is stored as an Argon2 hash in the database; the plain password is never stored. Changing it logs everyone out. Once set, the server keeps working if the variable is removed later. |
| `AUTH` | `password` | `password` (one password, one shared library), `oidc` (single sign-on: each person logs in with their own account and has their own songs; see below), or `none` for no login at all. `none` is refused on any address but `127.0.0.1`/`::1` unless `I_HAVE_A_PROXY=true`. |
| `I_HAVE_A_PROXY` | `false` | Set to `true` when a reverse proxy in front of Chordlark asks for a login itself, so `AUTH=none` can listen on other addresses. |
| `SECURE_COOKIES` | `auto` | `auto` marks the session cookie `Secure` when the request came over HTTPS (directly or through a trusted proxy). `true` always does; `false` never does. |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` | Proxies whose `X-Forwarded-*` headers are trusted (passed to uvicorn). Set it to your reverse proxy's address. |
| `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Address the server listens on. |
| `PORT` | `8080` | Port the server listens on. |

Logins are rate-limited: 5 attempts a minute and 30 an hour from one address, 300 an hour in all.

### Single sign-on (`AUTH=oidc`)

People log in at an OpenID Connect provider, such as Authentik, Keycloak, Authelia, Zitadel,
Google or Microsoft Entra ID, and each has their own songs: nobody sees, plays, edits or deletes
anyone else's.

| Variable | Default | What it does |
|---|---|---|
| `OIDC_ISSUER` | (required) | The provider's issuer URL, such as `https://auth.example.com/application/o/chordlark/` (Authentik) or `https://id.example.com/realms/home` (Keycloak). Its discovery document is `<issuer>/.well-known/openid-configuration`. |
| `OIDC_CLIENT_ID` | (required) | The client (application) id at the provider. |
| `OIDC_CLIENT_SECRET` | (none) | The client secret. Leave it out for a public client: PKCE is always used. |
| `PUBLIC_URL` | (required) | Where people open Chordlark, such as `https://chords.example.com`. The provider sends them back to `<PUBLIC_URL>/api/auth/callback`. |
| `OIDC_PROVIDER_NAME` | (none) | Shown on the button: "Log in with *name*". |
| `OIDC_SCOPES` | `openid email profile` | The scopes asked for. Add the one your provider needs for groups, if any. |
| `OIDC_ALLOWED_EMAILS` | (none) | Comma-separated email addresses, or `@example.com` for a whole domain, that may use Chordlark. Only addresses the provider marks as verified count. |
| `OIDC_ALLOWED_GROUPS` | (none) | Comma-separated groups that may use Chordlark. |
| `OIDC_GROUPS_CLAIM` | `groups` | The claim (in the ID token or the user info) that lists a person's groups. |
| `OIDC_TRUST_UNVERIFIED_EMAILS` | `false` | Let addresses without `email_verified: true` count for `OIDC_ALLOWED_EMAILS`. Some providers (Microsoft Entra ID) never send it; only turn this on if the provider doesn't let people choose their own address. |

Without `OIDC_ALLOWED_EMAILS` and `OIDC_ALLOWED_GROUPS`, **anyone the provider lets log in to this
client can use Chordlark**, and the server says so in its log at start. That is fine when the
provider decides (an Authentik or Keycloak application only some people can open); with Google,
it means anyone with a Google account.

At the provider, create a confidential client (or a public one, without a secret) with the
authorization code flow, the redirect URI `<PUBLIC_URL>/api/auth/callback`, and the `openid`,
`email` and `profile` scopes. Chordlark connects to the provider (its discovery document, keys,
token endpoint and user info) only while someone logs in, and needs HTTPS for both itself and the
provider (plain `http://` only for `localhost`).

**Songs from before.** Songs added while Chordlark used a password (or no login) go to the
**first person who logs in** with single sign-on. Switching back to a password later shows every
song again, whoever added it. To see who has which songs, or to give one person's songs to
another:

```bash
chordlark users
```

```bash
chordlark move-songs alice@example.com --to bob@example.com
```

(`local` stands for the songs nobody has taken over yet.) In Docker or Kubernetes, run these with
`docker compose exec chordlark …` or `kubectl exec deploy/chordlark -- …`.

Logging out ends the Chordlark session, not the one at the provider: logging in again may not ask
for a password. A session lasts 30 days; removing someone at the provider stops new logins but
not a session they already have. To end every session at once, stop Chordlark and delete the
rows of the `sessions` table in `chordlark.db`.

To try it without a provider, `scripts/fake_idp.py` is a stand-in that lets anyone log in as
anyone (for testing only); its docstring says how to run the two together.

## Songs

| Variable | Default | What it does |
|---|---|---|
| `DATA_DIR` | `/data` | Where the database (`chordlark.db`) and the song files (`media/`) are kept. |
| `MAX_UPLOAD_MB` | `200` | Largest file that can be uploaded (or imported). |
| `MAX_SONG_MINUTES` | `10` | Longest song that is accepted. |
| `KEEP_VIDEO` | `true` | Keep the video of video files. It is copied into a file browsers can play, never re-encoded; a video format browsers can't play is dropped (the song page says so). With `false`, only the sound is kept. |

## Analysis

| Variable | Default | What it does |
|---|---|---|
| `MAX_CONCURRENT_ANALYSES` | `1` | Songs analysed at the same time. Each takes about 0.6 GB of memory and all the threads below. Others wait in a queue. |
| `ANALYSIS_THREADS` | number of CPUs | Threads per analysis. |
| `ANALYSIS_TIMEOUT_S` | `1800` | An analysis that takes longer is stopped and marked as failed. |
| `SONGS_PER_WORKER` | `50` | The analysis process is restarted after this many songs, to keep memory in check. |
| `FFMPEG_TIMEOUT_S` | `300` | Longest time ffmpeg may take to read or convert one file. |
| `MAX_FFMPEG_JOBS` | `2` | ffmpeg runs at the same time. Each is limited to 4 GB of address space and the timeout above. |
| `MODELS_DIR` | `/opt/chordlark/models` in the image, `./models` in a checkout | Where the model weights are. The server refuses to start if one is missing. Fill it with `chordlark fetch-models --dir DIR` (downloads and checks each file's SHA-256); `chordlark verify-models --dir DIR` checks them again. |
| `ANALYZER` | `real` | `mock` returns a fixed C–G–Am–F song without loading any model. For UI work and tests only. |

## Experimental

| Variable | Default | What it does |
|---|---|---|
| `EXPERIMENTAL_YOUTUBE_IMPORT` | `false` | Shows "Import from YouTube" in the library. The container then connects to YouTube when you import. See [youtube-import.md](youtube-import.md). |

`LLM_BASE_URL`, `LLM_MODEL` and `LLM_API_KEY` are reserved for an optional helper that is not
built yet. Setting them has no effect.

## Static files

| Variable | Default | What it does |
|---|---|---|
| `STATIC_DIR` | `/opt/chordlark/static` in the image | The built web app. In a checkout the server uses `web/dist` after `npm run build`. |
