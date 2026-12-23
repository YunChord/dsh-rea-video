"""Google Gemini API Veo adapter (``:predictLongRunning``).

Start ``POST /v1beta/models/{model}:predictLongRunning`` with an ``instances``
array (``prompt``, ``image``, ``lastFrame``, ``referenceImages``) and
``parameters`` (``aspectRatio``, ``durationSeconds``, ``resolution`` ...).  Poll
the returned long-running operation and download its generated video.

The Gemini API docs checked in December 2026 mark the Veo 3.1 preview models in
the Gemini API as shut down on 2026-10-22 and point at Gemini Omni Flash / the
Gemini Enterprise Agent Platform as replacements.  The default model is kept as
requested; override ``GEMINI_VIDEO_MODEL`` to use a GA/equivalent model that
implements the same ``predictLongRunning`` protocol.
"""

from __future__ import annotations

import base64
import os
import re
import time
from pathlib import Path
from typing import Any, Optional, Sequence, Type

import requests
from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool
from .output_dir_utils import default_video_output_dir, resolve_video_output_dir
from .reference_media import data_url, is_inline, local_path
from .transient_http import retry_transient


DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com"
DEFAULT_MODEL = "veo-3.1-fast-generate-001"
ENGINE_KEY = "gemini-veo"
DEFAULT_OUTPUT_DIR = default_video_output_dir("gemini_veo")
GENERATION_TYPES = ("text_to_video", "image_to_video", "first_last_frame", "multimodal")
_IMAGE_MIMES = {"image/jpeg", "image/png", "image/webp"}
_ASPECT_RATIOS = {"16:9", "9:16"}


class GeminiVeoVideoSchema(BaseModel):
    prompt: str = Field(..., description="Video prompt")
    generation_type: str = Field(
        "text_to_video", description="text_to_video, image_to_video, first_last_frame, or multimodal (reference images)"
    )
    output_dir: str = Field(DEFAULT_OUTPUT_DIR, description="Local output directory")
    output_path: Optional[str] = Field(None, description="Exact local output path")
    image_path: Optional[str] = Field(None, description="Initial image for image_to_video")
    start_image_path: Optional[str] = Field(None, description="First frame for first_last_frame")
    end_image_path: Optional[str] = Field(None, description="Last frame for first_last_frame")
    images: Optional[list[str]] = Field(None, description="[first, last] frames or reference images")
    image_paths: Optional[list[str]] = Field(None, description="Reference images for multimodal")
    video_paths: Optional[list[str]] = Field(None, description="Unsupported video references")
    audio_paths: Optional[list[str]] = Field(None, description="Unsupported audio references")
    aspect_ratio: str = Field("9:16", description="16:9 or 9:16")
    duration: Optional[int | str] = Field(None, description="4, 6, or 8 seconds (provider dependent)")
    resolution: Optional[str] = Field(None, description="720p, 1080p, or 4k (provider dependent)")
    model: Optional[str] = Field(None, description="Veo model id")
    reference_type: str = Field("asset", description="referenceImages referenceType (asset or style)")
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


def _api_base(value: str) -> str:
    base = value.rstrip("/")
    return base if base.endswith("/v1beta") else f"{base}/v1beta"


def _inline_image(value: str, *, timeout: int = 120) -> dict[str, Any]:
    """Return a Gemini ``inlineData`` image part for a URL, data URL, or local file."""
    text = str(value or "").strip()
    if not text:
        raise ValueError("image reference is empty")
    if text.startswith(("http://", "https://")):
        response = requests.get(text, timeout=timeout)
        response.raise_for_status()
        mime = (response.headers.get("Content-Type") or "image/png").split(";")[0].strip() or "image/png"
        payload = response.content
    else:
        encoded = text if is_inline(text) else data_url(local_path(text))
        header, _, body = encoded[5:].partition(";base64,")
        mime = header.split(";")[0] or "image/png"
        try:
            payload = base64.b64decode(body, validate=True)
        except Exception as exc:  # noqa: BLE001 - malformed data URL
            raise ValueError("image reference is not valid base64") from exc
    if mime not in _IMAGE_MIMES:
        raise ValueError(f"Veo image input must be JPEG, PNG, or WebP (got {mime})")
    if not payload:
        raise ValueError("image reference is empty")
    return {"inlineData": {"mimeType": mime, "data": base64.b64encode(payload).decode("ascii")}}


