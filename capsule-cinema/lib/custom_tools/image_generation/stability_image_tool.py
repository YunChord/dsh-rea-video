"""Stability AI REST v2beta Stable Image adapter.

Maps ``STABILITY_IMAGE_MODEL`` to the ``core``, ``sd3`` or ``ultra`` endpoint,
sends a multipart request and stores the returned image bytes directly.
"""

from __future__ import annotations

import base64
import binascii
import logging
import mimetypes
import os
from pathlib import Path
from typing import Any, Optional, Sequence
from urllib.parse import urlparse

import requests
from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool

logger = logging.getLogger(__name__)

ENGINE_ID = "stability-image"

DEFAULT_BASE_URL = "https://api.stability.ai"
DEFAULT_MODEL = "stable-image-ultra"

_SUPPORTED_ASPECT_RATIOS = ("1:1", "16:9", "21:9", "2:3", "3:2", "4:5", "5:4", "9:16", "9:21")
_ASPECT_RATIO_ALIASES = {
    "4:3": "5:4",
    "3:4": "4:5",
    "1:2": "9:16",
    "2:1": "16:9",
    "1:3": "9:21",
    "3:1": "21:9",
}
_OUTPUT_FORMATS = {"png", "jpeg", "webp"}


class StabilityImageSchema(BaseModel):
    prompt: str = Field(..., description="Image prompt")
    output_path: str = Field(..., description="Local output image path")
    aspect_ratio: str = Field("9:16", description="Output aspect ratio")
    quality: str = Field("high", description="Compatibility-only quality hint")
    output_format: Optional[str] = Field(None, description="png, jpeg or webp")
    negative_prompt: Optional[str] = Field(None, description="Content to avoid")
    strength: Optional[float] = Field(None, description="Image-to-image strength, 0 to 1")
    seed: Optional[int] = Field(None, description="Random seed")
    reference_image_path: Optional[str] = Field(None, description="Optional local, data, or HTTPS reference image")
    reference_image_paths: Optional[list[str]] = Field(None, description="Optional second reference image (sd3)")


def _endpoint_variant(model: str) -> str:
    model_id = (model or DEFAULT_MODEL).lower()
    if "ultra" in model_id:
        return "ultra"
    if "core" in model_id:
        return "core"
    if "sd3" in model_id or "stable-diffusion-3" in model_id or "diffusion-3" in model_id:
        return "sd3"
    raise ValueError("STABILITY_IMAGE_MODEL must identify an ultra, core, or sd3 model")


def _resolve_aspect_ratio(value: str) -> str:
    candidate = (value or "1:1").strip()
    if candidate in _SUPPORTED_ASPECT_RATIOS:
        return candidate
    return _ASPECT_RATIO_ALIASES.get(candidate, "1:1")


def _infer_output_format(explicit: Optional[str], output_path: str) -> str:
    if explicit:
        value = str(explicit).strip().lower().lstrip(".")
        if value == "jpg":
            value = "jpeg"
        if value in _OUTPUT_FORMATS:
            return value
        raise ValueError("output_format must be png, jpeg, or webp")
    suffix = Path(output_path).suffix.lower().lstrip(".")
    if suffix in {"jpg", "jpeg"}:
        return "jpeg"
    if suffix == "webp":
        return "webp"
    return "png"


def _normalize_references(
    reference_image_path: Optional[str],
    reference_image_paths: Optional[Sequence[str]],
) -> list[str]:
    references: list[str] = []
    for value in ([reference_image_path] if reference_image_path else []) + list(reference_image_paths or []):
        if value and value not in references:
            references.append(value)
    return references


