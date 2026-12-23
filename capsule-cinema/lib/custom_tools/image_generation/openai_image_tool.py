"""OpenAI Images API image-generation adapter.

Implements the OpenAI Images protocol (``POST /images/generations`` and
``POST /images/edits``) and stays tolerant of OpenAI-compatible image hosts
such as xAI, Gemini's OpenAI-compatible endpoint, DashScope compatible mode,
SiliconFlow and custom gateways.
"""

from __future__ import annotations

import base64
import binascii
import logging
import mimetypes
import os
import re
from pathlib import Path
from typing import Any, Optional, Sequence
from urllib.parse import urlparse

import requests
from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool

logger = logging.getLogger(__name__)

ENGINE_ID = "openai-images"

DEFAULT_BASE_URL = "https://api.openai.com/v1"
DEFAULT_MODEL = "gpt-image-1"

_ASPECT_RATIO_SIZES = {
    "9:16": "1024x1536",
    "16:9": "1536x1024",
    "1:1": "1024x1024",
    "3:4": "1024x1536",
    "4:3": "1536x1024",
    "2:3": "1024x1536",
    "3:2": "1536x1024",
    "21:9": "1536x1024",
}
_DALLE3_SIZES = {
    "9:16": "1024x1792",
    "16:9": "1792x1024",
    "1:1": "1024x1024",
    "3:4": "1024x1792",
    "4:3": "1792x1024",
    "2:3": "1024x1792",
    "3:2": "1792x1024",
    "21:9": "1792x1024",
}
_SILICONFLOW_HOST_HINTS = ("siliconflow",)
_XAI_HOST_HINTS = ("x.ai",)
_GEMINI_HOST_HINTS = ("generativelanguage.googleapis.com", "aiplatform.googleapis.com")
_DASHSCOPE_HOST_HINTS = ("dashscope", "maas.aliyuncs.com")


class OpenAIImageSchema(BaseModel):
    prompt: str = Field(..., description="Image prompt")
    output_path: str = Field(..., description="Local output image path")
    aspect_ratio: str = Field("9:16", description="Aspect ratio; mapped to a supported size")
    quality: str = Field("high", description="quality/low/medium/high/auto hint")
    size: Optional[str] = Field(None, description="Explicit WIDTHxHEIGHT output size")
    reference_image_path: Optional[str] = Field(None, description="Optional local, data, or HTTPS reference image")
    reference_image_paths: Optional[list[str]] = Field(None, description="Multiple reference images")


def _api_base(base_url: Optional[str]) -> str:
    base = (base_url or DEFAULT_BASE_URL).strip().rstrip("/")
    for suffix in ("/images/generations", "/images/edits", "/images"):
        if base.endswith(suffix):
            base = base[: -len(suffix)]
            break
    parsed = urlparse(base)
    if parsed.netloc.endswith("api.openai.com") and parsed.path in ("", "/"):
        base += "/v1"
    return base


def _compat_profile(base_url: str, model: str) -> str:
    host = urlparse(base_url).netloc.lower()
    model_id = model.lower()
    if any(hint in host for hint in _SILICONFLOW_HOST_HINTS):
        return "siliconflow"
    if any(hint in host for hint in _XAI_HOST_HINTS):
        return "xai"
    if any(hint in host for hint in _GEMINI_HOST_HINTS):
        return "gemini_openai"
    if any(hint in host for hint in _DASHSCOPE_HOST_HINTS):
        return "dashscope"
    if "api.openai.com" in host or model_id.startswith(("gpt-image", "dall-e")):
        return "openai"
    return "generic"


def _normalize_references(
    reference_image_path: Optional[str],
    reference_image_paths: Optional[Sequence[str]],
) -> list[str]:
    references: list[str] = []
    for value in ([reference_image_path] if reference_image_path else []) + list(reference_image_paths or []):
        if value and value not in references:
            references.append(value)
    return references