def _first_media(item: Any) -> tuple[str, str]:
    """Return (uri, base64-data) from one generated sample."""
    if isinstance(item, str):
        return item, ""
    if not isinstance(item, dict):
        return "", ""
    video = item.get("video")
    if isinstance(video, str):
        return video, ""
    if isinstance(video, dict):
        uri = video.get("uri") or video.get("url") or ""
        data = (
            video.get("bytesBase64Encoded")
            or video.get("videoBytes")
            or video.get("base64")
            or video.get("data")
            or ""
        )
        if uri or data:
            return str(uri), str(data)
    uri = item.get("uri") or item.get("url") or item.get("videoUri") or ""
    data = item.get("bytesBase64Encoded") or item.get("videoBytes") or ""
    return str(uri), str(data)


def extract_generated_video(result: dict[str, Any]) -> tuple[str, str]:
    """Find the generated video in the operation response, tolerating response shapes."""
    response = _as_dict(result.get("response"))
    containers: list[Any] = []
    generated = _as_dict(response.get("generateVideoResponse"))
    for key in ("generatedSamples", "generatedVideos", "videos", "predictions"):
        containers.append(generated.get(key))
        containers.append(response.get(key))
        containers.append(result.get(key))
    for key in ("generatedSamples", "generatedVideos", "videos"):
        containers.append(_as_dict(result.get("generateVideoResponse")).get(key))
    for container in containers:
        items = container if isinstance(container, list) else [container]
        for item in items:
            uri, data = _first_media(item)
            if uri or data:
                return uri, data
    return "", ""


def _safe_name(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]+", "_", value).strip("_") or "video"


