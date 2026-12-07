"""Release versions from git tags (scripts/release_version.sh, used by the release workflow)."""

import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).parent.parent / "scripts" / "release_version.sh"


def versions(tag: str, build: str = "42") -> dict[str, str]:
    r = subprocess.run(["sh", str(SCRIPT), tag, build], capture_output=True, text=True, check=True)
    return dict(line.split("=", 1) for line in r.stdout.splitlines())


def test_a_release():
    v = versions("v1.2.3")
    assert v["version"] == "1.2.3"
    assert v["full"] == "1.2.3+42"
    assert v["tag"] == "1.2.3_42"
    assert v["prerelease"] == "false"
    assert v["image_tags"].split() == ["1.2.3_42", "1.2.3", "1.2", "1", "latest"]


def test_the_patch_number_may_be_left_out():
    v = versions("v0.1")
    assert v["version"] == "0.1.0"
    assert v["full"] == "0.1.0+42"
    assert v["image_tags"].split() == ["0.1.0_42", "0.1.0", "0.1", "latest"]  # no "0" tag
    assert versions("v1.3-rc.1")["version"] == "1.3.0-rc.1"


def test_a_prerelease_does_not_move_the_moving_tags():
    v = versions("v1.3.0-rc.1", "7")
    assert v["full"] == "1.3.0-rc.1+7"
    assert v["prerelease"] == "true"
    assert v["image_tags"].split() == ["1.3.0-rc.1_7", "1.3.0-rc.1"]


def test_the_v_is_optional():
    assert versions("2.0.0")["version"] == "2.0.0"


@pytest.mark.parametrize("tag", ["v1", "v1.2.3.4", "v1.2.3+7", "v01.2.3", "vx", "release-1.2.3"])
def test_other_tags_are_refused(tag):
    r = subprocess.run(["sh", str(SCRIPT), tag, "42"], capture_output=True, text=True)
    assert r.returncode != 0
    assert r.stdout == ""
    assert "not a version" in r.stderr


@pytest.mark.parametrize("build", ["0", "x", "-1"])
def test_the_build_number_must_be_positive(build):
    r = subprocess.run(["sh", str(SCRIPT), "v1.2.3", build], capture_output=True, text=True)
    assert r.returncode != 0 and r.stdout == ""
