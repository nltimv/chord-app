#!/bin/sh
# Check a built image works with no network at all: analyse a generated song with the real
# models, and start the server and ask it for its health.
# Usage: scripts/smoke_image.sh IMAGE
set -eu
IMAGE="${1:?usage: smoke_image.sh IMAGE}"

echo "== analyse a generated song (no network)"
docker run --rm --network none "$IMAGE" sh -c '
  python -c "
from pathlib import Path
from chordlark.synth import synth_song, write_wav
s = synth_song((\"D:maj\", \"B:min\", \"G:maj\", \"A:7\"), bpm=100, bars=8)
write_wav(Path(\"/tmp/song.wav\"), s.audio, s.sr)
" && chordlark analyze /tmp/song.wav --quality standard --format txt -q
' | tee /tmp/chordlark-smoke.txt
grep -q "Key: D" /tmp/chordlark-smoke.txt
grep -q "Bm" /tmp/chordlark-smoke.txt

echo "== start the server (no network)"
cid=$(docker run -d --network none -e APP_PASSWORD=smoke-test-password "$IMAGE")
trap 'docker rm -f "$cid" >/dev/null' EXIT
for _ in $(seq 1 60); do
  if docker exec "$cid" python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=2)" 2>/dev/null; then
    echo "server is up"
    exit 0
  fi
  sleep 1
done
docker logs "$cid"
echo "server did not start" >&2
exit 1
