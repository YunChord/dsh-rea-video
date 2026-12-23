"""Runway Dev API adapter (Gen-4 family).

Start ``POST /v1/image_to_video`` or ``POST /v1/text_to_video`` with
``Authorization: Bearer <key>`` and ``X-Runway-Version``, poll
``GET /v1/tasks/{id}``, then download the first entry of ``output``.
Runway accepts HTTPS URLs and data URIs for images, so local references are
inlined by :class:`reference_media.MediaResolver`.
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


DEFAULT_BASE_URL = "https://api.dev.runwayml.com"
DEFAULT_MODEL = "gen4_turbo"
DEFAULT_API_VERSION = "2024-11-06"
DEFAULT_TEXT_MODEL = "gen4.5"
ENGINE_KEY = "runway"
DEFAULT_OUTPUT_DIR = default_video_output_dir("runway")
GENERATION_TYPES = ("text_to_video", "image_to_video", "first_last_frame")
# gen4_turbo / gen3a_turbo are image-only models in the Runway API catalog.
IMAGE_ONLY_MODELS = {"gen4_turbo", "gen3a_turbo"}
IMAGE_RATIOS = {
    "16:9": "1280:720",
    "9:16": "720:1280",
    "1:1": "960:960",
    "4:3": "1104:832",
    "3:4": "832:1104",
    "21:9": "1584:672",
}
TEXT_RATIOS = {"16:9": "1280:720", "9:16": "720:1280"}


class RunwayVideoSchema(BaseModel):
    prompt: str = Field(..., description="Video prompt (promptText)")
    generation_type: str = Field("text_to_video", description="text_to_video, image_to_video, or first_last_frame")
    output_dir: str = Field(DEFAULT_OUTPUT_DIR, description="Local output directory")
    output_path: Optional[str] = Field(None, description="Exact local output path")
    image_path: Optional[str] = Field(None, description="First frame for image_to_video")
    start_image_path: Optional[str] = Field(None, description="First frame for first_last_frame")
    end_image_path: Optional[str] = Field(None, description="Last frame for first_last_frame")
    images: Optional[list[str]] = Field(None, description="[first, last] frames")
    image_paths: Optional[list[str]] = Field(None, description="Unsupported reference images")
    video_paths: Optional[list[str]] = Field(None, description="Unsupported video references")
    audio_paths: Optional[list[str]] = Field(None, description="Unsupported audio references")
    aspect_ratio: str = Field("9:16", description="16:9, 9:16, 1:1, 4:3, 3:4, or 21:9")
    ratio: Optional[str] = Field(None, description="Explicit Runway ratio such as 1280:720")
    duration: Optional[int | str] = Field(None, description="Duration in seconds (model dependent)")
    model: Optional[str] = Field(None, description="Runway model, e.g. gen4_turbo or gen4.5")
    text_model: Optional[str] = Field(None, description="Fallback model for text_to_video when the configured model is image-only")
    seed: Optional[int] = Field(None, description="Random seed")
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


def _duration_value(duration: Optional[int | str]) -> int:
    if duration in (None, ""):
        return 5
    text = str(duration).strip().lower().removesuffix("s")
    try:
        value = int(float(text))
    except ValueError as exc:
        raise ValueError(f"Runway duration must be a number of seconds, got {duration!r}") from exc
    if value <= 0:
        raise ValueError("Runway duration must be positive")
    return value


def _ratio_value(aspect_ratio: str, generation_type: str, model: str, override: Optional[str]) -> str:
    if override not in (None, ""):
        return str(override).strip()
    ratio = str(aspect_ratio or "9:16").strip().replace("：", ":")
    if generation_type == "text_to_video" and model == DEFAULT_TEXT_MODEL:
        if ratio in {"16:9", "4:3", "21:9"}:
            return "1280:720"
        if ratio in {"9:16", "3:4"}:
            return "720:1280"
        if ratio in TEXT_RATIOS:
            return TEXT_RATIOS[ratio]
    if ratio in IMAGE_RATIOS:
        return IMAGE_RATIOS[ratio]
    if ratio in {"1280:720", "720:1280", "960:960", "1104:832", "832:1104", "1584:672"}:
        return ratio
    raise ValueError(
        "Runway aspect_ratio must be one of 16:9, 9:16, 1:1, 4:3, 3:4, 21:9, or an explicit width:height ratio"
    )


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


def _output_url(payload: dict[str, Any]) -> str:
    output = payload.get("output")
    if isinstance(output, list):
        for item in output:
            if isinstance(item, str) and item:
                return item
            if isinstance(item, dict):
                value = item.get("url") or item.get("uri")
                if value:
                    return str(value)
    if isinstance(output, str):
        return output
    return str(payload.get("output_url") or payload.get("video_url") or "")


class RunwayVideoGeneratorTool(BaseTool):
    """Generate a Runway video through the asynchronous task API."""

    name: str = "Runway video generator"
    description: str = "Generate Runway Gen-4 family videos from text or frames and download the result locally."
    args_schema: Type[BaseModel] = RunwayVideoSchema
    engine_key: str = ENGINE_KEY

    def _fail(self, error: str, **fields: Any) -> dict[str, Any]:
        fields.setdefault("task_id", None)
        return {"success": False, "engine": self.engine_key, "provider": "runway", "error": error, **fields}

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
            api_key = os.getenv("RUNWAY_API_KEY", "").strip()
            if not api_key:
                return self._fail("Missing required env var: RUNWAY_API_KEY")
            configured_model = str(kwargs.get("model") or os.getenv("RUNWAY_VIDEO_MODEL") or DEFAULT_MODEL).strip()
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type == "reference_to_video":
                generation_type = "multimodal"
            if generation_type not in GENERATION_TYPES:
                return self._fail("Runway adapter supports generation_type text_to_video, image_to_video, or first_last_frame")
            if _unique(video_paths) or _unique(audio_paths):
                return self._fail("Runway adapter does not accept reference videos or audios")
            references = _unique(image_paths)
            legacy_images = _unique(images)
            first = image_path or start_image_path or (legacy_images[0] if legacy_images else None)
            last = end_image_path or (legacy_images[1] if len(legacy_images) > 1 else None)
            extra = legacy_images[2:]
            prompt_text = str(prompt or "").strip()

            if generation_type == "text_to_video":
                if first or last or references or extra:
                    return self._fail("text_to_video does not accept media")
                if not prompt_text:
                    return self._fail("Runway text_to_video requires a prompt")
            elif generation_type == "image_to_video":
                if not first:
                    return self._fail("image_to_video requires image_path / start_image_path / images[0]")
                if last:
                    return self._fail("image_to_video takes one image; use first_last_frame for two frames")
            else:
                if not (first and last):
                    return self._fail("first_last_frame requires both start_image_path and end_image_path")
            if references or extra:
                return self._fail("Runway adapter accepts only the first/last frame images, not reference images")

            model = configured_model
            if generation_type == "text_to_video" and model in IMAGE_ONLY_MODELS:
                model = str(kwargs.get("text_model") or DEFAULT_TEXT_MODEL).strip()
            seconds = _duration_value(duration)
            ratio = _ratio_value(aspect_ratio, generation_type, model, kwargs.get("ratio"))

            resolver = MediaResolver(inline_kinds=frozenset({"image"}))
            body: dict[str, Any] = {"model": model, "ratio": ratio, "duration": seconds}
            if prompt_text:
                body["promptText"] = prompt_text
            if kwargs.get("seed") is not None:
                body["seed"] = int(kwargs["seed"])
            base_url = (os.getenv("RUNWAY_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
            headers = {
                "Authorization": f"Bearer {api_key}",
                "X-Runway-Version": os.getenv("RUNWAY_API_VERSION") or DEFAULT_API_VERSION,
                "Content-Type": "application/json",
            }
            endpoint = "text_to_video" if generation_type == "text_to_video" else "image_to_video"
            if generation_type == "image_to_video":
                body["promptImage"] = resolver.resolve(first, "image")
            elif generation_type == "first_last_frame":
                body["promptImage"] = [
                    {"uri": resolver.resolve(first, "image"), "position": "first"},
                    {"uri": resolver.resolve(last, "image"), "position": "last"},
                ]

            stage = "create"
            created = requests.post(f"{base_url}/v1/{endpoint}", headers=headers, json=body, timeout=300)
            if created.status_code >= 400:
                return self._fail(
                    f"Runway video request failed: HTTP {created.status_code}: {_response_error(created)}",
                    stage=stage,
                    model=model,
                )
            result = _as_dict(created.json())
            task_id = str(result.get("id") or "")
            if not task_id:
                return self._fail("Runway response did not contain a task id", stage=stage, model=model)
            status = str(result.get("status") or "").upper()

            stage = "poll"
            poll_interval = max(0.0, float(kwargs.get("poll_interval") if kwargs.get("poll_interval") is not None else 5))
            max_wait = max(1.0, float(kwargs.get("max_wait") if kwargs.get("max_wait") not in (None, "") else 1800))
            started = time.monotonic()
            task = result
            while True:
                if status == "SUCCEEDED":
                    break
                if status in {"FAILED", "CANCELLED", "CANCELED"}:
                    reason = str(task.get("failure") or task.get("failureCode") or "").strip()[:300]
                    return self._fail(
                        f"Runway task ended with status {status}" + (f": {reason}" if reason else ""),
                        task_id=task_id,
                        stage=stage,
                        model=model,
                    )
                elapsed = time.monotonic() - started
                if elapsed >= max_wait:
                    return self._fail(
                        f"Runway task timed out after {int(max_wait)}s",
                        task_id=task_id,
                        stage=stage,
                        model=model,
                        resumable=True,
                    )
                if poll_interval:
                    time.sleep(min(poll_interval, max(0.0, max_wait - elapsed)))
                queried = retry_transient(
                    lambda: requests.get(f"{base_url}/v1/tasks/{task_id}", headers=headers, timeout=60)
                )
                if queried.status_code >= 400:
                    return self._fail(
                        f"Runway task query failed: HTTP {queried.status_code}: {_response_error(queried)}",
                        task_id=task_id,
                        stage="query",
                        model=model,
                    )
                task = _as_dict(queried.json())
                status = str(task.get("status") or "").upper()

            video_url = _output_url(task)
            if not video_url:
                return self._fail(
                    "Runway task completed without a video output", task_id=task_id, stage="poll", model=model
                )

            stage = "download"
            resolved_dir = resolve_video_output_dir(output_dir, kwargs.get("output_path"), DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(str(kwargs["output_path"])).expanduser()
                if kwargs.get("output_path")
                else Path(resolved_dir) / f"runway_{task_id}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            download = retry_transient(lambda: requests.get(video_url, stream=True, timeout=300))
            if download.status_code >= 400:
                return self._fail(
                    f"Runway video download failed: HTTP {download.status_code}",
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
                "provider": "runway",
                "engine": self.engine_key,
                "model": model,
                "task_id": task_id,
                "output_path": str(destination),
                "generation_type": generation_type,
                "ratio": ratio,
                "duration": seconds,
            }
        except (ValueError, OSError, requests.RequestException, MediaUploadError) as exc:
            detail = str(exc) if isinstance(exc, (ValueError, MediaUploadError)) else exc.__class__.__name__
            return self._fail(
                f"Runway video error at {stage}: {detail}",
                stage=stage,
                task_id=task_id,
                resumable=bool(task_id),
            )


__all__ = ["RunwayVideoGeneratorTool", "RunwayVideoSchema"]
