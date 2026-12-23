"""OpenAI Videos API adapter (Sora 2 / Sora 2 Pro).

Create ``POST /videos`` (multipart when an ``input_reference`` image is sent,
JSON otherwise) -> poll ``GET /videos/{id}`` -> download
``GET /videos/{id}/content``.

The OpenAI API reference checked in December 2026 marks the Sora 2 models and
the Videos API as shut down on 2026-09-24.  This adapter implements the
documented protocol unchanged and honours ``OPENAI_VIDEO_BASE_URL`` so a
compatible gateway can still be used; it will report the provider error when
the upstream service is unavailable.
"""

from __future__ import annotations

import base64
import mimetypes
import os
import time
from pathlib import Path
from typing import Any, Optional, Sequence, Type

import requests
from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool
from .output_dir_utils import default_video_output_dir, resolve_video_output_dir
from .transient_http import retry_transient


DEFAULT_BASE_URL = "https://api.openai.com/v1"
DEFAULT_MODEL = "sora-2"
ENGINE_KEY = "openai-video"
DEFAULT_OUTPUT_DIR = default_video_output_dir("openai_video")
GENERATION_TYPES = ("text_to_video", "image_to_video")
ALLOWED_SECONDS = {4, 8, 12, 16, 20}
SIZE_BY_RATIO = {
    "sora-2": {"16:9": "1280x720", "9:16": "720x1280"},
    "sora-2-pro": {"16:9": "1920x1080", "9:16": "1080x1920"},
}
_IMAGE_MIMES = {"image/jpeg", "image/png", "image/webp"}


class OpenAIVideoSchema(BaseModel):
    prompt: str = Field(..., description="Video prompt")
    generation_type: str = Field("text_to_video", description="text_to_video or image_to_video")
    output_dir: str = Field(DEFAULT_OUTPUT_DIR, description="Local output directory")
    output_path: Optional[str] = Field(None, description="Exact local output path")
    image_path: Optional[str] = Field(None, description="First-frame image for image_to_video")
    start_image_path: Optional[str] = Field(None, description="Compatibility alias for image_path")
    images: Optional[list[str]] = Field(None, description="[image] for image_to_video")
    image_paths: Optional[list[str]] = Field(None, description="Unsupported reference images")
    video_paths: Optional[list[str]] = Field(None, description="Unsupported video references")
    audio_paths: Optional[list[str]] = Field(None, description="Unsupported audio references")
    aspect_ratio: str = Field("9:16", description="16:9 or 9:16")
    reference_output: bool = Field(False, description="Unused compatibility flag")
    size: Optional[str] = Field(None, description="Explicit Sora size, e.g. 1280x720 or 1080x1920")
    duration: Optional[int | str] = Field(None, description="Clip length in seconds (4, 8, 12, 16, or 20)")
    seconds: Optional[int | str] = Field(None, description="Official alias for duration")
    model: Optional[str] = Field(None, description="sora-2 or sora-2-pro")
    poll_interval: int = Field(10, description="Status polling interval in seconds")
    max_wait: int = Field(1800, description="Maximum task wait in seconds")


def _unique(values: Optional[Sequence[str]]) -> list[str]:
    result: list[str] = []
    for value in values or []:
        if value and value not in result:
            result.append(value)
    return result


def _as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _response_error(response: requests.Response) -> str:
    try:
        payload = _as_dict(response.json())
    except ValueError:
        payload = {}
    error = payload.get("error")
    if isinstance(error, dict):
        message = error.get("message") or error.get("code")
    else:
        message = error if isinstance(error, str) else payload.get("message") or payload.get("detail")
    return str(message or "").strip()[:300]


def _seconds_value(duration: Optional[int | str], seconds: Optional[int | str]) -> Optional[str]:
    raw = seconds if seconds not in (None, "") else duration
    if raw in (None, ""):
        return None
    text = str(raw).strip().lower()
    if text == "auto":
        return None
    text = text.removesuffix("s").strip()
    try:
        value = int(float(text))
    except ValueError as exc:
        raise ValueError(f"OpenAI video duration must be a number of seconds, got {raw!r}") from exc
    if value not in ALLOWED_SECONDS:
        raise ValueError("OpenAI Sora duration must be 4, 8, 12, 16, or 20 seconds")
    return str(value)


def _size_value(aspect_ratio: str, model: str, override: Optional[str]) -> str:
    if override:
        return str(override).strip()
    ratio = str(aspect_ratio or "9:16").strip().replace("：", ":")
    table = SIZE_BY_RATIO.get(model, SIZE_BY_RATIO["sora-2"])
    if ratio in table:
        return table[ratio]
    if model not in SIZE_BY_RATIO:
        table = SIZE_BY_RATIO["sora-2"]
        if ratio in table:
            return table[ratio]
    supported = ", ".join(sorted(table))
    raise ValueError(f"OpenAI {model} does not support aspect_ratio {aspect_ratio!r}; use one of {supported} or pass size")


