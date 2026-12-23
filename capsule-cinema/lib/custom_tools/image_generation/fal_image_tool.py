"""fal.ai image-generation adapter using the fal_client queue protocol.

Reference images are uploaded with ``fal_client.upload_file`` (or passed
through when they are already URLs) and the first generated image URL is
downloaded to ``output_path``.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any, Optional, Sequence

import requests
from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool

logger = logging.getLogger(__name__)

ENGINE_ID = "fal-image"

DEFAULT_MODEL = "fal-ai/flux/dev"

_IMAGE_SIZE_ENUM = {
    "9:16": "portrait_16_9",
    "16:9": "landscape_16_9",
    "1:1": "square_hd",
    "3:4": "portrait_4_3",
    "4:3": "landscape_4_3",
    "2:3": "portrait_16_9",
    "3:2": "landscape_16_9",
    "21:9": "landscape_16_9",
}
_ASPECT_RATIO_MODEL_HINTS = (
    "kontext",
    "nano-banana",
    "gemini",
    "gpt-image",
    "flux-2",
    "ideogram",
    "imagen",
    "seededit",
)
_IMAGE_SIZE_MODEL_HINTS = (
    "flux/dev",
    "flux/schnell",
    "flux-pro",
    "flux-1.1",
    "stable-diffusion",
    "seedream",
    "qwen-image",
    "recraft",
    "hidream",
    "aura-flow",
)
_MULTI_IMAGE_MODEL_HINTS = (
    "seedream",
    "nano-banana",
    "gemini",
    "gpt-image",
    "flux-2",
    "qwen-image-edit-2509",
    "qwen-image-edit-2511",
    "qwen-image-edit-plus",
    "qwen-image-2",
)


class FalImageSchema(BaseModel):
    prompt: str = Field(..., description="Image prompt")
    output_path: str = Field(..., description="Local output image path")
    aspect_ratio: str = Field("9:16", description="Output aspect ratio")
    quality: str = Field("high", description="Compatibility-only quality hint")
    reference_image_path: Optional[str] = Field(None, description="Optional local, data, or HTTPS reference image")
    reference_image_paths: Optional[list[str]] = Field(None, description="Multiple reference images")


def _normalize_references(
    reference_image_path: Optional[str],
    reference_image_paths: Optional[Sequence[str]],
) -> list[str]:
    references: list[str] = []
    for value in ([reference_image_path] if reference_image_path else []) + list(reference_image_paths or []):
        if value and value not in references:
            references.append(value)
    return references


def _uses_image_size_enum(model: str) -> bool:
    model_id = model.lower()
    if any(hint in model_id for hint in _ASPECT_RATIO_MODEL_HINTS):
        return False
    if any(hint in model_id for hint in _IMAGE_SIZE_MODEL_HINTS):
        return True
    return False


def _skips_aspect_field(model: str) -> bool:
    model_id = model.lower()
    # qwen-image edit endpoints derive the output from the input image and do
    # not accept image_size / aspect_ratio.
    return "qwen-image" in model_id and "edit" in model_id


def _uploads_for_reference(value: str, fal_client: Any, timeout: float) -> str:
    if value.startswith(("http://", "https://", "data:")):
        return value
    source = Path(value).expanduser()
    if not source.is_file():
        raise FileNotFoundError(f"Reference image does not exist: {source}")
    uploaded = fal_client.upload_file(str(source))
    if not isinstance(uploaded, str) or not uploaded:
        raise RuntimeError(f"fal_client.upload_file did not return a URL for {source}")
    return uploaded


def _reference_fields(model: str, urls: Sequence[str]) -> dict[str, Any]:
    if not urls:
        return {}
    model_id = model.lower()
    if any(hint in model_id for hint in _MULTI_IMAGE_MODEL_HINTS):
        return {"image_urls": list(urls)}
    if len(urls) > 1:
        logger.warning("[fal-image] model %s uses a single image_url; ignoring extra references", model)
    return {"image_url": urls[0]}


def _extract_urls(result: Any) -> list[str]:
    urls: list[str] = []

    def add(value: Any) -> None:
        if isinstance(value, str) and value.startswith(("http://", "https://")):
            urls.append(value)
        elif isinstance(value, dict):
            for key in ("url", "image_url"):
                if isinstance(value.get(key), str):
                    urls.append(value[key])
                    break

    if isinstance(result, dict):
        images = result.get("images")
        if isinstance(images, list):
            for item in images:
                add(item)
        for key in ("image", "output", "data", "url", "image_url"):
            add(result.get(key))
    elif isinstance(result, list):
        for item in result:
            add(item)
    elif isinstance(result, str):
        add(result)
    return list(dict.fromkeys(urls))


def _download_image(url: str, timeout: float) -> bytes:
    response = requests.get(url, timeout=timeout)
    response.raise_for_status()
    return response.content


class FalImageGeneratorTool(BaseTool):
    name: str = "fal.ai image generator"
    description: str = "Generate an image through the fal.ai queue protocol using fal_client."
    args_schema: type[BaseModel] = FalImageSchema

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
        api_key = os.getenv("FAL_API_KEY") or os.getenv("FAL_KEY")
        if not api_key:
            return {"success": False, "error": "Missing required env var: FAL_API_KEY"}
        if not str(prompt or "").strip():
            return {"success": False, "error": "prompt must not be empty"}

        model = (os.getenv("FAL_IMAGE_MODEL") or DEFAULT_MODEL).strip()
        timeout = float(kwargs.pop("timeout", 300))
        download_timeout = float(kwargs.pop("download_timeout", timeout))
        reference_timeout = float(kwargs.pop("reference_timeout", 120))
        explicit_size = kwargs.pop("size", None)
        explicit_image_size = kwargs.pop("image_size", None)
        try:
            num_images = int(kwargs.pop("num_images", 1) or 1)
        except (TypeError, ValueError):
            num_images = 1

        try:
            os.environ["FAL_KEY"] = api_key
            try:
                import fal_client  # imported lazily so the rest of the runtime works without it
            except Exception as exc:  # noqa: BLE001
                return {"success": False, "error": f"fal_client is not available: {exc}"}

            references = _normalize_references(reference_image_path, reference_image_paths)
            image_urls = [_uploads_for_reference(reference, fal_client, reference_timeout) for reference in references]

            arguments: dict[str, Any] = {"prompt": prompt, "num_images": num_images}
            if explicit_image_size:
                arguments["image_size"] = explicit_image_size
            elif explicit_size:
                value = str(explicit_size).strip()
                if ":" in value:
                    arguments["aspect_ratio"] = value
                else:
                    arguments["image_size"] = value
            elif _skips_aspect_field(model):
                pass
            elif _uses_image_size_enum(model):
                arguments["image_size"] = _IMAGE_SIZE_ENUM.get(aspect_ratio, "portrait_16_9")
            else:
                arguments["aspect_ratio"] = aspect_ratio
            arguments.update(_reference_fields(model, image_urls))
            for key, value in kwargs.items():
                if value is not None:
                    arguments[key] = value

            logger.info(
                "[fal-image] submitting %s (references=%d, num_images=%d)",
                model,
                len(image_urls),
                num_images,
            )
            result = fal_client.subscribe(model, arguments=arguments, with_logs=False)
            urls = _extract_urls(result)
            if not urls:
                return {"success": False, "error": f"fal.ai response did not contain an image: {str(result)[:300]}"}

            image_bytes = _download_image(urls[0], download_timeout)
            if not image_bytes:
                return {"success": False, "error": "fal.ai image download was empty"}
            destination = Path(output_path).expanduser()
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(image_bytes)
            logger.info("[fal-image] saved image to %s", destination)
            return {
                "success": True,
                "provider": "fal",
                "model": model,
                "output_path": str(destination),
                "aspect_ratio": aspect_ratio,
                "image_url": urls[0],
                "image_urls": urls,
            }
        except Exception as exc:  # noqa: BLE001
            logger.warning("[fal-image] error: %s", exc)
            return {"success": False, "error": f"fal.ai image error: {exc.__class__.__name__}: {exc}"}
