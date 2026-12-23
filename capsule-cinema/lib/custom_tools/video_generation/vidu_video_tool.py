"""Vidu API adapter (``/ent/v2`` task protocol).

Create ``POST /ent/v2/text2video``, ``img2video``, ``start-end2video`` or
``reference2video`` with ``Authorization: Token <api key>``, poll
``GET /ent/v2/tasks/{id}/creations`` and download the first creation URL.
Images and videos may be URLs or base64 data URLs, so local files are inlined
by :class:`reference_media.MediaResolver`.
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


DEFAULT_BASE_URL = "https://api.vidu.com"
DEFAULT_MODEL = "viduq2"
ENGINE_KEY = "vidu"
DEFAULT_OUTPUT_DIR = default_video_output_dir("vidu")
GENERATION_TYPES = ("text_to_video", "image_to_video", "first_last_frame", "multimodal")
_ASPECT_RATIOS = {"1:1", "16:9", "9:16", "4:3", "3:4", "auto"}


class ViduVideoSchema(BaseModel):
    prompt: str = Field(..., description="Video prompt")
    generation_type: str = Field(
        "text_to_video", description="text_to_video, image_to_video, first_last_frame, or multimodal"
    )
    output_dir: str = Field(DEFAULT_OUTPUT_DIR, description="Local output directory")
    output_path: Optional[str] = Field(None, description="Exact local output path")
    image_path: Optional[str] = Field(None, description="First frame for image_to_video")
    start_image_path: Optional[str] = Field(None, description="First frame for first_last_frame")
    end_image_path: Optional[str] = Field(None, description="Last frame for first_last_frame")
    images: Optional[list[str]] = Field(None, description="[first, last] frames or reference images")
    image_paths: Optional[list[str]] = Field(None, description="Reference images for multimodal")
    video_paths: Optional[list[str]] = Field(None, description="Reference videos for multimodal")
    audio_paths: Optional[list[str]] = Field(None, description="Unsupported audio references")
    aspect_ratio: str = Field("9:16", description="1:1, 16:9, 9:16, 4:3, 3:4, or auto")
    duration: Optional[int | str] = Field(None, description="Video duration in seconds")
    resolution: Optional[str] = Field(None, description="540p, 720p, or 1080p")
    model: Optional[str] = Field(None, description="Vidu model, default viduq2")
    audio: Optional[bool] = Field(None, description="Enable generated audio where supported")
    movement_amplitude: Optional[str] = Field(None, description="auto, small, medium, or large")
    seed: Optional[int] = Field(None, description="Random seed")
    watermark: Optional[bool] = Field(None, description="Add provider watermark")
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


def _duration_value(duration: Optional[int | str]) -> Optional[int]:
    if duration in (None, ""):
        return None
    text = str(duration).strip().lower().removesuffix("s")
    try:
        value = int(float(text))
    except ValueError as exc:
        raise ValueError(f"Vidu duration must be a number of seconds, got {duration!r}") from exc
    if value <= 0:
        raise ValueError("Vidu duration must be positive")
    return value


def _provider_error(payload: dict[str, Any]) -> str:
    message = payload.get("message") or payload.get("msg") or payload.get("detail")
    if not message and payload.get("error"):
        error = payload["error"]
        message = error.get("message") if isinstance(error, dict) else error
    return str(message or "").strip()[:300]


def _response_error(response: requests.Response) -> str:
    try:
        payload = _as_dict(response.json())
    except ValueError:
        payload = {}
    return _provider_error(payload) or f"HTTP {response.status_code}"


class ViduVideoGeneratorTool(BaseTool):
    """Generate a Vidu video through the ent/v2 task API."""

    name: str = "Vidu video generator"
    description: str = "Generate Vidu videos from text, frames, or references and download the result locally."
    args_schema: Type[BaseModel] = ViduVideoSchema
    engine_key: str = ENGINE_KEY

    def _fail(self, error: str, **fields: Any) -> dict[str, Any]:
        fields.setdefault("task_id", None)
        return {"success": False, "engine": self.engine_key, "provider": "vidu", "error": error, **fields}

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
            api_key = os.getenv("VIDU_API_KEY", "").strip()
            if not api_key:
                return self._fail("Missing required env var: VIDU_API_KEY")
            model = str(kwargs.get("model") or os.getenv("VIDU_VIDEO_MODEL") or DEFAULT_MODEL).strip()
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type in {"reference_to_video", "reference2video"}:
                generation_type = "multimodal"
            if generation_type not in GENERATION_TYPES:
                return self._fail(
                    "Vidu supports generation_type text_to_video, image_to_video, first_last_frame, or multimodal"
                )
            if _unique(audio_paths):
                return self._fail("Vidu ent/v2 does not accept reference audio")

            legacy_images = _unique(images)
            references = _unique(image_paths)
            videos = _unique(video_paths)
            first = image_path or start_image_path or (legacy_images[0] if legacy_images else None)
            last = end_image_path or (legacy_images[1] if len(legacy_images) > 1 else None)
            extra = legacy_images[2:]
            prompt_text = str(prompt or "").strip()

            if generation_type == "text_to_video":
                if first or last or references or extra or videos:
                    return self._fail("text_to_video does not accept media")
                if not prompt_text:
                    return self._fail("Vidu text_to_video requires a prompt")
            elif generation_type == "image_to_video":
                if not first:
                    return self._fail("image_to_video requires image_path / start_image_path / images[0]")
                if last:
                    return self._fail("image_to_video takes one image; use first_last_frame for two frames")
                if references or extra or videos:
                    return self._fail("image_to_video accepts exactly one image and no reference media")
            elif generation_type == "first_last_frame":
                if not (first and last):
                    return self._fail("first_last_frame requires both start_image_path and end_image_path")
                if references or extra or videos:
                    return self._fail("first_last_frame accepts exactly two images and no reference media")
            else:
                images_all = _unique(([first] if first else []) + references + legacy_images)
                if not images_all and not videos:
                    return self._fail("multimodal requires at least one reference image or video")
                if last:
                    return self._fail("multimodal reference media does not use a last frame")
                first, extra = None, []
                references = images_all

            ratio = str(aspect_ratio or "9:16").strip()
            if generation_type in {"text_to_video", "multimodal"} and ratio not in _ASPECT_RATIOS:
                return self._fail(f"Vidu aspect_ratio must be one of {', '.join(sorted(_ASPECT_RATIOS))}")
            seconds = _duration_value(duration)

            resolver = MediaResolver(inline_kinds=frozenset({"image", "video"}))
            body: dict[str, Any] = {"model": model}
            if prompt_text:
                body["prompt"] = prompt_text
            if seconds is not None:
                body["duration"] = seconds
            if generation_type in {"text_to_video", "multimodal"}:
                body["aspect_ratio"] = ratio
            if kwargs.get("resolution") not in (None, ""):
                body["resolution"] = str(kwargs["resolution"])
            if kwargs.get("audio") is not None:
                body["audio"] = bool(kwargs["audio"])
            if kwargs.get("seed") is not None:
                body["seed"] = int(kwargs["seed"])
            if kwargs.get("watermark") is not None:
                body["watermark"] = bool(kwargs["watermark"])
            if kwargs.get("movement_amplitude"):
                body["movement_amplitude"] = str(kwargs["movement_amplitude"])
            if kwargs.get("callback_url"):
                body["callback_url"] = str(kwargs["callback_url"])

            if generation_type == "image_to_video":
                body["images"] = [resolver.resolve(first, "image")]
                path = "img2video"
            elif generation_type == "first_last_frame":
                body["images"] = [resolver.resolve(first, "image"), resolver.resolve(last, "image")]
                path = "start-end2video"
            elif generation_type == "multimodal":
                resolved_images = [resolver.resolve(value, "image") for value in references]
                resolved_videos = [resolver.resolve(value, "video") for value in videos]
                if resolved_images:
                    body["images"] = resolved_images
                if resolved_videos:
                    body["videos"] = resolved_videos
                path = "reference2video"
            else:
                path = "text2video"

            base_url = (os.getenv("VIDU_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
            headers = {"Authorization": f"Token {api_key}", "Content-Type": "application/json"}

            stage = "create"
            created = requests.post(f"{base_url}/ent/v2/{path}", headers=headers, json=body, timeout=300)
            if created.status_code >= 400:
                return self._fail(
                    f"Vidu video request failed: HTTP {created.status_code}: {_response_error(created)}",
                    stage=stage,
                    model=model,
                )
            result = _as_dict(created.json())
            task_id = str(result.get("task_id") or "")
            if not task_id:
                return self._fail(
                    "Vidu response did not contain a task_id"
                    + (f": {_provider_error(result)}" if _provider_error(result) else ""),
                    stage=stage,
                    model=model,
                )
            state = str(result.get("state") or "").lower()

            stage = "poll"
            poll_interval = max(0.0, float(kwargs.get("poll_interval") if kwargs.get("poll_interval") is not None else 5))
            max_wait = max(1.0, float(kwargs.get("max_wait") if kwargs.get("max_wait") not in (None, "") else 1800))
            started = time.monotonic()
            creation = result
            while True:
                if state in {"success", "succeeded"}:
                    break
                if state in {"failed", "error", "cancelled", "canceled"}:
                    reason = str(creation.get("err_code") or _provider_error(creation) or "task failed")[:300]
                    return self._fail(
                        f"Vidu task failed: {reason}", task_id=task_id, stage=stage, model=model
                    )
                elapsed = time.monotonic() - started
                if elapsed >= max_wait:
                    return self._fail(
                        f"Vidu task timed out after {int(max_wait)}s",
                        task_id=task_id,
                        stage=stage,
                        model=model,
                        resumable=True,
                    )
                if poll_interval:
                    time.sleep(min(poll_interval, max(0.0, max_wait - elapsed)))
                queried = retry_transient(
                    lambda: requests.get(
                        f"{base_url}/ent/v2/tasks/{task_id}/creations", headers=headers, timeout=60
                    )
                )
                if queried.status_code >= 400:
                    return self._fail(
                        f"Vidu task query failed: HTTP {queried.status_code}: {_response_error(queried)}",
                        task_id=task_id,
                        stage="query",
                        model=model,
                    )
                creation = _as_dict(queried.json())
                state = str(creation.get("state") or "").lower()
                if state in {"success", "succeeded"}:
                    break

            creations = creation.get("creations")
            video_url = ""
            if isinstance(creations, list):
                for item in creations:
                    if isinstance(item, dict) and item.get("url"):
                        video_url = str(item["url"])
                        break
                    if isinstance(item, str) and item:
                        video_url = item
                        break
            if not video_url:
                return self._fail(
                    "Vidu task completed without a creation URL", task_id=task_id, stage="poll", model=model
                )

            stage = "download"
            resolved_dir = resolve_video_output_dir(output_dir, kwargs.get("output_path"), DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(str(kwargs["output_path"])).expanduser()
                if kwargs.get("output_path")
                else Path(resolved_dir) / f"vidu_{task_id}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            download = retry_transient(lambda: requests.get(video_url, stream=True, timeout=300))
            if download.status_code >= 400:
                return self._fail(
                    f"Vidu video download failed: HTTP {download.status_code}",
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
                "provider": "vidu",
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
                f"Vidu video error at {stage}: {detail}",
                stage=stage,
                task_id=task_id,
                resumable=bool(task_id),
            )


__all__ = ["ViduVideoGeneratorTool", "ViduVideoSchema"]
