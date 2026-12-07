"""Model weights: where they come from, their pinned sha256, and fetching them at build time.

Nothing is downloaded at runtime: ``chordlark fetch-models`` runs while the image is built.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import tempfile
import urllib.request
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Weights:
    name: str
    filename: str
    url: str
    sha256: str
    license: str
    size: int


_BTC_COMMIT = "2682317be668032e6e4b269ded36adaa2ad57df0"
_CHORDMINI_COMMIT = "aa6e3a8d7b017f082fd2aaff9329d5c26af49c03"
_BEAT_THIS = "https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp"

WEIGHTS: dict[str, Weights] = {
    w.name: w
    for w in [
        Weights(
            "btc",
            "btc_model_large_voca.pt",
            f"https://raw.githubusercontent.com/jayg996/BTC-ISMIR19/{_BTC_COMMIT}/test/btc_model_large_voca.pt",
            "1673d23f8f9a55ae7f9e8b80a51da616debb22675b8d8b67ea6ce0ef37b0ab51",
            "MIT",
            12229576,
        ),
        Weights(
            "btc-cl",
            "btc_cl_model_best.pth",
            f"https://raw.githubusercontent.com/ptnghia-j/ChordMini/{_CHORDMINI_COMMIT}/checkpoints/btc_model_best.pth",
            "e0a12ca6d881f81e01dfb459b4836ec7dac8d8f87b0170a412b5807256b3a1fc",
            "MIT",
            35942692,
        ),
        Weights(
            "beat_this-final0",
            "beat_this-final0.ckpt",
            f"{_BEAT_THIS}/final0.ckpt",
            "8c328b45f59d8dd3dff219253ff6a8d6482be57d0133a29140e2febbf8eb8331",
            "MIT",
            81058141,
        ),
        Weights(
            "beat_this-small0",
            "beat_this-small0.ckpt",
            f"{_BEAT_THIS}/small0.ckpt",
            "6074be2c4d490c5f6101fcc374a1ec72ae93456e23bb6019783b849f5dc7d47b",
            "MIT",
            8451101,
        ),
    ]
}


class MissingWeights(RuntimeError):
    pass


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def weights_path(models_dir: Path, name: str) -> Path:
    w = WEIGHTS[name]
    p = models_dir / w.filename
    if not p.is_file():
        raise MissingWeights(
            f"Model file {w.filename} is missing from {models_dir}. "
            "Run `chordlark fetch-models` (the Docker image does this when it is built)."
        )
    return p


def fetch(models_dir: Path, names: list[str] | None = None, log=print) -> None:
    """Download weights into ``models_dir`` and check each against its pinned sha256."""
    models_dir.mkdir(parents=True, exist_ok=True)
    for name in names or list(WEIGHTS):
        w = WEIGHTS[name]
        dest = models_dir / w.filename
        if dest.is_file() and sha256_file(dest) == w.sha256:
            log(f"{w.filename}: present, checksum OK")
            continue
        log(f"{w.filename}: downloading")
        fd, tmp = tempfile.mkstemp(dir=models_dir, prefix=".download-")
        os.close(fd)
        try:
            req = urllib.request.Request(w.url, headers={"User-Agent": "chordlark-model-fetch"})
            with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
                shutil.copyfileobj(r, f)
            got = sha256_file(Path(tmp))
            if got != w.sha256:
                raise RuntimeError(f"{w.filename}: checksum mismatch (got {got}, want {w.sha256})")
            # mkstemp files are owner-only; weights are public and read by other users (Docker).
            os.chmod(tmp, 0o644)
            os.replace(tmp, dest)
            log(f"{w.filename}: OK")
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)


def verify(models_dir: Path, names: list[str] | None = None) -> list[str]:
    """Names of weights that are missing or fail their checksum."""
    bad = []
    for name in names or list(WEIGHTS):
        p = models_dir / WEIGHTS[name].filename
        if not p.is_file() or sha256_file(p) != WEIGHTS[name].sha256:
            bad.append(name)
    return bad