def _image_upload(value: str) -> tuple[str, bytes, str]:
    """Return (filename, bytes, mime) for the multipart input_reference field."""
    text = str(value or "").strip()
    if not text:
        raise ValueError("input image is empty")
    if text.startswith("data:"):
        header, _, encoded = text[5:].partition(";base64,")
        mime = header.split(";")[0] or "image/png"
        name = "input_reference" + (mimetypes.guess_extension(mime) or ".png")
    elif text.startswith(("http://", "https://")):
        response = requests.get(text, timeout=120)
        response.raise_for_status()
        mime = (response.headers.get("Content-Type") or "image/png").split(";")[0].strip() or "image/png"
        if mime not in _IMAGE_MIMES:
            raise ValueError(f"unsupported input image type: {mime}")
        return "input_reference" + (mimetypes.guess_extension(mime) or ".png"), response.content, mime
    else:
        source = Path(text).expanduser()
        if not source.is_file():
            raise FileNotFoundError(f"Input image does not exist: {source}")
        mime = mimetypes.guess_type(source.name)[0] or "application/octet-stream"
        name = source.name
    if mime not in _IMAGE_MIMES:
        raise ValueError(f"input_reference must be JPEG, PNG, or WebP (got {mime})")
    if text.startswith("data:"):
        try:
            data = base64.b64decode(encoded, validate=True)
        except Exception as exc:  # noqa: BLE001 - malformed data URL
            raise ValueError("input_reference data URL is not valid base64") from exc
    else:
        data = Path(text).expanduser().read_bytes()
    if not data:
        raise ValueError("input_reference image is empty")
    return name, data, mime


