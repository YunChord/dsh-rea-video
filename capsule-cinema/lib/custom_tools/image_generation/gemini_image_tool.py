"""Google Gemini native image-generation adapter (generateContent).

Supports text-to-image and inline reference images with the Gemini image
models (for example ``gemini-2.5-flash-image``).
"""

from __future__ import annotations

import base64
import binascii
import logging
import mimetypes
import math
import os
import re
from pathlib import Path
from typing import Any, Optional, Sequence
from urllib.parse import urlparse

import requests
from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool

logger = logging.getLogger(__name__)

ENGINE_ID = "gemini-image"

DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com"
DEFAULT_MODEL = "gemini-2.5-flash-image"

# Aspect ratios accepted by the Gemini image models.
_SUPPORTED_ASPECT_RATIOS = ("1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9")


class GeminiImageSchema(BaseModel):
    prompt: str = Field(..., description="Image prompt / edit instruction")
    output_path: str = Field(..., description="Local output image path")
    aspect_ratio: str = Field("9:16", description="Output aspect ratio such as 9:16 or 16:9")
    quality: str = Field("high", description="Compatibility-only quality hint")
    image_size: Optional[str] = Field(None, description="Optional image size hint such as 1K or 2K")
    reference_image_path: Optional[str] = Field(None, description="Optional local, data, or HTTPS reference image")
    reference_image_paths: Optional[list[str]] = Field(None, description="Multiple reference images")


def _normalize_base(base_url: Optional[str]) -> str:
    base = (base_url or DEFAULT_BASE_URL).strip().rstrip("/")
    if base.endswith("/models"):
        base = base[: -len("/models")]
    base = re.sub(r"/v1(?:beta|alpha)?$", "", base)
    return base


def _normalize_model(model: str) -> str:
    value = (model or DEFAULT_MODEL).strip()
    if value.startswith("models/"):
        value = value[len("models/") :]
    return value


def _resolve_aspect_ratio(value: str) -> str:
    candidate = (value or "1:1").strip()
    if candidate in _SUPPORTED_ASPECT_RATIOS:
        return candidate
    match = re.fullmatch(r"(\d+):(\d+)", candidate)
    if not match:
        return "9:16"
    target = int(match.group(1)) / max(1, int(match.group(2)))
    return min(
        _SUPPORTED_ASPECT_RATIOS,
        key=lambda ratio: abs(math.log((int(ratio.split(":")[0]) / int(ratio.split(":")[1])) / target)),
    )


def _normalize_references(
    reference_image_path: Optional[str],
    reference_image_paths: Optional[Sequence[str]],
) -> list[str]:
    references: list[str] = []
    for value in ([reference_image_path] if reference_image_path else []) + list(reference_image_paths or []):
        if value and value not in references:
            references.append(value)
    return references


