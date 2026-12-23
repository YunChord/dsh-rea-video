"""Turn local reference media into URLs a provider accepts, and pre-check them.

Volcengine Ark (Seedance) accepts:

* ``image_url``: public URL, base64 data URL, or ``asset://<id>``;
* ``audio_url``: public URL, base64 data URL, or ``asset://<id>``;
* ``video_url``: public URL or ``asset://<id>`` only — **no base64**.

The whole request body is capped at 64 MB. So local images and audio are inlined,
while local videos are uploaded through a configurable :class:`MediaUploader`
(Volcengine TOS by default) and passed as a presigned URL.

Uploader selection (``CAPSULE_MEDIA_UPLOADER``):

* ``tos`` — Volcengine TOS; needs ``TOS_ACCESS_KEY``, ``TOS_SECRET_KEY``,
  ``TOS_BUCKET``, and optional ``TOS_ENDPOINT`` / ``TOS_REGION`` /
  ``TOS_KEY_PREFIX`` / ``TOS_URL_EXPIRES``. Selected automatically when
  ``TOS_BUCKET`` is set. Requires ``pip install tos``.
* ``s3`` — AWS S3 or an S3-compatible store; needs ``S3_ACCESS_KEY_ID``,
  ``S3_SECRET_ACCESS_KEY``, ``S3_BUCKET``, and optional ``S3_REGION`` /
  ``S3_ENDPOINT`` / ``S3_KEY_PREFIX`` / ``S3_URL_EXPIRES``. Requires
  ``pip install boto3``.
* ``oss`` — Alibaba Cloud OSS; needs ``OSS_ACCESS_KEY_ID``,
  ``OSS_ACCESS_KEY_SECRET``, ``OSS_BUCKET``, ``OSS_ENDPOINT``, and optional
  ``OSS_KEY_PREFIX`` / ``OSS_URL_EXPIRES``. Requires ``pip install oss2``.
* ``gcs`` — Google Cloud Storage; needs ``GCS_BUCKET`` and either
  ``GCS_CREDENTIALS_PATH`` (service-account JSON, required for signed URLs) or
  Application Default Credentials; optional ``GCS_PROJECT_ID`` /
  ``GCS_KEY_PREFIX`` / ``GCS_URL_EXPIRES``. Requires
  ``pip install google-cloud-storage``.
* unset — local videos are rejected before any paid request is made.
"""

from __future__ import annotations

import base64
import hashlib
import json
import mimetypes
import os
import shutil
import subprocess
from datetime import timedelta
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional, Protocol, Sequence


REMOTE_PREFIXES = ("https://", "http://", "asset://")
INLINE_PREFIX = "data:"
# Ark rejects request bodies over 64 MB; keep headroom for JSON and the prompt.
MAX_INLINE_BODY_BYTES = 48 * 1024 * 1024


class MediaUploadError(RuntimeError):
    """Raised when local media cannot be turned into a provider-reachable URL."""


class MediaUploader(Protocol):
    def upload(self, path: Path) -> str:  # pragma: no cover - protocol
        ...


def is_remote(value: str) -> bool:
    return value.startswith(REMOTE_PREFIXES)


def is_inline(value: str) -> bool:
    return value.startswith(INLINE_PREFIX)


def local_path(value: str) -> Path:
    source = Path(value).expanduser()
    if not source.is_file():
        raise FileNotFoundError(f"Reference media does not exist: {source}")
    return source


def data_url(path: Path) -> str:
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{encoded}"


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _object_key(prefix: str, path: Path) -> str:
    # Content-addressed key: re-running the same job reuses the same object.
    return f"{prefix}{_sha256(path)[:24]}{path.suffix.lower()}"


def _env_int(name: str, default: int) -> int:
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError as exc:
        raise MediaUploadError(f"{name} must be an integer number of seconds, got {raw!r}") from exc


def _required_env(provider: str, *names: str) -> None:
    missing = [name for name in names if not os.getenv(name)]
    if missing:
        raise MediaUploadError(f"{provider} uploader needs env vars: " + ", ".join(missing))


