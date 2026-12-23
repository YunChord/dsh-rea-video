"""fal.ai queue API adapter.

Uses the installed ``fal_client`` (lazy import) for the queue lifecycle:
``submit`` -> ``status`` -> ``result`` -> HTTP download.  Local reference files
are uploaded with ``fal_client.upload_file``; HTTP URLs and data URLs are passed
through.

The default endpoint is a current Kling Video V3 text-to-video model; the
adapter swaps a trailing ``/text-to-video`` for ``/image-to-video`` (and back)
when image inputs are supplied, so set ``FAL_VIDEO_MODEL`` to any fal video
endpoint following that naming convention, or pass ``model`` per call.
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
from .transient_http import retry_transient


DEFAULT_MODEL = "fal-ai/kling-video/v3/pro/text-to-video"
ENGINE_KEY = "fal-video"
DEFAULT_OUTPUT_DIR = default_video_output_dir("fal")
GENERATION_TYPES = ("text_to_video", "image_to_video", "first_last_frame", "multimodal")
_VIDEO_SUFFIXES = (".mp4", ".webm", ".mov", ".m4v", ".mkv")


class FalVideoSchema(BaseModel):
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
    image_paths: Optional[list[str]] = Field(None, description="Reference images")
    video_paths: Optional[list[str]] = Field(None, description="Reference videos")
    audio_paths: Optional[list[str]] = Field(None, description="Reference audios")
    aspect_ratio: str = Field("9:16", description="Aspect ratio supported by the endpoint")
    duration: Optional[int | str] = Field(None, description="Duration in seconds")
    model: Optional[str] = Field(None, description="fal endpoint id, e.g. fal-ai/kling-video/v3/pro/text-to-video")
    negative_prompt: Optional[str] = Field(None, description="Content to avoid where supported")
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


def _import_fal_client() -> Any:
    try:
        import fal_client  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError("fal_client is not installed; install the fal-client package") from exc
    return fal_client


def _endpoint_for(model: str, generation_type: str) -> str:
    endpoint = model.strip().strip("/")
    wants_text = generation_type == "text_to_video"
    if wants_text and endpoint.endswith("/image-to-video"):
        return endpoint[: -len("/image-to-video")] + "/text-to-video"
    if not wants_text and endpoint.endswith("/text-to-video"):
        return endpoint[: -len("/text-to-video")] + "/image-to-video"
    return endpoint


def _duration_value(duration: Optional[int | str], endpoint: str) -> Optional[int | str]:
    if duration in (None, ""):
        return None
    text = str(duration).strip().lower().removesuffix("s")
    try:
        value = float(text)
    except ValueError as exc:
        raise ValueError(f"fal duration must be a number of seconds, got {duration!r}") from exc
    if value <= 0:
        raise ValueError("fal duration must be positive")
    # Kling endpoints on fal declare duration as a string enum.
    if "kling-video" in endpoint:
        return str(int(value)) if value.is_integer() else str(value)
    return int(value) if value.is_integer() else value


def _media_url(value: str, fal_client: Any, uploaded: dict[str, str]) -> str:
    text = str(value or "").strip()
    if not text:
        raise ValueError("media reference is empty")
    if text.startswith(("http://", "https://", "data:")):
        return text
    source = Path(text).expanduser()
    if not source.is_file():
        raise FileNotFoundError(f"Reference media does not exist: {source}")
    key = str(source.resolve())
    if key not in uploaded:
        uploaded[key] = str(fal_client.upload_file(source))
    return uploaded[key]


def _status_name(status: Any, fal_client: Any) -> str:
    if isinstance(status, dict):
        return str(status.get("status") or "").upper()
    if hasattr(fal_client, "Completed") and isinstance(status, fal_client.Completed):
        return "COMPLETED"
    name = type(status).__name__
    known = {"Queued": "IN_QUEUE", "InProgress": "IN_PROGRESS", "Completed": "COMPLETED"}
    if name in known:
        return known[name]
    return str(getattr(status, "status", "") or "").upper()


def _status_error(status: Any) -> str:
    if isinstance(status, dict):
        error = status.get("error")
    else:
        error = getattr(status, "error", None)
    return str(error or "").strip()[:300]


def _find_video_url(value: Any, depth: int = 0) -> str:
    if depth > 6:
        return ""
    if isinstance(value, str):
        lowered = value.lower()
        if value.startswith(("http://", "https://")) and (
            lowered.split("?")[0].endswith(_VIDEO_SUFFIXES) or "video" in lowered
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
        for key in ("video", "video_url", "videos", "output", "result", "data", "url", "file"):
            if key in value:
                found = _find_video_url(value[key], depth + 1)
                if found:
                    return found
        for item in value.values():
            found = _find_video_url(item, depth + 1)
            if found:
                return found
    return ""


class FalVideoGeneratorTool(BaseTool):
    """Generate a video with any fal.ai queue endpoint."""

    name: str = "fal.ai video generator"
    description: str = "Submit a fal.ai video queue request, poll it, and download the result locally."
    args_schema: Type[BaseModel] = FalVideoSchema
    engine_key: str = ENGINE_KEY

    def _fail(self, error: str, **fields: Any) -> dict[str, Any]:
        fields.setdefault("task_id", None)
        return {"success": False, "engine": self.engine_key, "provider": "fal", "error": error, **fields}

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
            api_key = (os.getenv("FAL_API_KEY") or os.getenv("FAL_KEY") or "").strip()
            if not api_key:
                return self._fail("Missing required env var: FAL_API_KEY")
            if not os.getenv("FAL_KEY"):
                # fal_client authenticates from FAL_KEY; expose the configured key for it.
                os.environ["FAL_KEY"] = api_key
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type in {"reference_to_video", "reference2video"}:
                generation_type = "multimodal"
            if generation_type not in GENERATION_TYPES:
                return self._fail(
                    "fal adapter supports generation_type text_to_video, image_to_video, first_last_frame, or multimodal"
                )
            configured_model = str(kwargs.get("model") or os.getenv("FAL_VIDEO_MODEL") or DEFAULT_MODEL).strip()
            endpoint = _endpoint_for(configured_model, generation_type)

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
                    return self._fail("fal text_to_video requires a prompt")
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

            seconds = _duration_value(duration, endpoint)
            aspect = str(aspect_ratio or "9:16").strip()
            payload: dict[str, Any] = {}
            if prompt_text:
                payload["prompt"] = prompt_text
            if generation_type in {"text_to_video", "multimodal"}:
                payload["aspect_ratio"] = aspect
            if seconds is not None:
                payload["duration"] = seconds
            if kwargs.get("negative_prompt") not in (None, ""):
                payload["negative_prompt"] = str(kwargs["negative_prompt"])
            if kwargs.get("seed") is not None:
                payload["seed"] = int(kwargs["seed"])

            fal_client = _import_fal_client()
            uploaded: dict[str, str] = {}
            if generation_type == "image_to_video":
                payload["image_url"] = _media_url(first, fal_client, uploaded)
                extra_images = references + extra
                if extra_images:
                    payload["image_urls"] = [_media_url(value, fal_client, uploaded) for value in extra_images]
            elif generation_type == "first_last_frame":
                payload["start_image_url"] = _media_url(first, fal_client, uploaded)
                payload["end_image_url"] = _media_url(last, fal_client, uploaded)
            elif generation_type == "multimodal":
                if references:
                    payload["image_urls"] = [_media_url(value, fal_client, uploaded) for value in references]
                if videos:
                    payload["video_urls"] = [_media_url(value, fal_client, uploaded) for value in videos]
                if audios:
                    payload["audio_urls"] = [_media_url(value, fal_client, uploaded) for value in audios]

            stage = "submit"
            handler = fal_client.submit(endpoint, arguments=payload)
            if isinstance(handler, dict):
                task_id = str(handler.get("request_id") or "")
            else:
                task_id = str(getattr(handler, "request_id", "") or "")
            if not task_id:
                return self._fail("fal submit response did not contain a request_id", stage=stage, model=endpoint)

            stage = "poll"
            poll_interval = max(0.0, float(kwargs.get("poll_interval") if kwargs.get("poll_interval") is not None else 5))
            max_wait = max(1.0, float(kwargs.get("max_wait") if kwargs.get("max_wait") not in (None, "") else 1800))
            started = time.monotonic()
            while True:
                status = fal_client.status(endpoint, task_id)
                name = _status_name(status, fal_client)
                if name == "COMPLETED":
                    error = _status_error(status)
                    if error:
                        return self._fail(
                            f"fal request failed: {error}", task_id=task_id, stage=stage, model=endpoint
                        )
                    break
                if name in {"FAILED", "ERROR", "CANCELLED", "CANCELED"}:
                    error = _status_error(status)
                    return self._fail(
                        f"fal request ended with status {name}" + (f": {error}" if error else ""),
                        task_id=task_id,
                        stage=stage,
                        model=endpoint,
                    )
                elapsed = time.monotonic() - started
                if elapsed >= max_wait:
                    return self._fail(
                        f"fal request timed out after {int(max_wait)}s",
                        task_id=task_id,
                        stage=stage,
                        model=endpoint,
                        resumable=True,
                    )
                if poll_interval:
                    time.sleep(min(poll_interval, max(0.0, max_wait - elapsed)))

            stage = "result"
            result = fal_client.result(endpoint, task_id)
            video_url = _find_video_url(result)
            if not video_url:
                detail = ""
                if isinstance(result, dict) and result.get("error"):
                    detail = f": {str(result['error'])[:300]}"
                return self._fail(
                    "fal result did not contain a video URL" + detail,
                    task_id=task_id,
                    stage=stage,
                    model=endpoint,
                )

            stage = "download"
            resolved_dir = resolve_video_output_dir(output_dir, kwargs.get("output_path"), DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(str(kwargs["output_path"])).expanduser()
                if kwargs.get("output_path")
                else Path(resolved_dir) / f"fal_{task_id}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            download = retry_transient(lambda: requests.get(video_url, stream=True, timeout=300))
            if download.status_code >= 400:
                return self._fail(
                    f"fal video download failed: HTTP {download.status_code}",
                    task_id=task_id,
                    stage=stage,
                    model=endpoint,
                )
            with destination.open("wb") as handle:
                for chunk in download.iter_content(chunk_size=1024 * 1024):
                    if chunk:
                        handle.write(chunk)
            return {
                "success": True,
                "provider": "fal",
                "engine": self.engine_key,
                "model": endpoint,
                "task_id": task_id,
                "output_path": str(destination),
                "generation_type": generation_type,
                "aspect_ratio": aspect,
                "duration": seconds,
            }
        except Exception as exc:  # noqa: BLE001 - fal_client raises its own exception hierarchy
            detail = (
                str(exc)
                if isinstance(exc, (ValueError, OSError, RuntimeError))
                else exc.__class__.__name__
            )
            return self._fail(
                f"fal video error at {stage}: {detail}",
                stage=stage,
                task_id=task_id,
                resumable=bool(task_id),
            )


__all__ = ["FalVideoGeneratorTool", "FalVideoSchema"]
