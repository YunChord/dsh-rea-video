"""Kling video adapter: new API-Key protocol plus legacy AccessKey/SecretKey JWT.

When ``KLING_API_KEY`` is set the adapter uses the current Kling protocol:
``POST /text-to-video/<model>`` / ``POST /image-to-video/<model>`` with
``Authorization: Bearer <API_KEY>`` and task polling through ``GET /tasks``.
Without it, the legacy ``POST /v1/videos/text2video`` / ``image2video`` JWT
protocol is kept for accounts that still have AccessKey/SecretKey credentials.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
from pathlib import Path
from typing import Any, Optional, Sequence, Type

import requests
from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool
from .output_dir_utils import default_video_output_dir, resolve_video_output_dir
from .transient_http import retry_transient


DEFAULT_BASE_URL = "https://api-beijing.klingai.com"
DEFAULT_MODEL = "kling-3.0"
LEGACY_DEFAULT_MODEL = "kling-v2-6"
ENGINE_KEY = "kling"
DEFAULT_OUTPUT_DIR = default_video_output_dir("kling")
GENERATION_TYPES = ("text_to_video", "image_to_video", "first_last_frame")
_ASPECT_RATIOS = {"16:9", "9:16", "1:1"}


class KlingVideoSchema(BaseModel):
    prompt: str = Field(..., description="Video prompt")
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
    aspect_ratio: str = Field("9:16", description="16:9, 9:16, or 1:1 for text_to_video")
    duration: Optional[int | str] = Field(None, description="Video duration in seconds")
    model: Optional[str] = Field(None, description="Legacy model_name, e.g. kling-v2-1-master")
    negative_prompt: Optional[str] = Field(None, description="Content to avoid")
    mode: Optional[str] = Field(None, description="std or pro (model dependent)")
    cfg_scale: Optional[float] = Field(None, description="Prompt adherence scale")
    callback_url: Optional[str] = Field(None, description="Optional task callback URL")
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


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def encode_jwt(access_key: str, secret_key: str, *, lifetime: int = 1800) -> str:
    """Build the HS256 access token documented by Kling (iss=access key)."""
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {"iss": access_key, "exp": now + int(lifetime), "nbf": now - 5}
    signing_input = (
        _b64url(json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
        + "."
        + _b64url(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    )
    signature = hmac.new(secret_key.encode("utf-8"), signing_input.encode("ascii"), hashlib.sha256).digest()
    return f"{signing_input}.{_b64url(signature)}"


def _image_value(value: str) -> str:
    """Kling accepts an http(s) URL or a plain base64 image body (no data URL prefix)."""
    text = str(value or "").strip()
    if not text:
        raise ValueError("image reference is empty")
    if text.startswith(("http://", "https://")):
        return text
    if text.startswith("data:"):
        _, _, encoded = text.partition(",")
        if not encoded:
            raise ValueError("malformed image data URL")
        return encoded.strip()
    source = Path(text).expanduser()
    if not source.is_file():
        raise FileNotFoundError(f"Image does not exist: {source}")
    return base64.b64encode(source.read_bytes()).decode("ascii")


def _duration_value(duration: Optional[int | str]) -> Optional[str]:
    if duration in (None, ""):
        return None
    text = str(duration).strip().lower().removesuffix("s")
    try:
        value = float(text)
    except ValueError as exc:
        raise ValueError(f"Kling duration must be a number of seconds, got {duration!r}") from exc
    if value <= 0:
        raise ValueError("Kling duration must be positive")
    return str(int(value)) if value.is_integer() else str(value)


def _provider_error(payload: dict[str, Any]) -> str:
    message = payload.get("message") or payload.get("msg") or ""
    code = payload.get("code")
    if code not in (None, "", 0, "0") and str(code) not in str(message):
        return f"code {code}: {str(message)[:250]}"
    return str(message)[:300]


def _video_url(payload: dict[str, Any]) -> str:
    data = _as_dict(payload.get("data"))
    result = _as_dict(data.get("task_result"))
    videos = result.get("videos")
    if isinstance(videos, list) and videos:
        first = videos[0]
        if isinstance(first, dict):
            return str(first.get("url") or first.get("video_url") or "")
        if isinstance(first, str):
            return first
    return str(data.get("video_url") or result.get("video_url") or "")


def _new_api_video_url(task: dict[str, Any]) -> str:
    """Extract the video URL from a new-standard /tasks task record."""
    for output in task.get("outputs") or []:
        if not isinstance(output, dict):
            continue
        if str(output.get("type") or "").lower() == "video":
            url = output.get("url") or output.get("video_url")
            if url:
                return str(url)
    return ""


def _response_error(response: requests.Response) -> str:
    try:
        payload = _as_dict(response.json())
    except ValueError:
        payload = {}
    detail = _provider_error(payload)
    return detail or f"HTTP {response.status_code}"


class KlingVideoGeneratorTool(BaseTool):
    """Generate a Kling video through the legacy JWT-authenticated API."""

    name: str = "Kling video generator"
    description: str = "Generate Kling videos from text or images and download the result locally."
    args_schema: Type[BaseModel] = KlingVideoSchema
    engine_key: str = ENGINE_KEY

    def _fail(self, error: str, **fields: Any) -> dict[str, Any]:
        fields.setdefault("task_id", None)
        return {"success": False, "engine": self.engine_key, "provider": "kling", "error": error, **fields}

    def _run_api_key(
        self,
        api_key: str,
        prompt: str,
        output_dir: str,
        generation_type: str,
        image_path: Optional[str],
        start_image_path: Optional[str],
        end_image_path: Optional[str],
        images: Optional[list[str]],
        image_paths: Optional[list[str]],
        video_paths: Optional[list[str]],
        audio_paths: Optional[list[str]],
        aspect_ratio: str,
        duration: Optional[int | str],
        kwargs: dict[str, Any],
    ) -> dict[str, Any]:
        stage = "validate"
        task_id: Optional[str] = None
        try:
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type == "reference_to_video":
                generation_type = "multimodal"
            if generation_type == "multimodal":
                return self._fail(
                    "Kling new API multimodal/omni mode is not wired in this adapter; "
                    "use text_to_video, image_to_video, or first_last_frame"
                )
            if generation_type not in GENERATION_TYPES:
                return self._fail(
                    "Kling API supports generation_type text_to_video, image_to_video, or first_last_frame"
                )
            if _unique(image_paths) or _unique(video_paths) or _unique(audio_paths):
                return self._fail("Kling new API adapter does not accept reference images, videos, or audios")

            frame_images = _unique(images)
            first = image_path or start_image_path or (frame_images[0] if frame_images else None)
            last = end_image_path or (frame_images[1] if len(frame_images) > 1 else None)
            extra = frame_images[2:]
            prompt_text = str(prompt or "").strip()
            if generation_type == "text_to_video":
                if first or last or extra:
                    return self._fail("text_to_video does not accept media frames")
                if not prompt_text:
                    return self._fail("Kling text_to_video requires a prompt")
            elif generation_type == "image_to_video":
                if not first:
                    return self._fail("image_to_video requires image_path / start_image_path / images[0]")
                if last:
                    return self._fail("image_to_video takes one image; use first_last_frame for both frames")
            else:
                if not (first and last):
                    return self._fail("first_last_frame requires both start_image_path and end_image_path")
            if extra:
                return self._fail("Kling accepts at most two frame images")

            ratio = str(aspect_ratio or "9:16").strip()
            if generation_type == "text_to_video" and ratio not in _ASPECT_RATIOS:
                return self._fail(f"Kling aspect_ratio must be one of {', '.join(sorted(_ASPECT_RATIOS))}")
            seconds = _duration_value(duration)
            model = str(kwargs.get("model") or os.getenv("KLING_VIDEO_MODEL") or DEFAULT_MODEL).strip()
            base_url = (os.getenv("KLING_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
            headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}

            options: dict[str, Any] = {}
            if kwargs.get("callback_url"):
                options["callback_url"] = str(kwargs["callback_url"])
            if kwargs.get("watermark") is not None:
                options["watermark_info"] = {"enabled": bool(kwargs["watermark"])}

            settings: dict[str, Any] = {
                "resolution": str(kwargs.get("resolution") or "720p"),
            }
            if seconds is not None:
                settings["duration"] = int(float(seconds))
            if generation_type == "text_to_video":
                settings["aspect_ratio"] = ratio
                body: dict[str, Any] = {"prompt": prompt_text}
                # New standard uses settings.duration/resolution/aspect_ratio.
                body["settings"] = settings
                if options:
                    body["options"] = options
                endpoint = f"/text-to-video/{model}"
            else:
                contents: list[dict[str, Any]] = []
                if prompt_text:
                    contents.append({"type": "prompt", "text": prompt_text})
                contents.append({"type": "first_frame", "url": _image_value(first)})
                if last:
                    contents.append({"type": "last_frame", "url": _image_value(last)})
                body = {"contents": contents, "settings": settings}
                if options:
                    body["options"] = options
                endpoint = f"/image-to-video/{model}"

            stage = "create"
            created = retry_transient(
                lambda: requests.post(f"{base_url}{endpoint}", headers=headers, json=body, timeout=300)
            )
            if created.status_code >= 400:
                return self._fail(
                    f"Kling video request failed: HTTP {created.status_code}: {_response_error(created)}",
                    stage=stage,
                    model=model,
                )
            result = _as_dict(created.json())
            if str(result.get("code", 0)) not in {"0", ""}:
                return self._fail(f"Kling video request failed: {_provider_error(result)}", stage=stage, model=model)
            data = _as_dict(result.get("data"))
            task_id = str(data.get("id") or data.get("task_id") or "")
            if not task_id:
                return self._fail("Kling response did not contain a task id", stage=stage, model=model)
            status = str(data.get("status") or data.get("task_status") or "submitted").lower()

            stage = "poll"
            poll_interval = max(0.0, float(kwargs.get("poll_interval") if kwargs.get("poll_interval") is not None else 10))
            max_wait = max(1.0, float(kwargs.get("max_wait") if kwargs.get("max_wait") not in (None, "") else 1800))
            started = time.monotonic()
            task_data = data
            while True:
                if status in {"succeed", "succeeded", "success"}:
                    break
                if status in {"failed", "fail", "error"}:
                    message = str(task_data.get("message") or task_data.get("task_status_msg") or "task failed")[:300]
                    return self._fail(f"Kling task failed: {message}", task_id=task_id, stage=stage, model=model)
                elapsed = time.monotonic() - started
                if elapsed >= max_wait:
                    return self._fail(
                        f"Kling task timed out after {int(max_wait)}s",
                        task_id=task_id,
                        stage=stage,
                        model=model,
                        resumable=True,
                    )
                if poll_interval:
                    time.sleep(min(poll_interval, max(0.0, max_wait - elapsed)))
                queried = retry_transient(
                    lambda: requests.get(
                        f"{base_url}/tasks", params={"task_ids": task_id}, headers=headers, timeout=60
                    )
                )
                if queried.status_code >= 400:
                    return self._fail(
                        f"Kling task query failed: HTTP {queried.status_code}: {_response_error(queried)}",
                        task_id=task_id,
                        stage="query",
                        model=model,
                    )
                payload = _as_dict(queried.json())
                if str(payload.get("code", 0)) not in {"0", ""}:
                    return self._fail(
                        f"Kling task query failed: {_provider_error(payload)}",
                        task_id=task_id,
                        stage="query",
                        model=model,
                    )
                records = payload.get("data")
                if isinstance(records, dict):
                    records = [records]
                record = next(
                    (item for item in records or [] if isinstance(item, dict) and str(item.get("id")) == task_id),
                    None,
                )
                if record is None:
                    record = next((item for item in records or [] if isinstance(item, dict)), {})
                task_data = record
                status = str(task_data.get("status") or task_data.get("task_status") or "").lower()
                result = {**payload, "data": task_data}

            video_url = _new_api_video_url(task_data) or _video_url(result)
            if not video_url:
                return self._fail("Kling task completed without a video", task_id=task_id, stage="poll", model=model)

            stage = "download"
            resolved_dir = resolve_video_output_dir(output_dir, kwargs.get("output_path"), DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(str(kwargs["output_path"])).expanduser()
                if kwargs.get("output_path")
                else Path(resolved_dir) / f"kling_{task_id}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            download = retry_transient(lambda: requests.get(video_url, stream=True, timeout=300))
            if download.status_code >= 400:
                return self._fail(
                    f"Kling video download failed: HTTP {download.status_code}",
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
                "provider": "kling",
                "engine": self.engine_key,
                "model": model,
                "task_id": task_id,
                "output_path": str(destination),
                "generation_type": generation_type,
                "aspect_ratio": ratio,
                "duration": seconds,
            }
        except (ValueError, OSError, requests.RequestException) as exc:
            detail = str(exc) if isinstance(exc, ValueError) else exc.__class__.__name__
            return self._fail(
                f"Kling video error at {stage}: {detail}",
                stage=stage,
                task_id=task_id,
                resumable=bool(task_id),
            )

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
            api_key = os.getenv("KLING_API_KEY", "").strip()
            if api_key:
                return self._run_api_key(
                    api_key, prompt, output_dir, generation_type, image_path, start_image_path,
                    end_image_path, images, image_paths, video_paths, audio_paths, aspect_ratio, duration, kwargs,
                )
            access_key = os.getenv("KLING_ACCESS_KEY", "").strip()
            secret_key = os.getenv("KLING_SECRET_KEY", "").strip()
            if not access_key or not secret_key:
                missing = [name for name, value in (("KLING_ACCESS_KEY", access_key), ("KLING_SECRET_KEY", secret_key)) if not value]
                return self._fail("Missing required env var(s): " + ", ".join(missing))
            model = str(kwargs.get("model") or os.getenv("KLING_VIDEO_MODEL") or LEGACY_DEFAULT_MODEL).strip()
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type == "reference_to_video":
                generation_type = "multimodal"
            if generation_type not in GENERATION_TYPES:
                return self._fail(
                    "Kling legacy API supports generation_type text_to_video, image_to_video, or first_last_frame"
                )
            if _unique(image_paths) or _unique(video_paths) or _unique(audio_paths):
                return self._fail("Kling legacy API does not accept reference images, videos, or audios")

            legacy_images = _unique(images)
            first = image_path or start_image_path or (legacy_images[0] if legacy_images else None)
            last = end_image_path or (legacy_images[1] if len(legacy_images) > 1 else None)
            extra = legacy_images[2:]
            prompt_text = str(prompt or "").strip()

            if generation_type == "text_to_video":
                if first or last or extra:
                    return self._fail(
                        "text_to_video does not accept media; use image_to_video or first_last_frame for frames"
                    )
                if not prompt_text:
                    return self._fail("Kling text_to_video requires a prompt")
            elif generation_type == "image_to_video":
                if not first:
                    return self._fail("image_to_video requires image_path / start_image_path / images[0]")
                if last:
                    return self._fail("image_to_video takes one image; use first_last_frame for first and last frames")
            else:
                if not (first and last):
                    return self._fail("first_last_frame requires both start_image_path and end_image_path")
            if extra:
                return self._fail("Kling legacy API accepts at most two frame images")

            ratio = str(aspect_ratio or "9:16").strip()
            if generation_type == "text_to_video" and ratio not in _ASPECT_RATIOS:
                return self._fail(f"Kling aspect_ratio must be one of {', '.join(sorted(_ASPECT_RATIOS))}")
            seconds = _duration_value(duration)
            base_url = (os.getenv("KLING_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
            token = encode_jwt(access_key, secret_key)
            headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}

            body: dict[str, Any] = {"model_name": model}
            if prompt_text:
                body["prompt"] = prompt_text
            if kwargs.get("negative_prompt") not in (None, ""):
                body["negative_prompt"] = str(kwargs["negative_prompt"])
            if kwargs.get("mode"):
                body["mode"] = str(kwargs["mode"])
            if kwargs.get("cfg_scale") is not None:
                body["cfg_scale"] = float(kwargs["cfg_scale"])
            if seconds is not None:
                body["duration"] = seconds
            if kwargs.get("callback_url"):
                body["callback_url"] = str(kwargs["callback_url"])

            task_type = "image2video" if generation_type != "text_to_video" else "text2video"
            if task_type == "text2video":
                body["aspect_ratio"] = ratio
            else:
                body["image"] = _image_value(first)
                if last:
                    body["image_tail"] = _image_value(last)

            stage = "create"
            created = requests.post(f"{base_url}/v1/videos/{task_type}", headers=headers, json=body, timeout=300)
            if created.status_code >= 400:
                return self._fail(
                    f"Kling video request failed: HTTP {created.status_code}: {_response_error(created)}",
                    stage=stage,
                    model=model,
                )
            result = _as_dict(created.json())
            if str(result.get("code", 0)) not in {"0", ""}:
                return self._fail(
                    f"Kling video request failed: {_provider_error(result)}", stage=stage, model=model
                )
            data = _as_dict(result.get("data"))
            task_id = str(data.get("task_id") or "")
            if not task_id:
                return self._fail("Kling response did not contain a task_id", stage=stage, model=model)
            status = str(data.get("task_status") or "submitted").lower()

            stage = "poll"
            poll_interval = max(0.0, float(kwargs.get("poll_interval") if kwargs.get("poll_interval") is not None else 10))
            max_wait = max(1.0, float(kwargs.get("max_wait") if kwargs.get("max_wait") not in (None, "") else 1800))
            started = time.monotonic()
            task_data = data
            while True:
                if status in {"succeed", "succeeded", "success"}:
                    break
                if status in {"failed", "fail", "error"}:
                    message = str(task_data.get("task_status_msg") or "task failed")[:300]
                    return self._fail(
                        f"Kling task failed: {message}", task_id=task_id, stage=stage, model=model
                    )
                elapsed = time.monotonic() - started
                if elapsed >= max_wait:
                    return self._fail(
                        f"Kling task timed out after {int(max_wait)}s",
                        task_id=task_id,
                        stage=stage,
                        model=model,
                        resumable=True,
                    )
                if poll_interval:
                    time.sleep(min(poll_interval, max(0.0, max_wait - elapsed)))
                queried = retry_transient(
                    lambda: requests.get(
                        f"{base_url}/v1/videos/{task_type}/{task_id}", headers=headers, timeout=60
                    )
                )
                if queried.status_code >= 400:
                    return self._fail(
                        f"Kling task query failed: HTTP {queried.status_code}: {_response_error(queried)}",
                        task_id=task_id,
                        stage="query",
                        model=model,
                    )
                payload = _as_dict(queried.json())
                if str(payload.get("code", 0)) not in {"0", ""}:
                    return self._fail(
                        f"Kling task query failed: {_provider_error(payload)}",
                        task_id=task_id,
                        stage="query",
                        model=model,
                    )
                result = payload
                task_data = _as_dict(payload.get("data"))
                status = str(task_data.get("task_status") or "").lower()
                if not task_data.get("task_status") and task_data.get("task_result"):
                    status = "succeed"

            video_url = _video_url(result)
            if not video_url:
                return self._fail(
                    "Kling task completed without a video", task_id=task_id, stage="poll", model=model
                )

            stage = "download"
            resolved_dir = resolve_video_output_dir(output_dir, kwargs.get("output_path"), DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(str(kwargs["output_path"])).expanduser()
                if kwargs.get("output_path")
                else Path(resolved_dir) / f"kling_{task_id}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            download = retry_transient(lambda: requests.get(video_url, stream=True, timeout=300))
            if download.status_code >= 400:
                return self._fail(
                    f"Kling video download failed: HTTP {download.status_code}",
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
                "provider": "kling",
                "engine": self.engine_key,
                "model": model,
                "task_id": task_id,
                "output_path": str(destination),
                "generation_type": generation_type,
                "aspect_ratio": ratio,
                "duration": seconds,
            }
        except (ValueError, OSError, requests.RequestException) as exc:
            detail = str(exc) if isinstance(exc, ValueError) else exc.__class__.__name__
            return self._fail(
                f"Kling video error at {stage}: {detail}",
                stage=stage,
                task_id=task_id,
                resumable=bool(task_id),
            )


__all__ = ["KlingVideoGeneratorTool", "KlingVideoSchema", "encode_jwt"]