class TosUploader:
    """Upload to Volcengine TOS and return a presigned GET URL."""

    def __init__(self) -> None:
        missing = [name for name in ("TOS_ACCESS_KEY", "TOS_SECRET_KEY", "TOS_BUCKET") if not os.getenv(name)]
        if missing:
            raise MediaUploadError("TOS uploader needs env vars: " + ", ".join(missing))
        try:
            import tos  # type: ignore[import-not-found]
        except ImportError as exc:
            raise MediaUploadError("TOS uploader needs the Volcengine TOS SDK: pip install tos") from exc
        self._tos = tos
        region = os.getenv("TOS_REGION", "cn-beijing")
        endpoint = os.getenv("TOS_ENDPOINT") or f"tos-{region}.volces.com"
        self._client = tos.TosClientV2(os.environ["TOS_ACCESS_KEY"], os.environ["TOS_SECRET_KEY"], endpoint, region)
        self._bucket = os.environ["TOS_BUCKET"]
        self._prefix = os.getenv("TOS_KEY_PREFIX", "capsule-cinema/refs/").lstrip("/")
        self._expires = int(os.getenv("TOS_URL_EXPIRES", "86400"))

    def upload(self, path: Path) -> str:
        # Content-addressed key: re-running the same job reuses the same object.
        key = f"{self._prefix}{_sha256(path)[:24]}{path.suffix.lower()}"
        self._client.put_object_from_file(self._bucket, key, str(path))
        signed = self._client.pre_signed_url(
            self._tos.HttpMethodType.Http_Method_Get, self._bucket, key, expires=self._expires
        )
        return signed.signed_url


