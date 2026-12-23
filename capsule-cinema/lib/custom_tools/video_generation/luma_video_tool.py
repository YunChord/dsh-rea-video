"""Luma Dream Machine API adapter.

Create ``POST /dream-machine/v1/generations`` with a text prompt and optional
``keyframes`` (frame0 / frame1 image URLs), poll
``GET /dream-machine/v1/generations/{id}`` and download ``assets.video``.

Luma currently requires images to be public URLs, so local frame files are
resolved through :class:`reference_media.MediaResolver` with no inline kinds
(which uses the configured uploader).
"""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any, Optional, Sequence, Type

import requests
from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool
from .output_dir_utils import default_video_output_dir, resolve_video_output_dir
from .reference_media import MediaResolver, MediaUploadError
from .transient_http import retry_transient


DEFAULT_BASE_URL = "https://api.lumalabs.ai"
DEFAULT_MODEL = "ray-2"
ENGINE_KEY = "luma"
DEFAULT_OUTPUT_DIR = default_video_output_dir("luma")
GENERATION_TYPES = ("text_to_video", "image_to_video", "first_last_frame")


class LumaVideoSchema(BaseModel):
    prompt: str = Field(..., description="Video prompt")
    generation_type: str = Field("text_to_video", description="text_to_video, image_to_video, or first_last_frame")
    output_dir: str = Field(DEFAULT_OUTPUT_DIR, description="Local output directory")
    output_path: Optional[str] = Field(None, description="Exact local output path")
    image_path: Optional[str] = Field(None, description="Start frame for image_to_video")
    start_image_path: Optional[str] = Field(None, description="Start frame for first_last_frame")
    end_image_path: Optional[str] = Field(None, description="End frame for first_last_frame")
    images: Optional[list[str]] = Field(None, description="[start, end] frames")
    image_paths: Optional[list[str]] = Field(None, description="Unsupported reference images")
    video_paths: Optional[list[str]] = Field(None, description="Unsupported video references")
    audio_paths: Optional[list[str]] = Field(None, description="Unsupported audio references")
    aspect_ratio: str = Field("9:16", description="16:9, 9:16, 1:1, 4:3, 3:4, or 21:9")
    duration: Optional[int | str] = Field(None, description="Duration, e.g. 5 or 9 seconds")
    resolution: Optional[str] = Field(None, description="540p, 720p, 1080p, or 4k")
    model: Optional[str] = Field(None, description="Luma model, default ray-2")
    loop: Optional[bool] = Field(None, description="Loop the generation")
    callback_url: Optional[str] = Field(None, description="Optional callback URL")
    poll_interval: int = Field(5, description="Status polling interval in seconds")
    max_wait: int = Field(1800, description="Maximum task wait in seconds")


def _unique(values: Optional[Sequence[str]]) -> list[str]:
    result: list[str] = []
    for value in values or []:
        if value and value not in result:
            result.append(value)
    return result


def _as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _generations_url(base_url: str) -> str:
    base = base_url.rstrip("/")
    if base.endswith("/dream-machine/v1"):
        return f"{base}/generations"
    return f"{base}/dream-machine/v1/generations"


def _duration_value(duration: Optional[int | str]) -> Optional[str]:
    if duration in (None, ""):
        return None
    text = str(duration).strip().lower()
    if text.endswith("s"):
        text = text[:-1]
    try:
        value = int(float(text))
    except ValueError as exc:
        raise ValueError(f"Luma duration must be a number of seconds, got {duration!r}") from exc
    if value <= 0:
        raise ValueError("Luma duration must be positive")
    return f"{value}s"


def _provider_error(payload: dict[str, Any]) -> str:
    error = payload.get("error")
    if isinstance(error, dict):
        message = error.get("message") or error.get("code")
    elif isinstance(error, str):
        message = error
    else:
        message = payload.get("message") or payload.get("detail")
    return str(message or "").strip()[:300]


def _response_error(response: requests.Response) -> str:
    try:
        payload = _as_dict(response.json())
    except ValueError:
        payload = {}
    return _provider_error(payload) or f"HTTP {response.status_code}"


