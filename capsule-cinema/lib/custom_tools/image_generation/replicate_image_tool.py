"""Replicate image-generation adapter using the plain HTTP prediction API.

Uses ``POST /v1/models/{owner}/{name}/predictions`` when
``REPLICATE_IMAGE_MODEL`` is configured and ``POST /v1/predictions`` with a
version id when ``REPLICATE_IMAGE_VERSION`` is configured. Predictions are
polled over HTTP; the ``replicate`` package is intentionally not required.
"""

from __future__ import annotations

import base64
import binascii
import logging
import mimetypes
import os
import time
from pathlib import Path
from typing import Any, Optional, Sequence

import requests
from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool

logger = logging.getLogger(__name__)

ENGINE_ID = "replicate-image"

DEFAULT_BASE_URL = "https://api.replicate.com/v1"

_SDXL_SIZES = {
    "9:16": (768, 1344),
    "16:9": (1344, 768),
    "1:1": (1024, 1024),
    "3:4": (896, 1152),
    "4:3": (1152, 896),
    "2:3": (832, 1216),
    "3:2": (1216, 832),
    "21:9": (1344, 576),
}
_SDXL_MODEL_HINTS = ("sdxl", "stable-diffusion", "dreamshaper", "realvis", "playground", "sd3")
_MULTI_IMAGE_MODEL_HINTS = ("nano-banana", "seedream", "flux-2", "imagen", "gemini")


class ReplicateImageSchema(BaseModel):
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