class S3Uploader:
    """Upload to AWS S3 (or S3-compatible storage) and return a presigned GET URL."""

    def __init__(self) -> None:
        _required_env("S3", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_BUCKET")
        try:
            import boto3  # type: ignore[import-not-found]
            from botocore.config import Config  # type: ignore[import-not-found]
        except ImportError as exc:
            raise MediaUploadError("S3 uploader needs the AWS SDK: pip install boto3") from exc

        endpoint = (os.getenv("S3_ENDPOINT") or "").strip() or None
        region = (os.getenv("S3_REGION") or "").strip() or None
        client_kwargs: dict = {
            "aws_access_key_id": os.environ["S3_ACCESS_KEY_ID"],
            "aws_secret_access_key": os.environ["S3_SECRET_ACCESS_KEY"],
        }
        if region:
            client_kwargs["region_name"] = region
        if endpoint:
            client_kwargs["endpoint_url"] = endpoint
            # Custom endpoints (MinIO, R2, …) normally need path-style access.
            client_kwargs["config"] = Config(
                signature_version="s3v4",
                s3={"addressing_style": "path"},
            )
        self._client = boto3.client("s3", **client_kwargs)
        self._bucket = os.environ["S3_BUCKET"]
        self._prefix = os.getenv("S3_KEY_PREFIX", "capsule-cinema/refs/").lstrip("/")
        self._expires = _env_int("S3_URL_EXPIRES", 86400)

    def upload(self, path: Path) -> str:
        key = _object_key(self._prefix, path)
        content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        self._client.upload_file(
            str(path), self._bucket, key, ExtraArgs={"ContentType": content_type}
        )
        url = self._client.generate_presigned_url(
            "get_object",
            Params={"Bucket": self._bucket, "Key": key},
            ExpiresIn=self._expires,
        )
        if not url:
            raise MediaUploadError("S3 upload succeeded but no presigned URL was returned")
        return url


class OssUploader:
    """Upload to Alibaba Cloud OSS and return a signed GET URL."""

    def __init__(self) -> None:
        _required_env(
            "OSS", "OSS_ACCESS_KEY_ID", "OSS_ACCESS_KEY_SECRET", "OSS_BUCKET", "OSS_ENDPOINT"
        )
        try:
            import oss2  # type: ignore[import-not-found]
        except ImportError as exc:
            raise MediaUploadError("OSS uploader needs the Alibaba Cloud OSS SDK: pip install oss2") from exc
        auth = oss2.Auth(os.environ["OSS_ACCESS_KEY_ID"], os.environ["OSS_ACCESS_KEY_SECRET"])
        self._oss2 = oss2
        self._bucket = oss2.Bucket(auth, os.environ["OSS_ENDPOINT"], os.environ["OSS_BUCKET"])
        self._prefix = os.getenv("OSS_KEY_PREFIX", "capsule-cinema/refs/").lstrip("/")
        self._expires = _env_int("OSS_URL_EXPIRES", 86400)

    def upload(self, path: Path) -> str:
        key = _object_key(self._prefix, path)
        self._bucket.put_object_from_file(key, str(path))
        url = self._bucket.sign_url("GET", key, self._expires)
        if not url:
            raise MediaUploadError("OSS upload succeeded but no signed URL was returned")
        return url


class GcsUploader:
    """Upload to Google Cloud Storage and return a V4 signed GET URL."""

    def __init__(self) -> None:
        _required_env("GCS", "GCS_BUCKET")
        try:
            from google.cloud import storage  # type: ignore[import-not-found]
        except ImportError as exc:
            raise MediaUploadError(
                "GCS uploader needs the Google Cloud Storage SDK: pip install google-cloud-storage"
            ) from exc

        project = (os.getenv("GCS_PROJECT_ID") or "").strip() or None
        credentials_path = (os.getenv("GCS_CREDENTIALS_PATH") or "").strip()
        try:
            if credentials_path:
                expanded = Path(credentials_path).expanduser()
                if not expanded.is_file():
                    raise MediaUploadError(f"GCS_CREDENTIALS_PATH is not a file: {expanded}")
                if project:
                    self._client = storage.Client.from_service_account_json(str(expanded), project=project)
                else:
                    self._client = storage.Client.from_service_account_json(str(expanded))
            else:
                # Application Default Credentials. Signed URLs still need a
                # service-account private key; that is reported on upload.
                self._client = storage.Client(project=project)
        except MediaUploadError:
            raise
        except Exception as exc:  # SDK auth/config errors vary by version
            raise MediaUploadError(f"GCS uploader could not create a client: {exc}") from exc
        self._bucket_name = os.environ["GCS_BUCKET"]
        self._prefix = os.getenv("GCS_KEY_PREFIX", "capsule-cinema/refs/").lstrip("/")
        self._expires = _env_int("GCS_URL_EXPIRES", 86400)

    def upload(self, path: Path) -> str:
        key = _object_key(self._prefix, path)
        content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        bucket = self._client.bucket(self._bucket_name)
        blob = bucket.blob(key)
        try:
            blob.upload_from_filename(str(path), content_type=content_type)
        except Exception as exc:
            raise MediaUploadError(f"GCS upload failed for {path.name}: {exc}") from exc
        try:
            url = blob.generate_signed_url(
                version="v4",
                expiration=timedelta(seconds=self._expires),
                method="GET",
            )
        except Exception as exc:
            raise MediaUploadError(
                "GCS signed URL generation needs service-account signing credentials "
                "(a private key). Set GCS_CREDENTIALS_PATH to a service-account JSON key "
                f"file. Underlying error: {exc.__class__.__name__}: {exc}"
            ) from exc
        if not url:
            raise MediaUploadError("GCS upload succeeded but no signed URL was returned")
        return url


_UPLOADER_FACTORIES: dict[str, Callable[[], MediaUploader]] = {
    "tos": TosUploader,
    "s3": S3Uploader,
    "oss": OssUploader,
    "gcs": GcsUploader,
}


def register_uploader(name: str, factory: Callable[[], MediaUploader]) -> None:
    """Let a local overlay plug in another object store (S3, OSS…)."""
    _UPLOADER_FACTORIES[name.strip().lower()] = factory


def configured_uploader_name() -> str:
    name = os.getenv("CAPSULE_MEDIA_UPLOADER", "").strip().lower()
    if name:
        return name
    return "tos" if os.getenv("TOS_BUCKET") else ""


def get_uploader() -> MediaUploader:
    name = configured_uploader_name()
    if not name:
        raise MediaUploadError(
            "Local reference videos must be uploaded first: Ark video_url accepts only http(s) "
            "or asset:// URLs, not base64. Set CAPSULE_MEDIA_UPLOADER to tos, s3, oss, or gcs "
            "and configure that provider's env vars (TOS_* / S3_* / OSS_* / GCS_*), or pass "
            "public URLs in video_paths."
        )
    factory = _UPLOADER_FACTORIES.get(name)
    if factory is None:
        raise MediaUploadError(f"Unknown CAPSULE_MEDIA_UPLOADER {name!r}; known: {', '.join(sorted(_UPLOADER_FACTORIES))}")
    return factory()


@dataclass
class MediaResolver:
    """Resolve a request's media in one pass so the inline budget is shared.

    ``inline_kinds`` lists the media kinds the provider accepts as base64.
    """

    inline_kinds: frozenset[str] = frozenset({"image", "audio"})
    max_inline_bytes: int = MAX_INLINE_BODY_BYTES
    uploader_factory: Callable[[], MediaUploader] = get_uploader
    _inline_bytes: int = 0
    _uploader: Optional[MediaUploader] = None

    def resolve(self, value: str, kind: str) -> str:
        if is_remote(value):
            return value
        if is_inline(value):
            if kind not in self.inline_kinds:
                raise ValueError(f"{kind} references cannot be base64 data URLs for this provider; pass a URL")
            self._inline_bytes += len(value)
            self._check_budget()
            return value
        source = local_path(value)
        if kind in self.inline_kinds:
            # base64 grows the payload by 4/3.
            projected = self._inline_bytes + (source.stat().st_size * 4 + 2) // 3
            if projected <= self.max_inline_bytes:
                self._inline_bytes = projected
                return data_url(source)
        return self._upload(source)

    def _upload(self, source: Path) -> str:
        if self._uploader is None:
            self._uploader = self.uploader_factory()
        try:
            return self._uploader.upload(source)
        except MediaUploadError:
            raise
        except Exception as exc:  # SDK errors vary by backend
            raise MediaUploadError(f"Uploading {source.name} failed: {exc.__class__.__name__}") from exc

    def _check_budget(self) -> None:
        if self._inline_bytes > self.max_inline_bytes:
            raise ValueError(
                f"Inline media exceeds {self.max_inline_bytes // (1024 * 1024)} MB; pass URLs or configure an uploader"
            )


def probe_seconds(value: str) -> Optional[float]:
    """Return a local media file's duration via ffprobe, or None if unknown."""
    if is_remote(value) or is_inline(value) or not shutil.which("ffprobe"):
        return None
    try:
        completed = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(local_path(value))],
            check=True,
            capture_output=True,
            text=True,
            timeout=30,
        )
        return float(json.loads(completed.stdout)["format"]["duration"])
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError):
        return None


def check_durations(
    values: Sequence[str],
    *,
    kind: str,
    per_item_range: Optional[Sequence[float]],
    max_total: Optional[float],
    probe: Optional[Callable[[str], Optional[float]]] = None,
) -> None:
    """Reject local references whose length breaks provider limits (before paying)."""
    if not values or (per_item_range is None and max_total is None):
        return
    probe = probe or probe_seconds
    total = 0.0
    for index, value in enumerate(values, start=1):
        seconds = probe(value)
        if seconds is None:
            continue
        if per_item_range is not None:
            low, high = per_item_range
            # 0.05 s tolerance: container durations are rarely exact.
            if seconds < float(low) - 0.05 or seconds > float(high) + 0.05:
                raise ValueError(f"Reference {kind} {index} is {seconds:.2f}s; allowed {low}-{high}s")
        total += seconds
    if max_total is not None and total > float(max_total) + 0.05:
        raise ValueError(f"Reference {kind}s total {total:.2f}s; allowed at most {max_total}s")
