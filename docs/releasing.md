# Releasing

Push a version tag and the [release workflow](../.github/workflows/release.yml) publishes the image
and the Helm chart to the GitHub Container Registry:

```bash
git tag v1.2.3
```

```bash
git push origin v1.2.3
```

Tag a commit on `main` that passed CI: the release workflow builds and smoke-tests the image (it
analyses a song with the real models, offline, on both platforms), but does not run the other
tests again.

## Versions

The version comes from the tag (`v1.2.3` → `1.2.3`, and `v0.1` → `0.1.0`); the build number is
the release workflow's run number, so it goes up with every release and differs if the same
version is ever tagged again. With build 42:

| What | Version or tags |
|---|---|
| Image `ghcr.io/nltimv/chordlark` (amd64 and arm64) | `1.2.3_42`, `1.2.3`, `1.2`, `1`, `latest` |
| Chart `oci://ghcr.io/nltimv/charts/chordlark` | version and appVersion `1.2.3+42` (registry tag `1.2.3_42`) |
| `chordlark --version` in the image | `chordlark 1.2.3+42` |
| At the bottom of the app (signed in) | `Chordlark 1.2.3 · build 42` |

- The image gets the version as `CHORDLARK_VERSION` when it is built. Images built any other way
  (`docker build` by hand, or running from a checkout) say `dev`: "development version" in the
  app.
- `1.2.3+42` is SemVer with the build number as build metadata. Registry tags can't hold a `+`, so
  tags use `_` instead (Helm does the same when it pushes a chart). The chart deploys the image of
  its own build: chart `1.2.3+42` uses image `1.2.3_42`.
- `1.2.3`, `1.2`, `1` and `latest` move to the newest build. `1` is only set from version 1.0.0
  on.
- Pre-releases (`v1.3.0-rc.1`) get only `1.3.0-rc.1_42` and `1.3.0-rc.1`, and never move `latest`.
  Helm skips pre-release charts unless asked for them (`--devel` or an exact `--version`).
- A tag that is not `vMAJOR.MINOR.PATCH` or `vMAJOR.MINOR` (with an optional `-pre.release`)
  fails the workflow before anything is built.
- The workflow runs as it is in the tagged commit. To release again after fixing it, tag a newer
  commit (or move the tag: `git tag -f v1.2.3 && git push -f origin v1.2.3`).

## Installing a release

```bash
helm install chordlark oci://ghcr.io/nltimv/charts/chordlark --namespace chordlark --create-namespace
```

installs the newest chart; add `--version 1.2.3+42` for a particular one. See the
[chart's README](../charts/chordlark/README.md) for the settings.

## First release: package visibility

GitHub may create new packages as private, even for a public repository. After the first release,
open the `chordlark` and `charts/chordlark` packages (your profile → Packages → Package settings)
and set them to public, or give the cluster a pull secret for `ghcr.io` (`imagePullSecrets`) and
log in with `helm registry login ghcr.io` before installing.

## Trying the workflow without releasing

Pull requests that change the release workflow or `scripts/release_version.sh` run it without
logging in or pushing: it builds and smoke-tests both images and packages and checks the chart
under a made-up version (`0.0.0-pr.N`).