class GeminiVeoVideoGeneratorTool(BaseTool):
    """Generate a Veo video through the Gemini API long-running operation protocol."""

    name: str = "Google Veo video generator"
    description: str = "Generate Veo videos through the Gemini API and download the result locally."
    args_schema: Type[BaseModel] = GeminiVeoVideoSchema
    engine_key: str = ENGINE_KEY

    def _fail(self, error: str, **fields: Any) -> dict[str, Any]:
        fields.setdefault("task_id", None)
        return {"success": False, "engine": self.engine_key, "provider": "gemini", "error": error, **fields}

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
            api_key = os.getenv("GEMINI_VIDEO_API_KEY", "").strip()
            if not api_key:
                return self._fail("Missing required env var: GEMINI_VIDEO_API_KEY")
            model = str(kwargs.get("model") or os.getenv("GEMINI_VIDEO_MODEL") or DEFAULT_MODEL).strip()
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type == "reference_to_video":
                generation_type = "multimodal"
            if generation_type not in GENERATION_TYPES:
                return self._fail(
                    "Gemini Veo supports generation_type text_to_video, image_to_video, first_last_frame, or multimodal"
                )
            if _unique(video_paths) or _unique(audio_paths):
                return self._fail("Gemini Veo does not accept reference videos or audios through this adapter")

            legacy_images = _unique(images)
            references = _unique(image_paths)
            first = image_path or start_image_path or (legacy_images[0] if legacy_images else None)
            last = end_image_path or (legacy_images[1] if len(legacy_images) > 1 else None)
            extra = _unique(legacy_images[2:])
            prompt_text = str(prompt or "").strip()

            if generation_type == "text_to_video":
                if first or last or references or extra:
                    return self._fail(
                        "text_to_video does not accept media; use image_to_video, first_last_frame, or multimodal"
                    )
            elif generation_type == "image_to_video":
                if not first:
                    return self._fail("image_to_video requires image_path / start_image_path / images[0]")
                if last:
                    return self._fail("image_to_video takes one image; use first_last_frame for two frames")
                references = _unique(references + extra)
            elif generation_type == "first_last_frame":
                if not (first and last):
                    return self._fail("first_last_frame requires both start_image_path and end_image_path")
                if references or extra:
                    return self._fail("first_last_frame accepts exactly two frames and no reference images")
            elif generation_type == "multimodal":
                refs = _unique(([first] if first else []) + references + legacy_images)
                if not refs:
                    return self._fail("multimodal requires at least one reference image")
                if last:
                    return self._fail("multimodal reference images do not use a last frame")
                first, references = None, refs
            if generation_type == "text_to_video" and not prompt_text:
                return self._fail("Gemini Veo text_to_video requires a prompt")
            if generation_type == "multimodal" and not prompt_text:
                return self._fail("Gemini Veo reference-image generation requires a prompt")

            ratio = str(aspect_ratio or "9:16").strip()
            if ratio not in _ASPECT_RATIOS:
                return self._fail(f"Gemini Veo aspect_ratio must be one of {', '.join(sorted(_ASPECT_RATIOS))}")
            parameters: dict[str, Any] = {"aspectRatio": ratio}
            if duration not in (None, ""):
                text = str(duration).strip().lower().removesuffix("s")
                try:
                    seconds = int(float(text))
                except ValueError as exc:
                    raise ValueError(f"Veo duration must be a number of seconds, got {duration!r}") from exc
                if seconds <= 0:
                    raise ValueError("Veo duration must be positive")
                parameters["durationSeconds"] = str(seconds)
            for name, key in (("resolution", "resolution"), ("negative_prompt", "negativePrompt"), ("seed", "seed")):
                value = kwargs.get(name)
                if value not in (None, ""):
                    parameters[key] = value
            if kwargs.get("person_generation"):
                parameters["personGeneration"] = str(kwargs["person_generation"])

            instance: dict[str, Any] = {}
            if prompt_text:
                instance["prompt"] = prompt_text
            reference_images: list[str] = []
            if generation_type == "image_to_video":
                instance["image"] = _inline_image(first)
                reference_images = references
            elif generation_type == "first_last_frame":
                instance["image"] = _inline_image(first)
                instance["lastFrame"] = _inline_image(last)
            elif generation_type == "multimodal":
                reference_images = references
            if reference_images:
                reference_type = str(kwargs.get("reference_type") or "asset")
                instance["referenceImages"] = [
                    {"image": _inline_image(value), "referenceType": reference_type} for value in reference_images
                ]

            base_url = _api_base(os.getenv("GEMINI_VIDEO_BASE_URL") or DEFAULT_BASE_URL)
            headers = {"x-goog-api-key": api_key, "Content-Type": "application/json"}
            payload = {"instances": [instance], "parameters": parameters}

            stage = "create"
            created = requests.post(
                f"{base_url}/models/{model}:predictLongRunning", headers=headers, json=payload, timeout=300
            )
            if created.status_code >= 400:
                detail = _response_error(created)
                suffix = f": {detail}" if detail else ""
                return self._fail(
                    f"Gemini Veo request failed: HTTP {created.status_code}{suffix}", stage=stage, model=model
                )
            result = _as_dict(created.json())
            task_id = str(result.get("name") or "")
            if not task_id:
                detail = _response_error(created)
                return self._fail(
                    "Gemini Veo response did not contain an operation name"
                    + (f": {detail}" if detail else ""),
                    stage=stage,
                    model=model,
                )

            stage = "poll"
            poll_interval = max(0.0, float(kwargs.get("poll_interval") if kwargs.get("poll_interval") is not None else 10))
            max_wait = max(1.0, float(kwargs.get("max_wait") if kwargs.get("max_wait") not in (None, "") else 1800))
            started = time.monotonic()
            operation = result
            while True:
                if operation.get("done") is True:
                    break
                if operation.get("error"):
                    detail = _provider_error(operation.get("error"))
                    return self._fail(
                        "Gemini Veo operation failed" + (f": {detail}" if detail else ""),
                        task_id=task_id,
                        stage=stage,
                        model=model,
                    )
                elapsed = time.monotonic() - started
                if elapsed >= max_wait:
                    return self._fail(
                        f"Gemini Veo operation timed out after {int(max_wait)}s",
                        task_id=task_id,
                        stage=stage,
                        model=model,
                        resumable=True,
                    )
                if poll_interval:
                    time.sleep(min(poll_interval, max(0.0, max_wait - elapsed)))
                queried = retry_transient(
                    lambda: requests.get(f"{base_url}/{task_id.lstrip('/')}", headers=headers, timeout=60)
                )
                if queried.status_code >= 400:
                    detail = _response_error(queried)
                    suffix = f": {detail}" if detail else ""
                    return self._fail(
                        f"Gemini Veo operation query failed: HTTP {queried.status_code}{suffix}",
                        task_id=task_id,
                        stage="query",
                        model=model,
                    )
                operation = _as_dict(queried.json())
                if operation.get("name"):
                    task_id = str(operation["name"])

            uri, inline = extract_generated_video(operation)
            if operation.get("error"):
                detail = _provider_error(operation.get("error"))
                return self._fail(
                    "Gemini Veo operation failed" + (f": {detail}" if detail else ""),
                    task_id=task_id,
                    stage=stage,
                    model=model,
                )
            if not uri and not inline:
                return self._fail(
                    "Gemini Veo operation completed without a video", task_id=task_id, stage=stage, model=model
                )

            stage = "download"
            resolved_dir = resolve_video_output_dir(output_dir, kwargs.get("output_path"), DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(str(kwargs["output_path"])).expanduser()
                if kwargs.get("output_path")
                else Path(resolved_dir) / f"gemini_veo_{_safe_name(task_id.split('/')[-1])}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            if uri:
                download = retry_transient(
                    lambda: requests.get(
                        uri, headers={"x-goog-api-key": api_key}, stream=True, allow_redirects=True, timeout=300
                    )
                )
                if download.status_code >= 400:
                    return self._fail(
                        f"Gemini Veo video download failed: HTTP {download.status_code}",
                        task_id=task_id,
                        stage=stage,
                        model=model,
                    )
                with destination.open("wb") as handle:
                    for chunk in download.iter_content(chunk_size=1024 * 1024):
                        if chunk:
                            handle.write(chunk)
            else:
                try:
                    payload_bytes = base64.b64decode(inline.split(",")[-1], validate=True)
                except Exception as exc:  # noqa: BLE001 - malformed inline payload
                    raise ValueError("Gemini Veo returned an invalid base64 video") from exc
                destination.write_bytes(payload_bytes)
            return {
                "success": True,
                "provider": "gemini",
                "engine": self.engine_key,
                "model": model,
                "task_id": task_id,
                "output_path": str(destination),
                "generation_type": generation_type,
                "aspect_ratio": ratio,
                "duration": parameters.get("durationSeconds"),
            }
        except (ValueError, OSError, requests.RequestException) as exc:
            detail = str(exc) if isinstance(exc, ValueError) else exc.__class__.__name__
            return self._fail(
                f"Gemini Veo video error at {stage}: {detail}",
                stage=stage,
                task_id=task_id,
                resumable=bool(task_id),
            )


def _provider_error(error: Any) -> str:
    if isinstance(error, dict):
        message = error.get("message") or error.get("status") or error.get("code")
    else:
        message = error
    return str(message or "").strip()[:300]


def _response_error(response: requests.Response) -> str:
    try:
        payload = _as_dict(response.json())
    except ValueError:
        payload = {}
    error = payload.get("error")
    if error is not None:
        return _provider_error(error)
    return str(payload.get("message") or payload.get("detail") or "").strip()[:300]


__all__ = ["GeminiVeoVideoGeneratorTool", "GeminiVeoVideoSchema", "extract_generated_video"]