def _reference_part(value: str, timeout: float) -> dict[str, Any]:
    if value.startswith("data:"):
        header, _, encoded = value.partition(",")
        mime = header[5:].split(";")[0].strip() or "image/png"
        return {"inlineData": {"mimeType": mime, "data": encoded}}
    if value.startswith(("http://", "https://")):
        response = requests.get(value, timeout=timeout)
        response.raise_for_status()
        mime = (response.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if not mime.startswith("image/"):
            mime = mimetypes.guess_type(urlparse(value).path)[0] or "image/png"
        data = base64.b64encode(response.content).decode("ascii")
        return {"inlineData": {"mimeType": mime, "data": data}}
    source = Path(value).expanduser()
    if not source.is_file():
        raise FileNotFoundError(f"Reference image does not exist: {source}")
    mime = mimetypes.guess_type(source.name)[0] or "image/png"
    data = base64.b64encode(source.read_bytes()).decode("ascii")
    return {"inlineData": {"mimeType": mime, "data": data}}


def _extract_image(payload: Any) -> tuple[Optional[bytes], Optional[str]]:
    if not isinstance(payload, dict):
        return None, None
    candidates = payload.get("candidates")
    if not isinstance(candidates, list):
        return None, None
    for candidate in candidates:
        if not isinstance(candidate, dict):
            continue
        content = candidate.get("content")
        parts = content.get("parts") if isinstance(content, dict) else None
        if not isinstance(parts, list):
            continue
        for part in parts:
            if not isinstance(part, dict) or part.get("thought"):
                continue
            inline = part.get("inlineData") or part.get("inline_data")
            if not isinstance(inline, dict):
                continue
            encoded = inline.get("data")
            mime = inline.get("mimeType") or inline.get("mime_type") or "image/png"
            if not encoded:
                continue
            try:
                return base64.b64decode(encoded), mime
            except (binascii.Error, ValueError):
                continue
    return None, None


def _response_error(response: requests.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        return (response.text or "").strip()[:500]
    if isinstance(payload, dict):
        error = payload.get("error")
        if isinstance(error, dict):
            return str(error.get("message") or error.get("status") or error)
        if isinstance(error, str):
            return error
    return str(payload)[:500]


def _payload_error_reason(payload: Any) -> str:
    if not isinstance(payload, dict):
        return ""
    feedback = payload.get("promptFeedback")
    if isinstance(feedback, dict) and feedback.get("blockReason"):
        return f"prompt blocked: {feedback['blockReason']}"
    candidates = payload.get("candidates")
    if isinstance(candidates, list):
        for candidate in candidates:
            if isinstance(candidate, dict) and candidate.get("finishReason"):
                reason = str(candidate.get("finishReason"))
                if reason not in {"STOP", "FINISH_REASON_STOP"}:
                    return f"finish reason: {reason}"
    return ""


class GeminiImageGeneratorTool(BaseTool):
    name: str = "Gemini image generator"
    description: str = "Generate or edit an image with the Gemini native generateContent API."
    args_schema: type[BaseModel] = GeminiImageSchema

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
        api_key = os.getenv("GEMINI_IMAGE_API_KEY")
        if not api_key:
            return {"success": False, "error": "Missing required env var: GEMINI_IMAGE_API_KEY"}
        if not str(prompt or "").strip():
            return {"success": False, "error": "prompt must not be empty"}

        model = _normalize_model(os.getenv("GEMINI_IMAGE_MODEL") or DEFAULT_MODEL)
        base_url = _normalize_base(os.getenv("GEMINI_IMAGE_BASE_URL"))
        timeout = float(kwargs.pop("timeout", 300))
        reference_timeout = float(kwargs.pop("reference_timeout", 120))
        image_size = kwargs.pop("size", None) or kwargs.pop("image_size", None)
        response_modalities = kwargs.pop("response_modalities", None)
        # Remaining kwargs are not part of the Gemini protocol.

        try:
            references = _normalize_references(reference_image_path, reference_image_paths)
            parts: list[dict[str, Any]] = [{"text": prompt}]
            for reference in references:
                parts.append(_reference_part(reference, reference_timeout))

            generation_config: dict[str, Any] = {
                "responseModalities": list(response_modalities or ["TEXT", "IMAGE"]),
                "imageConfig": {"aspectRatio": _resolve_aspect_ratio(aspect_ratio)},
            }
            if image_size:
                generation_config["imageConfig"]["imageSize"] = str(image_size)
            body = {
                "contents": [{"role": "user", "parts": parts}],
                "generationConfig": generation_config,
            }
            endpoint = f"{base_url}/v1beta/models/{model}:generateContent"
            logger.info("[gemini-image] generating via %s (references=%d)", endpoint, len(references))
            response = requests.post(
                endpoint,
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                json=body,
                timeout=timeout,
            )
            if response.status_code >= 400:
                message = _response_error(response)
                logger.warning("[gemini-image] request failed: HTTP %s: %s", response.status_code, message)
                return {
                    "success": False,
                    "error": f"Gemini image request failed: HTTP {response.status_code}: {message}",
                    "status_code": response.status_code,
                }
            try:
                result = response.json()
            except ValueError:
                return {"success": False, "error": "Gemini image response was not valid JSON"}

            image_bytes, mime = _extract_image(result)
            if not image_bytes:
                reason = _payload_error_reason(result)
                suffix = f" ({reason})" if reason else ""
                return {"success": False, "error": f"Gemini image response did not contain an image{suffix}"}

            destination = Path(output_path).expanduser()
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(image_bytes)
            logger.info("[gemini-image] saved image to %s", destination)
            return {
                "success": True,
                "provider": "gemini_image",
                "model": model,
                "output_path": str(destination),
                "aspect_ratio": generation_config["imageConfig"]["aspectRatio"],
                "mime_type": mime or "image/png",
            }
        except (requests.RequestException, OSError, ValueError, binascii.Error) as exc:
            logger.warning("[gemini-image] error: %s", exc)
            return {"success": False, "error": f"Gemini image error: {exc}"}
        except Exception as exc:  # noqa: BLE001
            logger.exception("[gemini-image] unexpected error")
            return {"success": False, "error": f"Gemini image error: {exc.__class__.__name__}: {exc}"}
