"""Shared offline fakes for the video-protocol adapter tests."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from unittest.mock import patch

import requests

PNG_BYTES = b"\x89PNG\r\n\x1a\nfake-image-bytes"
VIDEO_BYTES = b"fake-mp4-video-bytes"


class FakeResponse:
    def __init__(self, status_code=200, payload=None, content=b"", headers=None, text=""):
        self.status_code = status_code
        self._payload = payload
        self.content = content
        self.headers = headers if headers is not None else {"Content-Type": "application/json"}
        self.text = text

    def json(self):
        if self._payload is None:
            raise ValueError("response has no JSON body")
        return self._payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"HTTP {self.status_code}")

    def iter_content(self, chunk_size=1, **kwargs):
        del chunk_size, kwargs
        if self.content:
            yield self.content


class Env:
    """Patch the process environment to an exact mapping for one test."""

    def __init__(self, **values):
        self._patch = patch.dict(os.environ, values, clear=True)

    def __enter__(self):
        self._patch.start()
        return self

    def __exit__(self, *exc):
        self._patch.stop()
        return False


def make_test_output(testcase):
    """Create an output directory below a temporary patched OUTPUT_ROOT."""
    tmp = tempfile.TemporaryDirectory()
    testcase.addCleanup(tmp.cleanup)
    root = Path(tmp.name)
    patcher = patch("src.utils.output_paths.OUTPUT_ROOT", root)
    patcher.start()
    testcase.addCleanup(patcher.stop)
    output = root / "out"
    output.mkdir()
    return output
