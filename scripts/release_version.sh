#!/bin/sh
# Release versions from a git tag and a build number, as KEY=value lines (for $GITHUB_OUTPUT).
# Usage: scripts/release_version.sh TAG BUILD   e.g.  scripts/release_version.sh v1.2.3 42
#
#   version     1.2.3          the tag without its "v" (v1.2 counts as 1.2.0)
#   build       42             the build number (the release workflow's run number)
#   full        1.2.3+42       SemVer with the build as build metadata: the chart's version and
#                              appVersion, and what `chordlark --version` prints in the image
#   tag         1.2.3_42       the same as a registry tag (tags can't hold "+"; Helm writes it
#                              as "_" when it pushes a chart, so the image and chart tags match)
#   prerelease  true | false   true for tags such as v1.3.0-rc.1
#   image_tags  1.2.3_42 1.2.3 1.2 1 latest
#                              image tags; 1.2, 1 and latest only for releases, 1 only from 1.0.0
set -eu
TAG="${1:?usage: release_version.sh TAG BUILD}"
BUILD="${2:?usage: release_version.sh TAG BUILD}"

version="${TAG#v}"
# SemVer 2.0 without build metadata (the build number is added here); the patch number may be left
# out (v1.2 is 1.2.0).
semver='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*))?(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$'
if ! printf '%s\n' "$version" | grep -Eq "$semver"; then
  echo "The tag '$TAG' is not a version: use vMAJOR.MINOR.PATCH or vMAJOR.MINOR, such as v1.2.3, v0.1 or v1.3.0-rc.1" >&2
  exit 1
fi
core="${version%%-*}"
case "$core" in
  *.*.*) ;;
  *) version="$core.0${version#"$core"}"; core="$core.0" ;;
esac
if ! printf '%s\n' "$BUILD" | grep -Eq '^[1-9][0-9]*$'; then
  echo "The build number '$BUILD' is not a positive whole number" >&2
  exit 1
fi

major="${core%%.*}"
minor="${core#*.}"
minor="${minor%%.*}"
if [ "$core" = "$version" ]; then prerelease=false; else prerelease=true; fi

tags="${version}_${BUILD} ${version}"
if [ "$prerelease" = false ]; then
  tags="$tags $major.$minor"
  if [ "$major" -ge 1 ]; then tags="$tags $major"; fi
  tags="$tags latest"
fi

echo "version=$version"
echo "build=$BUILD"
echo "full=$version+$BUILD"
echo "tag=${version}_$BUILD"
echo "prerelease=$prerelease"
echo "image_tags=$tags"
