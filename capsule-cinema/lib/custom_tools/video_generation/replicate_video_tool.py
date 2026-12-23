"""Replicate HTTP API adapter for video models.

Create a prediction with either the official-model endpoint
(``POST /v1/models/{owner}/{name}/predictions``) or the versioned endpoint
(``POST /v1/predictions``), poll ``GET /v1/predictions/{id}`` and download the
video URL in ``output``.  Replicate accepts HTTP URLs and data URLs for media,
so local files are inlined through :class:`reference_media.MediaResolver`
(or uploaded through the configured uploader when they exceed the inline
budget).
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


DEFAULT_BASE_URL = "https://api.replicate.com"
ENGINE_KEY = "replicate-video"
DEFAULT_OUTPUT_DIR = default_video_output_dir("replicate")
GENERATION_TYPES = ("text_to_video", "image_to_video", "first_last_frame", "multimodal")
_VIDEO_SUFFIXES = (".mp4", ".webm", ".mov", ".m4v", ".mkv")


class ReplicateVideoSchema(BaseModel):
    prompt: str = Field(..., description="Video prompt")
    generation_type: str = Field(
        "text_to_video", description="text_to_video, image_to_video, first_last_frame, or multimodal"
    )
    output_dir: str = Field(DEFAULT_OUTPUT_DIR, description="Local output directory")
    output_path: Optional[str] = Field(None, description="Exact local output path")
    image_path: Optional[str] = Field(None, description="Image for image_to_video")
    start_image_path: Optional[str] = Field(None, description="First frame for first_last_frame")
    end_image_path: Optional[str] = Field(None, description="Last frame for first_last_frame")
    images: Optional[list[str]] = Field(None, description="[first, last] frames or reference images")
    image_paths: Optional[list[str]] = Field(None, description="Reference images")
    video_paths: Optional[list[str]] = Field(None, description="Reference videos")
    audio_paths: Optional[list[str]] = Field(None, description="Reference audios")
    aspect_ratio: str = Field("9:16", description="Aspect ratio passed to the model input")
    duration: Optional[int | str] = Field(None, description="Duration in seconds")
    model: Optional[str] = Field(None, description="owner/name or owner/name:version")
    version: Optional[str] = Field(None, description="Explicit model version id/hash")
    seed: Optional[int] = Field(None, description="Random seed where supported")
    negative_prompt: Optional[str] = Field(None, description="Content to avoid where supported")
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


def _target(model: str, version: str) -> dict[str, str]:
    """Return how the prediction should be created."""
    if version:
        return {"kind": "version", "version": version}
    if not model:
        raise ValueError("Set REPLICATE_VIDEO_MODEL (owner/name) or REPLICATE_VIDEO_VERSION")
    if ":" in model:
        return {"kind": "version", "version": model}
    if "/" in model:
        parts = model.split("/")
        if len(parts) == 2 and all(parts):
            return {"kind": "model", "owner": parts[0], "name": parts[1]}
        raise ValueError("REPLICATE_VIDEO_MODEL must be owner/name or owner/name:version")
    return {"kind": "version", "version": model}


def _duration_value(duration: Optional[int | str]) -> Optional[int | str]:
    if duration in (None, ""):
        return None
    if isinstance(duration, str):
        text = duration.strip().lower().removesuffix("s")
        try:
            value = float(text)
        except ValueError:
            return duration.strip()
        if value <= 0:
            raise ValueError("Replicate duration must be positive")
        return int(value) if value.is_integer() else value
    if float(duration) <= 0:
        raise ValueError("Replicate duration must be positive")
    return duration


def _find_video_url(value: Any, depth: int = 0) -> str:
    if depth > 6:
        return ""
    if isinstance(value, str):
        lowered = value.lower().split("?")[0]
        if value.startswith(("http://", "https://")) and (
            lowered.endswith(_VIDEO_SUFFIXES) or "video" in lowered
        ):
            return value
        return ""
    if isinstance(value, list):
        for item in value:
            found = _find_video_url(item, depth + 1)
            if found:
                return found
        return ""
    if isinstance(value, dict):
        for key in ("video", "video_url", "videos", "output", "result", "url", "file"):
            if key in value:
                found = _find_video_url(value[key], depth + 1)
                if found:
                    return found
        for item in value.values():
            found = _find_video_url(item, depth + 1)
            if found:
                return found
    return ""


def _provider_error(payload: dict[str, Any]) -> str:
    error = payload.get("error")
    if isinstance(error, dict):
        message = error.get("message") or error.get("code")
    elif isinstance(error, str):
        message = error
    else:
        message = payload.get("detail") or payload.get("message")
    return str(message or "").strip()[:300]


def _response_error(response: requests.Response) -> str:
    try:
        payload = _as_dict(response.json())
    except ValueError:
        payload = {}
    return _provider_error(payload) or f"HTTP {response.status_code}"


class ReplicateVideoGeneratorTool(BaseTool):
    """Generate a video with a Replicate model version."""

    name: str = "Replicate video generator"
    description: str = "Run a Replicate video model, poll the prediction, and download the result locally."
    args_schema: Type[BaseModel] = ReplicateVideoSchema
    engine_key: str = ENGINE_KEY

    def _fail(self, error: str, **fields: Any) -> dict[str, Any]:
        fields.setdefault("task_id", None)
        return {"success": False, "engine": self.engine_key, "provider": "replicate", "error": error, **fields}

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
            token = os.getenv("REPLICATE_API_TOKEN", "").strip()
            if not token:
                return self._fail("Missing required env var: REPLICATE_API_TOKEN")
            model = str(kwargs.get("model") or os.getenv("REPLICATE_VIDEO_MODEL") or "").strip()
            version = str(kwargs.get("version") or os.getenv("REPLICATE_VIDEO_VERSION") or "").strip()
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type in {"reference_to_video", "reference2video"}:
                generation_type = "multimodal"
            if generation_type not in GENERATION_TYPES:
                return self._fail(
                    "Replicate adapter supports generation_type text_to_video, image_to_video, first_last_frame, or multimodal"
                )

            legacy_images = _unique(images)
            references = _unique(image_paths)
            videos = _unique(video_paths)
            audios = _unique(audio_paths)
            first = image_path or start_image_path or (legacy_images[0] if legacy_images else None)
            last = end_image_path or (legacy_images[1] if len(legacy_images) > 1 else None)
            extra = legacy_images[2:]
            prompt_text = str(prompt or "").strip()

            if generation_type == "text_to_video":
                if first or last or references or extra or videos or audios:
                    return self._fail("text_to_video does not accept media input")
                if not prompt_text:
                    return self._fail("Replicate text_to_video requires a prompt")
            elif generation_type == "image_to_video":
                if not first:
                    return self._fail("image_to_video requires image_path / start_image_path / images[0]")
                if last:
                    return self._fail("image_to_video takes one image; use first_last_frame for two frames")
                if videos or audios:
                    return self._fail("image_to_video does not accept video or audio references")
            elif generation_type == "first_last_frame":
                if not (first and last):
                    return self._fail("first_last_frame requires both start_image_path and end_image_path")
                if references or extra or videos or audios:
                    return self._fail("first_last_frame accepts exactly the start and end frame images")
            else:
                images_all = _unique(([first] if first else []) + references + legacy_images)
                if not images_all and not videos and not audios:
                    return self._fail("multimodal requires at least one image, video, or audio reference")
                if last:
                    return self._fail("multimodal reference media does not use a last frame")
                first, extra = None, []
                references = images_all

            target = _target(model, version)
            seconds = _duration_value(duration)
            resolver = MediaResolver(inline_kinds=frozenset({"image", "video", "audio"}))
            input_body: dict[str, Any] = {}
            if prompt_text:
                input_body["prompt"] = prompt_text
            if generation_type in {"text_to_video", "multimodal"}:
                input_body["aspect_ratio"] = str(aspect_ratio or "9:16").strip()
            if seconds is not None:
                input_body["duration"] = seconds
            if kwargs.get("seed") is not None:
                input_body["seed"] = int(kwargs["seed"])
            if kwargs.get("negative_prompt") not in (None, ""):
                input_body["negative_prompt"] = str(kwargs["negative_prompt"])

            if generation_type == "image_to_video":
                input_body["image"] = resolver.resolve(first, "image")
                extra_images = references + extra
                if extra_images:
                    input_body["images"] = [resolver.resolve(value, "image") for value in extra_images]
            elif generation_type == "first_last_frame":
                input_body["start_image"] = resolver.resolve(first, "image")
                input_body["end_image"] = resolver.resolve(last, "image")
            elif generation_type == "multimodal":
                if references:
                    input_body["images"] = [resolver.resolve(value, "image") for value in references]
                if videos:
                    if len(videos) == 1:
                        input_body["video"] = resolver.resolve(videos[0], "video")
                    else:
                        input_body["videos"] = [resolver.resolve(value, "video") for value in videos]
                if audios:
                    if len(audios) == 1:
                        input_body["audio"] = resolver.resolve(audios[0], "audio")
                    else:
                        input_body["audios"] = [resolver.resolve(value, "audio") for value in audios]

            base_url = str(kwargs.get("base_url") or DEFAULT_BASE_URL).rstrip("/")
            headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
            if target["kind"] == "model":
                url = f"{base_url}/v1/models/{target['owner']}/{target['name']}/predictions"
                body: dict[str, Any] = {"input": input_body}
            else:
                url = f"{base_url}/v1/predictions"
                body = {"version": target["version"], "input": input_body}

            stage = "create"
            created = requests.post(url, headers=headers, json=body, timeout=300)
            if created.status_code >= 400:
                return self._fail(
                    f"Replicate prediction request failed: HTTP {created.status_code}: {_response_error(created)}",
                    stage=stage,
                    model=model or version,
                )
            result = _as_dict(created.json())
            task_id = str(result.get("id") or "")
            if not task_id:
                return self._fail("Replicate response did not contain a prediction id", stage=stage)
            status = str(result.get("status") or "").lower()

            stage = "poll"
            poll_interval = max(0.0, float(kwargs.get("poll_interval") if kwargs.get("poll_interval") is not None else 5))
            max_wait = max(1.0, float(kwargs.get("max_wait") if kwargs.get("max_wait") not in (None, "") else 1800))
            started = time.monotonic()
            prediction = result
            while True:
                if status == "succeeded":
                    break
                if status in {"failed", "canceled", "cancelled"}:
                    reason = str(prediction.get("error") or "prediction failed")[:300]
                    return self._fail(
                        f"Replicate prediction {status}: {reason}", task_id=task_id, stage=stage, model=model or version
                    )
                elapsed = time.monotonic() - started
                if elapsed >= max_wait:
                    return self._fail(
                        f"Replicate prediction timed out after {int(max_wait)}s",
                        task_id=task_id,
                        stage=stage,
                        model=model or version,
                        resumable=True,
                    )
                if poll_interval:
                    time.sleep(min(poll_interval, max(0.0, max_wait - elapsed)))
                poll_url = str(_as_dict(prediction.get("urls")).get("get") or f"{base_url}/v1/predictions/{task_id}")
                queried = retry_transient(lambda: requests.get(poll_url, headers=headers, timeout=60))
                if queried.status_code >= 400:
                    return self._fail(
                        f"Replicate prediction query failed: HTTP {queried.status_code}: {_response_error(queried)}",
                        task_id=task_id,
                        stage="query",
                        model=model or version,
                    )
                prediction = _as_dict(queried.json())
                status = str(prediction.get("status") or "").lower()

            video_url = _find_video_url(prediction.get("output"))
            if not video_url:
                return self._fail(
                    "Replicate prediction succeeded without a video output",
                    task_id=task_id,
                    stage="poll",
                    model=model or version,
                )

            stage = "download"
            resolved_dir = resolve_video_output_dir(output_dir, kwargs.get("output_path"), DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(str(kwargs["output_path"])).expanduser()
                if kwargs.get("output_path")
                else Path(resolved_dir) / f"replicate_{task_id}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            download = retry_transient(
                lambda: requests.get(video_url, headers={"Authorization": f"Bearer {token}"}, stream=True, timeout=300)
            )
            if download.status_code >= 400:
                return self._fail(
                    f"Replicate video download failed: HTTP {download.status_code}",
                    task_id=task_id,
                    stage=stage,
                    model=model or version,
                )
            with destination.open("wb") as handle:
                for chunk in download.iter_content(chunk_size=1024 * 1024):
                    if chunk:
                        handle.write(chunk)
            return {
                "success": True,
                "provider": "replicate",
                "engine": self.engine_key,
                "model": model or target.get("version", ""),
                "version": target.get("version"),
                "task_id": task_id,
                "output_path": str(destination),
                "generation_type": generation_type,
                "aspect_ratio": aspect_ratio,
                "duration": seconds,
            }
        except (ValueError, OSError, requests.RequestException, MediaUploadError) as exc:
            detail = str(exc) if isinstance(exc, (ValueError, MediaUploadError)) else exc.__class__.__name__
            return self._fail(
                f"Replicate video error at {stage}: {detail}",
                stage=stage,
                task_id=task_id,
                resumable=bool(task_id),
            )


__all__ = ["ReplicateVideoGeneratorTool", "ReplicateVideoSchema"]