class OpenAIVideoGeneratorTool(BaseTool):
    """Generate a Sora video through the documented OpenAI Videos API."""

    name: str = "OpenAI Sora video generator"
    description: str = "Generate Sora videos via the OpenAI Videos API and download the result locally."
    args_schema: Type[BaseModel] = OpenAIVideoSchema
    engine_key: str = ENGINE_KEY

    def _fail(self, error: str, **fields: Any) -> dict[str, Any]:
        fields.setdefault("task_id", None)
        return {"success": False, "engine": self.engine_key, "provider": "openai", "error": error, **fields}

    def _run(
        self,
        prompt: str = "",
        output_dir: str = DEFAULT_OUTPUT_DIR,
        generation_type: str = "text_to_video",
        image_path: Optional[str] = None,
        start_image_path: Optional[str] = None,
        end_image_path: Optional[str] = None,
        images: Optional[list[str]] = None,
        image_paths: Optional[list[str]] = None,
        video_paths: Optional[list[str]] = None,
        audio_paths: Optional[list[str]] = None,
        aspect_ratio: str = "9:16",
        duration: Optional[int | str] = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        stage = "validate"
        task_id: Optional[str] = None
        try:
            api_key = os.getenv("OPENAI_VIDEO_API_KEY", "").strip()
            if not api_key:
                return self._fail("Missing required env var: OPENAI_VIDEO_API_KEY")
            model = str(kwargs.get("model") or os.getenv("OPENAI_VIDEO_MODEL") or DEFAULT_MODEL).strip()
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type not in GENERATION_TYPES:
                return self._fail(
                    f"OpenAI Videos API supports generation_type text_to_video and image_to_video, not {generation_type!r}"
                )
            if _unique(video_paths) or _unique(audio_paths):
                return self._fail("OpenAI Videos API does not accept reference videos or audios")
            references = _unique(image_paths)
            legacy_images = _unique(images)
            first = image_path or start_image_path or (legacy_images[0] if legacy_images else None)
            extra_images = legacy_images[1:]
            if generation_type == "text_to_video":
                if first or references or extra_images:
                    return self._fail(
                        "text_to_video does not accept media; use generation_type=image_to_video for a start frame"
                    )
                if not str(prompt or "").strip():
                    return self._fail("OpenAI text_to_video requires a prompt")
            else:
                if end_image_path:
                    return self._fail("OpenAI Videos API accepts one input_reference; use no end frame")
                if extra_images or references:
                    return self._fail("OpenAI Videos API accepts a single input_reference image")
                if not first:
                    return self._fail("image_to_video requires image_path / start_image_path / images[0]")
            seconds = _seconds_value(duration, kwargs.get("seconds"))
            size = _size_value(aspect_ratio, model, kwargs.get("size"))
            base_url = (os.getenv("OPENAI_VIDEO_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
            auth_headers = {"Authorization": f"Bearer {api_key}"}
            payload: dict[str, Any] = {"prompt": str(prompt or "").strip(), "model": model, "size": size}
            if seconds:
                payload["seconds"] = seconds

            stage = "create"
            if generation_type == "image_to_video":
                filename, content, mime = _image_upload(first)
                form = {key: value for key, value in payload.items() if value not in (None, "")}
                created = requests.post(
                    f"{base_url}/videos",
                    headers=auth_headers,
                    data=form,
                    files={"input_reference": (filename, content, mime)},
                    timeout=300,
                )
            else:
                created = requests.post(
                    f"{base_url}/videos",
                    headers={**auth_headers, "Content-Type": "application/json"},
                    json=payload,
                    timeout=300,
                )
            if created.status_code >= 400:
                detail = _response_error(created)
                suffix = f": {detail}" if detail else ""
                return self._fail(
                    f"OpenAI video request failed: HTTP {created.status_code}{suffix}", stage=stage, model=model
                )
            result = _as_dict(created.json())
            task_id = str(result.get("id") or "")
            if not task_id:
                return self._fail("OpenAI video response did not contain an id", stage=stage, model=model)

            stage = "poll"
            poll_interval = max(0.0, float(kwargs.get("poll_interval") if kwargs.get("poll_interval") is not None else 10))
            max_wait = max(1.0, float(kwargs.get("max_wait") if kwargs.get("max_wait") not in (None, "") else 1800))
            started = time.monotonic()
            status = str(result.get("status") or "").lower()
            error_detail = ""
            while True:
                if status in {"completed", "succeeded", "success"}:
                    break
                if status in {"failed", "expired", "cancelled", "canceled"}:
                    error_detail = str(
                        _as_dict(result.get("error")).get("message") or result.get("message") or ""
                    )
                    return self._fail(
                        f"OpenAI video task ended with status {status}" + (f": {error_detail[:300]}" if error_detail else ""),
                        task_id=task_id,
                        stage=stage,
                        model=model,
                    )
                elapsed = time.monotonic() - started
                if elapsed >= max_wait:
                    return self._fail(
                        f"OpenAI video task timed out after {int(max_wait)}s or returned no video",
                        task_id=task_id,
                        stage=stage,
                        model=model,
                        resumable=True,
                    )
                if poll_interval:
                    time.sleep(min(poll_interval, max(0.0, max_wait - elapsed)))
                queried = retry_transient(
                    lambda: requests.get(f"{base_url}/videos/{task_id}", headers=auth_headers, timeout=60)
                )
                if queried.status_code >= 400:
                    detail = _response_error(queried)
                    suffix = f": {detail}" if detail else ""
                    return self._fail(
                        f"OpenAI video query failed: HTTP {queried.status_code}{suffix}",
                        task_id=task_id,
                        stage="query",
                        model=model,
                    )
                result = _as_dict(queried.json())
                status = str(result.get("status") or "").lower()

            stage = "download"
            resolved_dir = resolve_video_output_dir(output_dir, kwargs.get("output_path"), DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(str(kwargs["output_path"])).expanduser()
                if kwargs.get("output_path")
                else Path(resolved_dir) / f"openai_{task_id}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            download = retry_transient(
                lambda: requests.get(
                    f"{base_url}/videos/{task_id}/content",
                    headers=auth_headers,
                    stream=True,
                    timeout=300,
                )
            )
            if download.status_code >= 400:
                detail = _response_error(download)
                suffix = f": {detail}" if detail else ""
                return self._fail(
                    f"OpenAI video download failed: HTTP {download.status_code}{suffix}",
                    task_id=task_id,
                    stage=stage,
                    model=model,
                )
            with destination.open("wb") as handle:
                for chunk in download.iter_content(chunk_size=1024 * 1024):
                    if chunk:
                        handle.write(chunk)
            return {
                "success": True,
                "provider": "openai",
                "engine": self.engine_key,
                "model": result.get("model") or model,
                "task_id": task_id,
                "output_path": str(destination),
                "generation_type": generation_type,
                "size": result.get("size") or size,
                "seconds": result.get("seconds") or seconds,
                "status": status,
            }
        except (ValueError, OSError, requests.RequestException) as exc:
            detail = str(exc) if isinstance(exc, ValueError) else exc.__class__.__name__
            return self._fail(
                f"OpenAI video error at {stage}: {detail}",
                stage=stage,
                task_id=task_id,
                resumable=bool(task_id),
            )


__all__ = ["OpenAIVideoGeneratorTool", "OpenAIVideoSchema"]