class LumaVideoGeneratorTool(BaseTool):
    """Generate a Luma Dream Machine video."""

    name: str = "Luma Dream Machine video generator"
    description: str = "Generate Luma Ray videos from text or keyframes and download the result locally."
    args_schema: Type[BaseModel] = LumaVideoSchema
    engine_key: str = ENGINE_KEY

    def _fail(self, error: str, **fields: Any) -> dict[str, Any]:
        fields.setdefault("task_id", None)
        return {"success": False, "engine": self.engine_key, "provider": "luma", "error": error, **fields}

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
            api_key = os.getenv("LUMA_API_KEY", "").strip()
            if not api_key:
                return self._fail("Missing required env var: LUMA_API_KEY")
            model = str(kwargs.get("model") or os.getenv("LUMA_VIDEO_MODEL") or DEFAULT_MODEL).strip()
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type == "reference_to_video":
                generation_type = "multimodal"
            if generation_type not in GENERATION_TYPES:
                return self._fail(
                    "Luma adapter supports generation_type text_to_video, image_to_video, or first_last_frame"
                )
            if _unique(image_paths) or _unique(video_paths) or _unique(audio_paths):
                return self._fail("Luma does not accept reference images, videos, or audios")

            legacy_images = _unique(images)
            first = image_path or start_image_path or (legacy_images[0] if legacy_images else None)
            last = end_image_path or (legacy_images[1] if len(legacy_images) > 1 else None)
            extra = legacy_images[2:]
            prompt_text = str(prompt or "").strip()

            if generation_type == "text_to_video":
                if first or last or extra:
                    return self._fail("text_to_video does not accept media; use image_to_video or first_last_frame")
                if not prompt_text:
                    return self._fail("Luma text_to_video requires a prompt")
            elif generation_type == "image_to_video":
                if not first:
                    return self._fail("image_to_video requires image_path / start_image_path / images[0]")
                if last:
                    return self._fail("image_to_video takes one image; use first_last_frame for two frames")
            else:
                if not (first and last):
                    return self._fail("first_last_frame requires both start_image_path and end_image_path")
            if extra:
                return self._fail("Luma accepts at most two keyframe images")

            ratio = str(aspect_ratio or "9:16").strip()
            seconds = _duration_value(duration)

            body: dict[str, Any] = {"model": model, "aspect_ratio": ratio}
            if prompt_text:
                body["prompt"] = prompt_text
            if seconds:
                body["duration"] = seconds
            if kwargs.get("resolution") not in (None, ""):
                body["resolution"] = str(kwargs["resolution"])
            if kwargs.get("loop") is not None:
                body["loop"] = bool(kwargs["loop"])
            if kwargs.get("callback_url"):
                body["callback_url"] = str(kwargs["callback_url"])

            resolver = MediaResolver(inline_kinds=frozenset())
            if generation_type in {"image_to_video", "first_last_frame"}:
                keyframes: dict[str, Any] = {
                    "frame0": {"type": "image", "url": resolver.resolve(first, "image")}
                }
                if generation_type == "first_last_frame":
                    keyframes["frame1"] = {"type": "image", "url": resolver.resolve(last, "image")}
                body["keyframes"] = keyframes

            base_url = (os.getenv("LUMA_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
            headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
            generations_url = _generations_url(base_url)

            stage = "create"
            created = requests.post(generations_url, headers=headers, json=body, timeout=300)
            if created.status_code >= 400:
                return self._fail(
                    f"Luma video request failed: HTTP {created.status_code}: {_response_error(created)}",
                    stage=stage,
                    model=model,
                )
            result = _as_dict(created.json())
            task_id = str(result.get("id") or "")
            if not task_id:
                return self._fail("Luma response did not contain a generation id", stage=stage, model=model)
            state = str(result.get("state") or result.get("status") or "").lower()

            stage = "poll"
            poll_interval = max(0.0, float(kwargs.get("poll_interval") if kwargs.get("poll_interval") is not None else 5))
            max_wait = max(1.0, float(kwargs.get("max_wait") if kwargs.get("max_wait") not in (None, "") else 1800))
            started = time.monotonic()
            generation = result
            while True:
                if state in {"completed", "complete", "succeeded", "success"}:
                    break
                if state in {"failed", "error", "cancelled", "canceled"}:
                    reason = str(generation.get("failure_reason") or generation.get("failure") or "")[:300]
                    return self._fail(
                        f"Luma generation ended with state {state}" + (f": {reason}" if reason else ""),
                        task_id=task_id,
                        stage=stage,
                        model=model,
                    )
                elapsed = time.monotonic() - started
                if elapsed >= max_wait:
                    return self._fail(
                        f"Luma generation timed out after {int(max_wait)}s",
                        task_id=task_id,
                        stage=stage,
                        model=model,
                        resumable=True,
                    )
                if poll_interval:
                    time.sleep(min(poll_interval, max(0.0, max_wait - elapsed)))
                queried = retry_transient(
                    lambda: requests.get(f"{generations_url}/{task_id}", headers=headers, timeout=60)
                )
                if queried.status_code >= 400:
                    return self._fail(
                        f"Luma generation query failed: HTTP {queried.status_code}: {_response_error(queried)}",
                        task_id=task_id,
                        stage="query",
                        model=model,
                    )
                generation = _as_dict(queried.json())
                state = str(generation.get("state") or generation.get("status") or "").lower()

            video_url = str(_as_dict(generation.get("assets")).get("video") or "")
            if not video_url:
                return self._fail(
                    "Luma generation completed without a video asset", task_id=task_id, stage="poll", model=model
                )

            stage = "download"
            resolved_dir = resolve_video_output_dir(output_dir, kwargs.get("output_path"), DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(str(kwargs["output_path"])).expanduser()
                if kwargs.get("output_path")
                else Path(resolved_dir) / f"luma_{task_id}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            download = retry_transient(lambda: requests.get(video_url, stream=True, timeout=300))
            if download.status_code >= 400:
                return self._fail(
                    f"Luma video download failed: HTTP {download.status_code}",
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
                "provider": "luma",
                "engine": self.engine_key,
                "model": model,
                "task_id": task_id,
                "output_path": str(destination),
                "generation_type": generation_type,
                "aspect_ratio": ratio,
                "duration": seconds,
            }
        except (ValueError, OSError, requests.RequestException, MediaUploadError) as exc:
            detail = str(exc) if isinstance(exc, (ValueError, MediaUploadError)) else exc.__class__.__name__
            return self._fail(
                f"Luma video error at {stage}: {detail}",
                stage=stage,
                task_id=task_id,
                resumable=bool(task_id),
            )


__all__ = ["LumaVideoGeneratorTool", "LumaVideoSchema"]
