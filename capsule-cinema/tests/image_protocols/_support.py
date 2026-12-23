"""Shared fakes for offline image-protocol adapter tests."""

from __future__ import annotations

import os
from unittest.mock import patch

import requests

PNG_BYTES = b"\x89PNG\r\n\x1a\nfake-image-bytes"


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