def _data_url(value: str, timeout: float) -> str:
    if value.startswith(("data:", "http://", "https://")):
        return value
    source = Path(value).expanduser()
    if not source.is_file():
        raise FileNotFoundError(f"Reference image does not exist: {source}")
    mime = mimetypes.guess_type(source.name)[0] or "image/png"
    encoded = base64.b64encode(source.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{encoded}"


def _reference_fields(model_id: str, urls: Sequence[str]) -> dict[str, Any]:
    if not urls:
        return {}
    if any(hint in model_id for hint in _MULTI_IMAGE_MODEL_HINTS):
        return {"image_input": list(urls)}
    if "kontext" in model_id:
        return {"input_image": urls[0]}
    if "flux" in model_id:
        if "1.1" in model_id or "1_1" in model_id:
            return {"image_prompt": urls[0]}
        return {"image": urls[0]}
    if len(urls) > 1:
        logger.warning("[replicate-image] model %s uses a single image input; ignoring extra references", model_id)
    return {"image": urls[0]}


def _build_prediction_input(
    *,
    prompt: str,
    aspect_ratio: str,
    model_id: str,
    references: Sequence[str],
    reference_timeout: float,
    extra: dict[str, Any],
) -> dict[str, Any]:
    prediction_input: dict[str, Any] = {"prompt": prompt}
    if any(hint in model_id for hint in _SDXL_MODEL_HINTS) and "flux" not in model_id:
        width, height = _SDXL_SIZES.get(aspect_ratio, (1024, 1024))
        prediction_input["width"] = width
        prediction_input["height"] = height
    else:
        prediction_input["aspect_ratio"] = aspect_ratio
    if references:
        data_urls = [_data_url(reference, reference_timeout) for reference in references]
        prediction_input.update(_reference_fields(model_id, data_urls))
    for key, value in extra.items():
        if value is not None:
            prediction_input[key] = value
    return prediction_input


def _response_error(response: requests.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        return (response.text or "").strip()[:500]
    if isinstance(payload, dict):
        detail = payload.get("detail")
        if isinstance(detail, str):
            return detail
        for key in ("error", "message", "title"):
            value = payload.get(key)
            if value:
                return str(value)
    return str(payload)[:500]


def _extract_urls(output: Any) -> list[str]:
    urls: list[str] = []

    def walk(value: Any) -> None:
        if isinstance(value, str):
            if value.startswith(("http://", "https://", "data:")):
                urls.append(value)
        elif isinstance(value, list):
            for item in value:
                walk(item)
        elif isinstance(value, dict):
            if isinstance(value.get("url"), str):
                urls.append(value["url"])
                return
            for key in ("image", "image_url", "output"):
                if key in value:
                    walk(value[key])

    walk(output)
    return list(dict.fromkeys(urls))


def _download_image(url: str, timeout: float) -> bytes:
    if url.startswith("data:"):
        payload = url.split(",", 1)[1] if "," in url else ""
        return base64.b64decode(payload)
    response = requests.get(url, timeout=timeout)
    response.raise_for_status()
    return response.content


class ReplicateImageGeneratorTool(BaseTool):
    name: str = "Replicate image generator"
    description: str = "Generate an image with the Replicate HTTP predictions API."
    args_schema: type[BaseModel] = ReplicateImageSchema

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
        token = os.getenv("REPLICATE_API_TOKEN")
        if not token:
            return {"success": False, "error": "Missing required env var: REPLICATE_API_TOKEN"}
        if not str(prompt or "").strip():
            return {"success": False, "error": "prompt must not be empty"}

        model = (os.getenv("REPLICATE_IMAGE_MODEL") or "").strip()
        version = (os.getenv("REPLICATE_IMAGE_VERSION") or "").strip()
        if not model and not version:
            return {
                "success": False,
                "error": "Missing Replicate target: set REPLICATE_IMAGE_MODEL (owner/name) or REPLICATE_IMAGE_VERSION",
            }

        timeout = float(kwargs.pop("timeout", 300))
        poll_timeout = float(kwargs.pop("poll_timeout", 600))
        poll_interval = float(kwargs.pop("poll_interval", 1.5))
        request_timeout = float(kwargs.pop("request_timeout", 60))
        download_timeout = float(kwargs.pop("download_timeout", timeout))
        reference_timeout = float(kwargs.pop("reference_timeout", 120))
        extra = {key: value for key, value in kwargs.items() if value is not None}
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        }

        try:
            references = _normalize_references(reference_image_path, reference_image_paths)
            prediction_input = _build_prediction_input(
                prompt=prompt,
                aspect_ratio=aspect_ratio,
                model_id=model.lower(),
                references=references,
                reference_timeout=reference_timeout,
                extra=extra,
            )
            if version:
                endpoint = f"{DEFAULT_BASE_URL}/predictions"
                body: dict[str, Any] = {"version": version, "input": prediction_input}
            else:
                endpoint = f"{DEFAULT_BASE_URL}/models/{model}/predictions"
                body = {"input": prediction_input}

            logger.info(
                "[replicate-image] creating prediction via %s (model=%s, references=%d)",
                endpoint,
                model or version,
                len(references),
            )
            response = requests.post(endpoint, headers=headers, json=body, timeout=timeout)
            if response.status_code >= 400:
                message = _response_error(response)
                logger.warning("[replicate-image] request failed: HTTP %s: %s", response.status_code, message)
                return {
                    "success": False,
                    "error": f"Replicate prediction request failed: HTTP {response.status_code}: {message}",
                    "status_code": response.status_code,
                }
            try:
                prediction = response.json()
            except ValueError:
                return {"success": False, "error": "Replicate prediction response was not valid JSON"}

            deadline = time.monotonic() + poll_timeout
            prediction_id = prediction.get("id") if isinstance(prediction, dict) else None
            while True:
                status = str(prediction.get("status") if isinstance(prediction, dict) else "").lower()
                if status == "succeeded":
                    break
                if status in {"failed", "canceled", "cancelled"}:
                    detail = ""
                    if isinstance(prediction, dict):
                        detail = str(prediction.get("error") or prediction.get("detail") or "")
                    return {
                        "success": False,
                        "error": f"Replicate prediction {prediction_id or ''} {status}: {detail or 'provider error'}",
                        "prediction_id": prediction_id,
                    }
                if time.monotonic() >= deadline:
                    return {
                        "success": False,
                        "error": f"Replicate prediction {prediction_id or ''} timed out after {poll_timeout:g}s",
                        "prediction_id": prediction_id,
                    }
                time.sleep(max(0.0, poll_interval))
                poll_url = None
                if isinstance(prediction, dict):
                    poll_url = (prediction.get("urls") or {}).get("get")
                    prediction_id = prediction.get("id") or prediction_id
                poll_url = poll_url or (
                    f"{DEFAULT_BASE_URL}/predictions/{prediction_id}" if prediction_id else None
                )
                if not poll_url:
                    return {"success": False, "error": "Replicate prediction response did not contain an id or poll URL"}
                poll_response = requests.get(
                    poll_url,
                    headers={"Authorization": f"Bearer {token}"},
                    timeout=request_timeout,
                )
                if poll_response.status_code >= 400:
                    message = _response_error(poll_response)
                    return {
                        "success": False,
                        "error": f"Replicate prediction poll failed: HTTP {poll_response.status_code}: {message}",
                        "prediction_id": prediction_id,
                    }
                try:
                    prediction = poll_response.json()
                except ValueError:
                    return {"success": False, "error": "Replicate prediction poll returned invalid JSON"}

            urls = _extract_urls(prediction.get("output") if isinstance(prediction, dict) else None)
            if not urls:
                return {
                    "success": False,
                    "error": "Replicate prediction succeeded without an image URL",
                    "prediction_id": prediction_id,
                }
            image_bytes = _download_image(urls[0], download_timeout)
            if not image_bytes:
                return {"success": False, "error": "Replicate image download was empty", "prediction_id": prediction_id}
            destination = Path(output_path).expanduser()
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(image_bytes)
            logger.info("[replicate-image] saved image to %s", destination)
            return {
                "success": True,
                "provider": "replicate",
                "model": model or None,
                "version": version or None,
                "prediction_id": prediction_id,
                "output_path": str(destination),
                "aspect_ratio": aspect_ratio,
                "image_url": urls[0],
                "image_urls": urls,
            }
        except (requests.RequestException, OSError, ValueError, binascii.Error) as exc:
            logger.warning("[replicate-image] error: %s", exc)
            return {"success": False, "error": f"Replicate image error: {exc}"}
        except Exception as exc:  # noqa: BLE001
            logger.exception("[replicate-image] unexpected error")
            return {"success": False, "error": f"Replicate image error: {exc.__class__.__name__}: {exc}"}