def _resolve_size(aspect_ratio: str, explicit: Optional[str], model: str) -> str:
    if explicit:
        normalized = str(explicit).strip().lower().replace("*", "x").replace("×", "x")
        if not re.fullmatch(r"[1-9]\d{1,4}x[1-9]\d{1,4}", normalized):
            raise ValueError("size must be WIDTHxHEIGHT, for example 1024x1536")
        return normalized
    model_id = model.lower()
    if model_id.startswith("dall-e-3"):
        return _DALLE3_SIZES.get(aspect_ratio, "1024x1024")
    if model_id.startswith("dall-e-2"):
        return "1024x1024"
    return _ASPECT_RATIO_SIZES.get(aspect_ratio, "1024x1024")


def _resolve_quality(quality: str, model: str) -> Optional[str]:
    value = (quality or "").strip().lower()
    model_id = model.lower()
    if model_id.startswith("gpt-image"):
        if value in {"low", "medium", "high"}:
            return value
        if value in {"standard", "auto", ""}:
            return "auto"
        return None
    if model_id.startswith("dall-e-3"):
        return "hd" if value in {"high", "hd"} else "standard"
    if model_id.startswith("dall-e-2"):
        return "standard"
    return None


def _load_reference(value: str, timeout: float) -> tuple[str, bytes, str]:
    """Return (filename, bytes, mime) for a local path, data URL, or HTTP URL."""
    if value.startswith("data:"):
        header, _, encoded = value.partition(",")
        mime = header[5:].split(";")[0].strip() or "image/png"
        return (f"reference.{mime.split('/')[-1]}", base64.b64decode(encoded), mime)
    if value.startswith(("http://", "https://")):
        response = requests.get(value, timeout=timeout)
        response.raise_for_status()
        mime = (response.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if not mime.startswith("image/"):
            mime = "image/png"
        name = Path(urlparse(value).path).name or "reference.png"
        return (name, response.content, mime)
    source = Path(value).expanduser()
    if not source.is_file():
        raise FileNotFoundError(f"Reference image does not exist: {source}")
    mime = mimetypes.guess_type(source.name)[0] or "image/png"
    return (source.name, source.read_bytes(), mime)


def _data_url(value: str, timeout: float) -> str:
    if value.startswith(("data:", "http://", "https://")):
        return value
    name, content, mime = _load_reference(value, timeout)
    return f"data:{mime};base64,{base64.b64encode(content).decode('ascii')}"


def _decode_b64(value: str) -> bytes:
    payload = value
    if payload.startswith("data:") and "," in payload:
        payload = payload.split(",", 1)[1]
    payload = re.sub(r"\s+", "", payload)
    return base64.b64decode(payload)


def _download_image(url: str, timeout: float) -> bytes:
    response = requests.get(url, timeout=timeout)
    response.raise_for_status()
    return response.content


def _extract_image(payload: Any) -> tuple[Optional[bytes], Optional[str]]:
    if not isinstance(payload, dict):
        return None, None
    records = payload.get("data")
    if records is None:
        records = payload.get("images")
    if records is None:
        records = payload.get("output")
    if isinstance(records, dict):
        records = [records]
    if not isinstance(records, list):
        records = []
    for record in records:
        if not isinstance(record, dict):
            continue
        encoded = record.get("b64_json") or record.get("base64") or record.get("image_base64")
        maybe_image = record.get("image")
        if not encoded and isinstance(maybe_image, str) and maybe_image.startswith("data:"):
            encoded = maybe_image
        elif not encoded and isinstance(maybe_image, str) and maybe_image.startswith(("http://", "https://")):
            return None, maybe_image
        if encoded:
            try:
                return _decode_b64(encoded), None
            except (binascii.Error, ValueError):
                continue
        url = record.get("url") or record.get("image_url")
        if isinstance(url, str) and url.startswith(("http://", "https://")):
            return None, url
    return None, None


def _response_error(response: requests.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        return (response.text or "").strip()[:500]
    if isinstance(payload, dict):
        error = payload.get("error")
        if isinstance(error, dict):
            return str(error.get("message") or error.get("code") or error)
        if isinstance(error, str):
            return error
        for key in ("message", "msg", "detail", "error_msg"):
            value = payload.get(key)
            if value:
                return str(value)
        return str(payload)[:500]
    return str(payload)[:500]


def _build_generation_payload(
    *,
    prompt: str,
    model: str,
    profile: str,
    aspect_ratio: str,
    size: str,
    quality: str,
    n: int,
    response_format: Optional[str],
    output_format: Optional[str],
    references: Sequence[str],
    reference_timeout: float,
    extra: dict[str, Any],
) -> dict[str, Any]:
    payload: dict[str, Any] = {"model": model, "prompt": prompt, "n": n}
    if profile == "siliconflow":
        payload["image_size"] = size
    elif profile == "xai":
        if "imagine" in model.lower():
            payload["aspect_ratio"] = extra.pop("aspect_ratio", None) or aspect_ratio
            resolved_quality = _resolve_quality(quality, model)
            if resolved_quality:
                payload["quality"] = resolved_quality
    elif profile == "openai" or profile in ("generic", "gemini_openai", "dashscope"):
        payload["size"] = size
    if profile == "openai":
        resolved_quality = _resolve_quality(quality, model)
        if resolved_quality:
            payload["quality"] = resolved_quality
        if output_format and model.lower().startswith("gpt-image"):
            payload["output_format"] = output_format
    if profile == "dashscope" and references:
        images = [_data_url(reference, reference_timeout) for reference in references]
        payload["image"] = images[0] if len(images) == 1 else images
    if response_format:
        payload["response_format"] = response_format
    for key, value in extra.items():
        if value is not None:
            payload[key] = value
    return payload


class OpenAIImageGeneratorTool(BaseTool):
    name: str = "OpenAI Images image generator"
    description: str = "Generate or edit an image through the OpenAI Images API or a compatible endpoint."
    args_schema: type[BaseModel] = OpenAIImageSchema

    def _run(
        self,
        prompt: str,
        output_path: str,
        aspect_ratio: str = "9:16",
        quality: str = "high",
        reference_image_path: Optional[str] = None,
        reference_image_paths: Optional[Sequence[str]] = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        api_key = os.getenv("OPENAI_IMAGE_API_KEY")
        if not api_key:
            return {"success": False, "error": "Missing required env var: OPENAI_IMAGE_API_KEY"}
        if not str(prompt or "").strip():
            return {"success": False, "error": "prompt must not be empty"}

        model = os.getenv("OPENAI_IMAGE_MODEL") or DEFAULT_MODEL
        base_url = _api_base(os.getenv("OPENAI_IMAGE_BASE_URL"))
        size = kwargs.pop("size", None)
        output_format = kwargs.pop("output_format", None)
        response_format = kwargs.pop("response_format", None)
        try:
            n = int(kwargs.pop("n", 1) or 1)
        except (TypeError, ValueError):
            n = 1
        timeout = float(kwargs.pop("timeout", 300))
        download_timeout = float(kwargs.pop("download_timeout", timeout))
        reference_timeout = float(kwargs.pop("reference_timeout", 120))
        extra = {key: value for key, value in kwargs.items() if value is not None}

        try:
            references = _normalize_references(reference_image_path, reference_image_paths)
            profile = _compat_profile(base_url, model)
            resolved_size = _resolve_size(aspect_ratio, size, model)
            headers = {"Authorization": f"Bearer {api_key}"}
            endpoint = f"{base_url}/images/generations"
            files: Optional[list[tuple[str, tuple[str, bytes, str]]]] = None

            if references and profile != "dashscope":
                endpoint = f"{base_url}/images/edits"
                files = []
                for reference in references:
                    filename, content, mime = _load_reference(reference, reference_timeout)
                    files.append(("image[]", (filename, content, mime)))
                form: dict[str, Any] = {"model": model, "prompt": prompt, "n": str(n)}
                if profile != "xai":
                    form["size"] = resolved_size
                else:
                    if "imagine" in model.lower():
                        form["aspect_ratio"] = aspect_ratio
                if profile == "openai":
                    resolved_quality = _resolve_quality(quality, model)
                    if resolved_quality:
                        form["quality"] = resolved_quality
                    if output_format and model.lower().startswith("gpt-image"):
                        form["output_format"] = output_format
                if response_format:
                    form["response_format"] = response_format
                for key, value in extra.items():
                    if isinstance(value, (str, int, float, bool)):
                        form[key] = str(value)
                logger.info("[openai-images] editing with %d reference image(s) via %s", len(references), endpoint)
                response = requests.post(endpoint, headers=headers, data=form, files=files, timeout=timeout)
                if response.status_code in (400, 422) and profile != "openai":
                    minimal = {"model": model, "prompt": prompt, "n": str(n)}
                    logger.info("[openai-images] retrying edit with minimal fields after HTTP %s", response.status_code)
                    response = requests.post(endpoint, headers=headers, data=minimal, files=files, timeout=timeout)
            else:
                payload = _build_generation_payload(
                    prompt=prompt,
                    model=model,
                    profile=profile,
                    aspect_ratio=aspect_ratio,
                    size=resolved_size,
                    quality=quality,
                    n=n,
                    response_format=response_format,
                    output_format=output_format,
                    references=references,
                    reference_timeout=reference_timeout,
                    extra=extra,
                )
                logger.info(
                    "[openai-images] generating via %s (model=%s, profile=%s, references=%d)",
                    endpoint,
                    model,
                    profile,
                    len(references),
                )
                response = requests.post(
                    endpoint,
                    headers={**headers, "Content-Type": "application/json"},
                    json=payload,
                    timeout=timeout,
                )
                if response.status_code in (400, 422) and profile != "openai":
                    minimal_keys = ("model", "prompt", "n", "image_size", "aspect_ratio", "image")
                    minimal = {key: value for key, value in payload.items() if key in minimal_keys}
                    if minimal != payload:
                        logger.info(
                            "[openai-images] retrying generation with minimal fields after HTTP %s",
                            response.status_code,
                        )
                        response = requests.post(
                            endpoint,
                            headers={**headers, "Content-Type": "application/json"},
                            json=minimal,
                            timeout=timeout,
                        )

            if response.status_code >= 400:
                message = _response_error(response)
                logger.warning("[openai-images] request failed: HTTP %s: %s", response.status_code, message)
                return {
                    "success": False,
                    "error": f"OpenAI image request failed: HTTP {response.status_code}: {message}",
                    "status_code": response.status_code,
                }
            try:
                result = response.json()
            except ValueError:
                return {"success": False, "error": "OpenAI image response was not valid JSON"}

            image_bytes, image_url = _extract_image(result)
            if image_bytes is None and image_url:
                image_bytes = _download_image(image_url, download_timeout)
            if not image_bytes:
                return {"success": False, "error": "OpenAI image response did not contain an image"}

            destination = Path(output_path).expanduser()
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(image_bytes)
            logger.info("[openai-images] saved image to %s", destination)
            return {
                "success": True,
                "provider": "openai_images",
                "model": model,
                "output_path": str(destination),
                "aspect_ratio": aspect_ratio,
                "size": resolved_size,
                "image_url": image_url,
            }
        except (requests.RequestException, OSError, ValueError, binascii.Error) as exc:
            logger.warning("[openai-images] error: %s", exc)
            return {"success": False, "error": f"OpenAI image error: {exc}"}
        except Exception as exc:  # noqa: BLE001
            logger.exception("[openai-images] unexpected error")
            return {"success": False, "error": f"OpenAI image error: {exc.__class__.__name__}: {exc}"}
