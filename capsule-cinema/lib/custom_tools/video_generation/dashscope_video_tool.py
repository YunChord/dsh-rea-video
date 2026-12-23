"""Alibaba DashScope Wan video-generation adapter.

Create an asynchronous task at
``POST /api/v1/services/aigc/video-generation/video-synthesis`` (or
``/services/aigc/image2video/video-synthesis`` for first/last-frame models)
with ``X-DashScope-Async: enable``, poll ``GET /api/v1/tasks/{task_id}`` and
download ``output.video_url``.

Model routing follows the official Wan model families:

* text_to_video  -> ``*-t2v`` (derived from the configured i2v model if needed)
* image_to_video -> configured ``*-i2v*`` model with ``input.img_url``
* first_last_frame -> ``*-kf2v*`` model with ``first_frame_url``/``last_frame_url``
* multimodal -> ``*-r2v*`` model with ``input.reference_urls``

Reference media that must be publicly reachable (reference images/videos and
audios) goes through :class:`reference_media.MediaResolver`; single image inputs
and first/last frames may be uploaded as base64 data URLs.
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


DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com"
DEFAULT_MODEL = "wan2.6-i2v"
ENGINE_KEY = "dashscope-video"
DEFAULT_OUTPUT_DIR = default_video_output_dir("dashscope_wan")
GENERATION_TYPES = ("text_to_video", "image_to_video", "first_last_frame", "multimodal")
SIZE_TABLE = {
    "480P": {
        "16:9": "832*480",
        "9:16": "480*832",
        "1:1": "624*624",
    },
    "720P": {
        "16:9": "1280*720",
        "9:16": "720*1280",
        "1:1": "960*960",
        "4:3": "1088*832",
        "3:4": "832*1088",
    },
    "1080P": {
        "16:9": "1920*1080",
        "9:16": "1080*1920",
        "1:1": "1440*1440",
        "4:3": "1632*1248",
        "3:4": "1248*1632",
    },
}


class DashScopeVideoSchema(BaseModel):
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
    audio_paths: Optional[list[str]] = Field(None, description="Audio URL for text/image-to-video")
    aspect_ratio: str = Field("9:16", description="16:9, 9:16, 1:1, 4:3, or 3:4")
    duration: Optional[int | str] = Field(None, description="Video duration in seconds")
    resolution: Optional[str] = Field(None, description="480P, 720P, or 1080P")
    model: Optional[str] = Field(None, description="Wan model, e.g. wan2.6-i2v, wan2.6-t2v, wan2.6-r2v-flash")
    prompt_extend: Optional[bool] = Field(None, description="Enable prompt rewriting")
    watermark: Optional[bool] = Field(None, description="Add provider watermark")
    seed: Optional[int] = Field(None, description="Random seed")
    audio: Optional[bool] = Field(None, description="Generate audio where the model supports it")
    shot_type: Optional[str] = Field(None, description="single or multi")
    negative_prompt: Optional[str] = Field(None, description="Content to avoid")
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


def _api_root(base_url: str) -> str:
    base = base_url.rstrip("/")
    return base if base.endswith("/api/v1") else f"{base}/api/v1"


def _create_url(base_url: str, generation_type: str) -> str:
    root = _api_root(base_url)
    service = "image2video" if generation_type == "first_last_frame" else "video-generation"
    return f"{root}/services/aigc/{service}/video-synthesis"


def _resolve_model(configured: str, generation_type: str) -> str:
    model = configured.strip()
    if generation_type == "text_to_video":
        if "-t2v" in model:
            return model
        if "-i2v" in model:
            return model.replace("-i2v", "-t2v")
        return "wan2.6-t2v"
    if generation_type == "image_to_video":
        if "-i2v" in model:
            return model
        if "-t2v" in model:
            return model.replace("-t2v", "-i2v")
        return "wan2.6-i2v"
    if generation_type == "first_last_frame":
        if "kf2v" in model:
            return model
        return "wan2.2-kf2v-flash"
    if generation_type == "multimodal":
        if "r2v" in model:
            return model
        return "wan2.6-r2v-flash"
    return model


def _size_value(aspect_ratio: str, resolution: Optional[str]) -> str:
    ratio = str(aspect_ratio or "9:16").strip().replace("：", ":")
    tier = str(resolution or "720P").strip().upper().replace("P", "P")
    if tier not in SIZE_TABLE:
        raise ValueError("DashScope resolution must be 480P, 720P, or 1080P")
    table = SIZE_TABLE[tier]
    if ratio not in table:
        raise ValueError(
            f"DashScope {tier} does not support aspect_ratio {aspect_ratio!r}; use one of {', '.join(table)}"
        )
    return table[ratio]


def _duration_value(duration: Optional[int | str]) -> Optional[int]:
    if duration in (None, ""):
        return None
    text = str(duration).strip().lower().removesuffix("s")
    try:
        value = int(float(text))
    except ValueError as exc:
        raise ValueError(f"DashScope duration must be a number of seconds, got {duration!r}") from exc
    if value <= 0:
        raise ValueError("DashScope duration must be positive")
    return value


def _provider_error(payload: dict[str, Any]) -> str:
    error = payload.get("error")
    if isinstance(error, dict):
        message = error.get("message") or error.get("code")
    elif isinstance(error, str):
        message = error
    else:
        message = payload.get("message")
    code = payload.get("code")
    message = str(message or "").strip()
    if code and str(code) not in message:
        return f"code {code}: {message[:250]}" if message else f"code {code}"
    return message[:300]


def _response_error(response: requests.Response) -> str:
    try:
        payload = _as_dict(response.json())
    except ValueError:
        payload = {}
    return _provider_error(payload) or f"HTTP {response.status_code}"


class DashScopeVideoGeneratorTool(BaseTool):
    """Generate a Wan video through the DashScope asynchronous task API."""

    name: str = "DashScope Wan video generator"
    description: str = "Generate Alibaba Wan videos from text, frames, or references and download the result locally."
    args_schema: Type[BaseModel] = DashScopeVideoSchema
    engine_key: str = ENGINE_KEY

    def _fail(self, error: str, **fields: Any) -> dict[str, Any]:
        fields.setdefault("task_id", None)
        return {"success": False, "engine": self.engine_key, "provider": "dashscope", "error": error, **fields}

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
            api_key = os.getenv("DASHSCOPE_API_KEY", "").strip()
            if not api_key:
                return self._fail("Missing required env var: DASHSCOPE_API_KEY")
            configured_model = str(kwargs.get("model") or os.getenv("DASHSCOPE_VIDEO_MODEL") or DEFAULT_MODEL).strip()
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type in {"reference_to_video", "reference2video"}:
                generation_type = "multimodal"
            if generation_type not in GENERATION_TYPES:
                return self._fail(
                    "DashScope Wan supports generation_type text_to_video, image_to_video, first_last_frame, or multimodal"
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
                if first or last or references or extra or videos:
                    return self._fail("text_to_video does not accept image or video media")
                if not prompt_text:
                    return self._fail("DashScope text_to_video requires a prompt")
            elif generation_type == "image_to_video":
                if not first:
                    return self._fail("image_to_video requires image_path / start_image_path / images[0]")
                if last:
                    return self._fail("image_to_video takes one image; use first_last_frame for two frames")
                if references or extra or videos:
                    return self._fail("image_to_video accepts exactly one image and no reference images/videos")
            elif generation_type == "first_last_frame":
                if not (first and last):
                    return self._fail("first_last_frame requires both start_image_path and end_image_path")
                if references or extra or videos:
                    return self._fail("first_last_frame accepts exactly two images and no reference media")
                if audios:
                    return self._fail("DashScope first/last-frame generation does not accept audio")
            else:
                images_all = _unique(([first] if first else []) + references + legacy_images)
                if not images_all and not videos:
                    return self._fail("multimodal requires at least one reference image or video")
                if last:
                    return self._fail("multimodal reference media does not use a last frame")
                if len(images_all) > 5 or len(videos) > 3 or len(images_all) + len(videos) > 5:
                    return self._fail("DashScope reference media accepts at most 5 items (5 images, 3 videos)")
                if audios:
                    return self._fail("DashScope reference-to-video does not accept a separate audio reference")
                first, extra = None, []
                references = images_all
            if len(audios) > 1:
                return self._fail("DashScope accepts at most one audio_url")

            model = _resolve_model(configured_model, generation_type)
            seconds = _duration_value(duration)
            ratio = str(aspect_ratio or "9:16").strip().replace("：", ":")
            resolution = kwargs.get("resolution")
            if resolution not in (None, ""):
                resolution_text = str(resolution).strip().upper()
                if resolution_text not in SIZE_TABLE:
                    return self._fail("DashScope resolution must be 480P, 720P, or 1080P")
            else:
                resolution_text = None

            resolver_inline_image = MediaResolver(inline_kinds=frozenset({"image"}))
            resolver_url_only = MediaResolver(inline_kinds=frozenset())

            input_body: dict[str, Any] = {}
            if prompt_text:
                input_body["prompt"] = prompt_text
            if kwargs.get("negative_prompt") not in (None, ""):
                input_body["negative_prompt"] = str(kwargs["negative_prompt"])
            if audios:
                input_body["audio_url"] = resolver_url_only.resolve(audios[0], "audio")

            parameters: dict[str, Any] = {}
            if generation_type == "image_to_video":
                input_body["img_url"] = resolver_inline_image.resolve(first, "image")
                if resolution_text:
                    parameters["resolution"] = resolution_text
                if seconds is not None:
                    parameters["duration"] = seconds
                if kwargs.get("audio") is not None:
                    parameters["audio"] = bool(kwargs["audio"])
            elif generation_type == "first_last_frame":
                input_body["first_frame_url"] = resolver_inline_image.resolve(first, "image")
                input_body["last_frame_url"] = resolver_inline_image.resolve(last, "image")
                if resolution_text:
                    parameters["resolution"] = resolution_text
            elif generation_type == "multimodal":
                input_body["reference_urls"] = [
                    resolver_url_only.resolve(value, "image") for value in references
                ] + [resolver_url_only.resolve(value, "video") for value in videos]
                parameters["size"] = _size_value(ratio, resolution_text)
                if seconds is not None:
                    parameters["duration"] = seconds
                if kwargs.get("audio") is not None:
                    parameters["audio"] = bool(kwargs["audio"])
            else:
                parameters["size"] = _size_value(ratio, resolution_text)
                if seconds is not None:
                    parameters["duration"] = seconds

            if kwargs.get("prompt_extend") is not None:
                parameters["prompt_extend"] = bool(kwargs["prompt_extend"])
            elif str(kwargs.get("shot_type") or "").lower() == "multi":
                parameters["prompt_extend"] = True
            if kwargs.get("watermark") is not None:
                parameters["watermark"] = bool(kwargs["watermark"])
            if kwargs.get("seed") is not None:
                parameters["seed"] = int(kwargs["seed"])
            if kwargs.get("shot_type"):
                parameters["shot_type"] = str(kwargs["shot_type"])

            body: dict[str, Any] = {"model": model, "input": input_body}
            if parameters:
                body["parameters"] = parameters

            base_url = (os.getenv("DASHSCOPE_VIDEO_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
                "X-DashScope-Async": "enable",
            }

            stage = "create"
            created = requests.post(
                _create_url(base_url, generation_type), headers=headers, json=body, timeout=300
            )
            if created.status_code >= 400:
                return self._fail(
                    f"DashScope video request failed: HTTP {created.status_code}: {_response_error(created)}",
                    stage=stage,
                    model=model,
                )
            result = _as_dict(created.json())
            output = _as_dict(result.get("output"))
            task_id = str(output.get("task_id") or result.get("task_id") or "")
            if not task_id:
                detail = _provider_error(result)
                return self._fail(
                    "DashScope response did not contain a task_id" + (f": {detail}" if detail else ""),
                    stage=stage,
                    model=model,
                )
            status = str(output.get("task_status") or result.get("status") or "").upper()

            stage = "poll"
            poll_interval = max(0.0, float(kwargs.get("poll_interval") if kwargs.get("poll_interval") is not None else 5))
            max_wait = max(1.0, float(kwargs.get("max_wait") if kwargs.get("max_wait") not in (None, "") else 1800))
            started = time.monotonic()
            task = result
            while True:
                if status == "SUCCEEDED":
                    break
                if status in {"FAILED", "CANCELED", "CANCELLED"}:
                    detail = str(
                        _as_dict(task.get("output")).get("message")
                        or task.get("message")
                        or _as_dict(task.get("output")).get("code")
                        or task.get("code")
                        or ""
                    )[:300]
                    return self._fail(
                        f"DashScope task ended with status {status}" + (f": {detail}" if detail else ""),
                        task_id=task_id,
                        stage=stage,
                        model=model,
                    )
                elapsed = time.monotonic() - started
                if elapsed >= max_wait:
                    return self._fail(
                        f"DashScope task timed out after {int(max_wait)}s",
                        task_id=task_id,
                        stage=stage,
                        model=model,
                        resumable=True,
                    )
                if poll_interval:
                    time.sleep(min(poll_interval, max(0.0, max_wait - elapsed)))
                queried = retry_transient(
                    lambda: requests.get(f"{_api_root(base_url)}/tasks/{task_id}", headers=headers, timeout=60)
                )
                if queried.status_code >= 400:
                    return self._fail(
                        f"DashScope task query failed: HTTP {queried.status_code}: {_response_error(queried)}",
                        task_id=task_id,
                        stage="query",
                        model=model,
                    )
                task = _as_dict(queried.json())
                output = _as_dict(task.get("output"))
                status = str(output.get("task_status") or task.get("status") or "").upper()

            video_url = str(output.get("video_url") or task.get("video_url") or "")
            if not video_url:
                return self._fail(
                    "DashScope task completed without a video_url", task_id=task_id, stage="poll", model=model
                )

            stage = "download"
            resolved_dir = resolve_video_output_dir(output_dir, kwargs.get("output_path"), DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(str(kwargs["output_path"])).expanduser()
                if kwargs.get("output_path")
                else Path(resolved_dir) / f"dashscope_wan_{task_id}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            download = retry_transient(lambda: requests.get(video_url, stream=True, timeout=300))
            if download.status_code >= 400:
                return self._fail(
                    f"DashScope video download failed: HTTP {download.status_code}",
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
                "provider": "dashscope",
                "engine": self.engine_key,
                "model": model,
                "task_id": task_id,
                "output_path": str(destination),
                "generation_type": generation_type,
                "aspect_ratio": ratio,
                "duration": seconds,
                "size": parameters.get("size") or parameters.get("resolution"),
            }
        except (ValueError, OSError, requests.RequestException, MediaUploadError) as exc:
            detail = str(exc) if isinstance(exc, (ValueError, MediaUploadError)) else exc.__class__.__name__
            return self._fail(
                f"DashScope video error at {stage}: {detail}",
                stage=stage,
                task_id=task_id,
                resumable=bool(task_id),
            )


__all__ = ["DashScopeVideoGeneratorTool", "DashScopeVideoSchema"]