def _load_image(value: str, timeout: float) -> tuple[str, bytes, str]:
    if value.startswith("data:"):
        header, _, encoded = value.partition(",")
        mime = header[5:].split(";")[0].strip() or "image/png"
        return (f"reference.{mime.split('/')[-1]}", base64.b64decode(encoded), mime)
    if value.startswith(("http://", "https://")):
        response = requests.get(value, timeout=timeout)
        response.raise_for_status()
        mime = (response.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if not mime.startswith("image/"):
            mime = mimetypes.guess_type(urlparse(value).path)[0] or "image/png"
        name = Path(urlparse(value).path).name or "reference.png"
        return (name, response.content, mime)
    source = Path(value).expanduser()
    if not source.is_file():
        raise FileNotFoundError(f"Reference image does not exist: {source}")
    mime = mimetypes.guess_type(source.name)[0] or "image/png"
    return (source.name, source.read_bytes(), mime)


def _response_error(response: requests.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        return (response.text or "").strip()[:500]
    if isinstance(payload, dict):
        for key in ("message", "error", "errors", "name"):
            value = payload.get(key)
            if value:
                return str(value)
    return str(payload)[:500]


class StabilityImageGeneratorTool(BaseTool):
    name: str = "Stability image generator"
    description: str = "Generate or edit an image through the Stability AI Stable Image REST API."
    args_schema: type[BaseModel] = StabilityImageSchema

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
        api_key = os.getenv("STABILITY_API_KEY")
        if not api_key:
            return {"success": False, "error": "Missing required env var: STABILITY_API_KEY"}
        if not str(prompt or "").strip():
            return {"success": False, "error": "prompt must not be empty"}

        model = (os.getenv("STABILITY_IMAGE_MODEL") or DEFAULT_MODEL).strip()
        base_url = (os.getenv("STABILITY_BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/")
        timeout = float(kwargs.pop("timeout", 300))
        reference_timeout = float(kwargs.pop("reference_timeout", 120))
        output_format = kwargs.pop("output_format", None)
        negative_prompt = kwargs.pop("negative_prompt", None)
        strength = kwargs.pop("strength", None)
        seed = kwargs.pop("seed", None)
        cfg_scale = kwargs.pop("cfg_scale", None)
        style_preset = kwargs.pop("style_preset", None)

        try:
            variant = _endpoint_variant(model)
            references = _normalize_references(reference_image_path, reference_image_paths)
            endpoint = f"{base_url}/v2beta/stable-image/generate/{variant}"
            form: dict[str, Any] = {
                "prompt": prompt,
                "aspect_ratio": _resolve_aspect_ratio(aspect_ratio),
                "output_format": _infer_output_format(output_format, output_path),
            }
            if negative_prompt:
                form["negative_prompt"] = str(negative_prompt)
            if seed is not None:
                form["seed"] = str(seed)
            if cfg_scale is not None and variant in {"sd3", "ultra", "core"}:
                form["cfg_scale"] = str(cfg_scale)
            if style_preset and variant == "sd3":
                form["style_preset"] = str(style_preset)

            files: list[tuple[str, tuple[str, bytes, str]]] = []
            if references:
                if strength is None:
                    strength = 0.6
                form["strength"] = str(max(0.0, min(1.0, float(strength))))
                if variant == "sd3":
                    form["mode"] = "image-to-image"
                for field_name, reference in zip(("image", "image2"), references[:2]):
                    filename, content, mime = _load_image(reference, reference_timeout)
                    files.append((field_name, (filename, content, mime)))
                if len(references) > 2:
                    logger.warning("[stability-image] ignoring %d extra reference image(s)", len(references) - 2)

            logger.info(
                "[stability-image] generating via %s (model=%s, references=%d)",
                endpoint,
                model,
                len(references),
            )
            # Stability requires multipart/form-data even for text-to-image, and
            # requests only switches to multipart when ``files`` is truthy. A
            # (None, None) file entry is skipped by requests but still forces
            # multipart encoding.
            post_files = files or [("_multipart", (None, None))]
            response = requests.post(
                endpoint,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Accept": "image/*",
                },
                data=form,
                files=post_files,
                timeout=timeout,
            )
            if response.status_code >= 400:
                message = _response_error(response)
                logger.warning("[stability-image] request failed: HTTP %s: %s", response.status_code, message)
                return {
                    "success": False,
                    "error": f"Stability image request failed: HTTP {response.status_code}: {message}",
                    "status_code": response.status_code,
                }

            content_type = (response.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            image_bytes: Optional[bytes] = None
            mime = content_type or "image/png"
            if content_type == "application/json":
                try:
                    payload = response.json()
                except ValueError:
                    payload = {}
                encoded = payload.get("image") if isinstance(payload, dict) else None
                if encoded:
                    try:
                        image_bytes = base64.b64decode(encoded)
                    except (binascii.Error, ValueError):
                        image_bytes = None
                if not image_bytes:
                    return {"success": False, "error": "Stability image response did not contain an image"}
            else:
                image_bytes = response.content
            if not image_bytes:
                return {"success": False, "error": "Stability image response was empty"}

            destination = Path(output_path).expanduser()
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(image_bytes)
            logger.info("[stability-image] saved image to %s", destination)
            return {
                "success": True,
                "provider": "stability",
                "model": model,
                "endpoint": variant,
                "output_path": str(destination),
                "aspect_ratio": form["aspect_ratio"],
                "output_format": form["output_format"],
                "mime_type": mime,
            }
        except (requests.RequestException, OSError, ValueError, binascii.Error) as exc:
            logger.warning("[stability-image] error: %s", exc)
            return {"success": False, "error": f"Stability image error: {exc}"}
        except Exception as exc:  # noqa: BLE001
            logger.exception("[stability-image] unexpected error")
            return {"success": False, "error": f"Stability image error: {exc.__class__.__name__}: {exc}"}
