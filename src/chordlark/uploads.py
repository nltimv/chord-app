"""Stream a multipart upload to a temp file with a hard size cap (plan §7.6)."""

from __future__ import annotations

import os
import tempfile
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path

from python_multipart.multipart import MultipartParser, parse_options_header


class UploadError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


@dataclass
class Upload:
    path: Path
    filename: str | None
    size: int


async def receive_file(
    content_type: str | None,
    stream: AsyncIterator[bytes],
    tmp_dir: Path,
    max_bytes: int,
    field: str = "file",
) -> Upload:
    """Write the first part named ``field`` to a temp file. Other parts are ignored."""
    if not content_type:
        raise UploadError("Send the song as a multipart form upload.")
    ctype, params = parse_options_header(content_type)
    boundary = params.get(b"boundary")
    if ctype != b"multipart/form-data" or not boundary:
        raise UploadError("Send the song as a multipart form upload.")

    tmp_dir.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=tmp_dir, prefix="upload-")
    out = os.fdopen(fd, "wb")
    state = {"name": b"", "value": b"", "headers": {}, "in_file": False, "done": False,
             "filename": None, "size": 0, "too_big": False}  # fmt: skip

    def on_part_begin() -> None:
        state["headers"] = {}

    def on_header_field(data: bytes, start: int, end: int) -> None:
        state["name"] += data[start:end]

    def on_header_value(data: bytes, start: int, end: int) -> None:
        state["value"] += data[start:end]

    def on_header_end() -> None:
        state["headers"][state["name"].lower()] = state["value"]
        state["name"] = b""
        state["value"] = b""

    def on_headers_finished() -> None:
        disp, opts = parse_options_header(state["headers"].get(b"content-disposition", b""))
        is_target = (
            disp == b"form-data"
            and opts.get(b"name") == field.encode()
            and b"filename" in opts
            and not state["done"]
        )
        state["in_file"] = is_target
        if is_target:
            raw = opts.get(b"filename", b"")
            state["filename"] = raw.decode("utf-8", "replace")[:255] or None

    def on_part_data(data: bytes, start: int, end: int) -> None:
        if not state["in_file"] or state["too_big"]:
            return
        n = end - start
        state["size"] += n
        if state["size"] > max_bytes:
            state["too_big"] = True
            return
        out.write(data[start:end])

    def on_part_end() -> None:
        if state["in_file"]:
            state["done"] = True
            state["in_file"] = False

    parser = MultipartParser(
        boundary,
        {
            "on_part_begin": on_part_begin,
            "on_header_field": on_header_field,
            "on_header_value": on_header_value,
            "on_header_end": on_header_end,
            "on_headers_finished": on_headers_finished,
            "on_part_data": on_part_data,
            "on_part_end": on_part_end,
        },
        max_header_count=16,
    )
    try:
        async for chunk in stream:
            parser.write(chunk)
            if state["too_big"]:
                mb = max_bytes // (1024 * 1024)
                raise UploadError(f"This file is too big. The limit is {mb} MB.", 413)
        parser.finalize()
    except UploadError:
        out.close()
        os.unlink(tmp)
        raise
    except Exception as e:
        out.close()
        os.unlink(tmp)
        raise UploadError("The upload was interrupted or malformed. Try again.") from e
    out.close()
    if not state["done"] or state["size"] == 0:
        os.unlink(tmp)
        raise UploadError("No file was uploaded.")
    return Upload(Path(tmp), state["filename"], state["size"])
