"""Alibaba DashScope (Model Studio) image-generation adapter.

Uses the asynchronous DashScope protocol for text-to-image (``qwen-image``,
``wan2.5-t2i-preview``) and the multimodal/async protocols for reference-image
editing, then polls ``/api/v1/tasks/{task_id}`` until the image URL is ready.
"""

from __future__ import annotations

import base64
import binascii
import logging
import mimetypes
import os
import re
import time
from pathlib import Path
from typing import Any, Optional, Sequence

import requests
from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool

logger = logging.getLogger(__name__)

ENGINE_ID = "dashscope-image"

DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com"
DEFAULT_MODEL = "qwen-image"

_LEGACY_T2I_PATH = "/api/v1/services/aigc/text2image/image-synthesis"
_LEGACY_I2I_PATH = "/api/v1/services/aigc/image2image/image-synthesis"
_MULTIMODAL_PATH = "/api/v1/services/aigc/multimodal-generation/generation"
_IMAGE_GEN_PATH = "/api/v1/services/aigc/image-generation/generation"

_QWEN_LEGACY_SIZES = {
    "9:16": "928*1664",
    "16:9": "1664*928",
    "1:1": "1328*1328",
    "3:4": "1140*1472",
    "4:3": "1472*1140",
    "2:3": "1140*1472",
    "3:2": "1472*1140",
    "21:9": "1664*928",
}
_QWEN_MODERN_SIZES = {
    "9:16": "1080*1920",
    "16:9": "1920*1080",
    "1:1": "1024*1024",
    "3:4": "960*1280",
    "4:3": "1280*960",
    "2:3": "768*1152",
    "3:2": "1152*768",
    "21:9": "1344*576",
}
_WAN25_SIZES = {
    "9:16": "960*1696",
    "16:9": "1696*960",
    "1:1": "1280*1280",
    "3:4": "1104*1472",
    "4:3": "1472*1104",
    "2:3": "1104*1472",
    "3:2": "1472*1104",
    "21:9": "1696*960",
}
_WAN_OLD_SIZES = {
    "9:16": "720*1280",
    "16:9": "1280*720",
    "1:1": "1024*1024",
    "3:4": "768*1024",
    "4:3": "1024*768",
    "2:3": "768*1024",
    "3:2": "1024*768",
    "21:9": "1280*720",
}


class DashScopeImageSchema(BaseModel):
    prompt: str = Field(..., description="Image prompt / edit instruction")
    output_path: str = Field(..., description="Local output image path")
    aspect_ratio: str = Field("9:16", description="Output aspect ratio")
    quality: str = Field("high", description="Compatibility-only quality hint")
    size: Optional[str] = Field(None, description="Explicit size, WIDTHxHEIGHT or WIDTH*HEIGHT")
    reference_image_path: Optional[str] = Field(None, description="Optional local, data, or HTTPS reference image")
    reference_image_paths: Optional[list[str]] = Field(None, description="Multiple reference images")


def _api_root(base_url: Optional[str]) -> str:
    base = (base_url or DEFAULT_BASE_URL).strip().rstrip("/")
    for suffix in ("/api/v1", "/compatible-mode/v1"):
        if base.endswith(suffix):
            base = base[: -len(suffix)]
            break
    return base


def _route_for(model: str, references: Sequence[str]) -> str:
    model_id = model.lower()
    if model_id.startswith(("qwen-image-2", "qwen-image-3", "wan2.6")):
        return "modern_async"
    if references:
        if "qwen-image-edit" in model_id:
            return "legacy_edit"
        if model_id.startswith("wan") and ("i2i" in model_id or "image2image" in model_id):
            return "wan_i2i_async"
        raise ValueError(
            f"DashScope model {model} does not support reference images; "
            "use qwen-image-edit, qwen-image-2.x/3.x, or a wan i2i model"
        )
    if "qwen-image-edit" in model_id or "image2image" in model_id or (
        model_id.startswith("wan") and "i2i" in model_id
    ):
        raise ValueError(f"DashScope model {model} requires reference_image_path or reference_image_paths")
    return "legacy_t2i_async"


def _resolve_size(
    explicit: Optional[str],
    aspect_ratio: str,
    model: str,
    route: str,
) -> Optional[str]:
    if route == "legacy_edit":
        return None
    if explicit:
        normalized = str(explicit).strip().lower().replace("x", "*").replace("×", "*")
        if not re.fullmatch(r"[1-9]\d{1,4}\*[1-9]\d{1,4}", normalized):
            raise ValueError("size must be WIDTH*HEIGHT, for example 1024*1536")
        return normalized
    model_id = model.lower()
    if model_id.startswith(("qwen-image-2", "qwen-image-3")):
        table = _QWEN_MODERN_SIZES
    elif model_id.startswith("wan2.6"):
        table = _WAN25_SIZES
    elif model_id.startswith("qwen-image"):
        table = _QWEN_LEGACY_SIZES
    elif model_id.startswith("wan2.5"):
        table = _WAN25_SIZES
    elif model_id.startswith("wan"):
        table = _WAN_OLD_SIZES
    else:
        table = _QWEN_LEGACY_SIZES
    return table.get(aspect_ratio, table["1:1"])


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
    mime = mimetypes.guess_type(source.name)[0] or "image/jpeg"
    encoded = base64.b64encode(source.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{encoded}"


def _decode_b64(value: str) -> bytes:
    payload = value.split(",", 1)[1] if value.startswith("data:") and "," in value else value
    return base64.b64decode(re.sub(r"\s+", "", payload))


def _response_error(response: requests.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        return (response.text or "").strip()[:500]
    if isinstance(payload, dict):
        error = payload.get("error")
        if isinstance(error, dict):
            return str(error.get("message") or error.get("code") or error)
        if isinstance(error, str) and error:
            return error
        message = payload.get("message") or payload.get("msg")
        code = payload.get("code")
        if message and code:
            return f"{message} ({code})"
        if message:
            return str(message)
        if code:
            return str(code)
    return str(payload)[:500]


def _extract_image(payload: Any) -> tuple[Optional[bytes], list[str]]:
    """Return (decoded base64 bytes or None, list of image URLs) from a response."""

    inline: Optional[bytes] = None
    urls: list[str] = []

    def consider(record: Any) -> None:
        nonlocal inline
        if not isinstance(record, dict):
            return
        url = record.get("url") or record.get("image_url")
        if isinstance(url, str) and url.startswith(("http://", "https://")):
            urls.append(url)
        encoded = record.get("b64_image") or record.get("b64_json") or record.get("image_base64")
        if encoded and inline is None:
            try:
                inline = _decode_b64(encoded)
            except (binascii.Error, ValueError):
                pass

    def consider_roots(root: Any) -> None:
        if not isinstance(root, dict):
            return
        for record in root.get("results") or []:
            consider(record)
        for record in root.get("data") or []:
            consider(record)
        choices = root.get("choices")
        if isinstance(choices, list):
            for choice in choices:
                if not isinstance(choice, dict):
                    continue
                message = choice.get("message")
                content = message.get("content") if isinstance(message, dict) else None
                if not isinstance(content, list):
                    continue
                for part in content:
                    if not isinstance(part, dict):
                        continue
                    image = part.get("image") or part.get("image_url")
                    if isinstance(image, str):
                        if image.startswith("data:"):
                            consider({"b64_image": image})
                        else:
                            consider({"url": image})

    if isinstance(payload, dict):
        consider_roots(payload.get("output"))
        consider_roots(payload)
    deduped = list(dict.fromkeys(urls))
    return inline, deduped


def _build_body(
    *,
    route: str,
    model: str,
    prompt: str,
    size: Optional[str],
    n: int,
    references: Sequence[str],
    reference_timeout: float,
    prompt_extend: bool,
    watermark: bool,
    negative_prompt: Optional[str],
    seed: Optional[int],
) -> tuple[str, dict[str, Any]]:
    parameters: dict[str, Any] = {}
    if size:
        parameters["size"] = size
    if route != "legacy_edit":
        parameters["n"] = n
        parameters["prompt_extend"] = prompt_extend
        parameters["watermark"] = watermark
    else:
        parameters["watermark"] = watermark
    if negative_prompt and route in {"modern_async", "legacy_edit"}:
        parameters["negative_prompt"] = negative_prompt
    if seed is not None and route != "legacy_edit":
        parameters["seed"] = seed

    if route == "legacy_edit":
        content = [{"image": _data_url(reference, reference_timeout)} for reference in references]
        content.append({"text": prompt})
        body = {
            "model": model,
            "input": {"messages": [{"role": "user", "content": content}]},
            "parameters": parameters,
        }
        return _MULTIMODAL_PATH, body

    if route == "modern_async":
        content = [{"image": _data_url(reference, reference_timeout)} for reference in references]
        content.append({"text": prompt})
        body = {
            "model": model,
            "input": {"messages": [{"role": "user", "content": content}]},
            "parameters": parameters,
        }
        return _IMAGE_GEN_PATH, body

    if route == "wan_i2i_async":
        image_input: dict[str, Any] = {"prompt": prompt, "images": [_data_url(reference, reference_timeout) for reference in references]}
        if negative_prompt:
            image_input["negative_prompt"] = negative_prompt
        body = {
            "model": model,
            "input": image_input,
            "parameters": parameters,
        }
        return _LEGACY_I2I_PATH, body

    image_input: dict[str, Any] = {"prompt": prompt}
    if negative_prompt:
        image_input["negative_prompt"] = negative_prompt
    body = {"model": model, "input": image_input, "parameters": parameters}
    return _LEGACY_T2I_PATH, body


def _poll_task(
    root: str,
    task_id: str,
    api_key: str,
    poll_timeout: float,
    poll_interval: float,
    request_timeout: float,
) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    url = f"{root}/api/v1/tasks/{task_id}"
    deadline = time.monotonic() + poll_timeout
    while True:
        response = requests.get(url, headers={"Authorization": f"Bearer {api_key}"}, timeout=request_timeout)
        if response.status_code >= 400:
            return None, f"DashScope task query failed: HTTP {response.status_code}: {_response_error(response)}"
        try:
            payload = response.json()
        except ValueError:
            return None, "DashScope task query returned invalid JSON"
        output = payload.get("output") if isinstance(payload, dict) else None
        status = str(
            (output.get("task_status") if isinstance(output, dict) else None)
            or (payload.get("task_status") if isinstance(payload, dict) else None)
            or ""
        ).upper()
        if status in {"SUCCEEDED", "SUCCESS"}:
            return payload, None
        if status in {"FAILED", "CANCELED", "CANCELLED", "UNKNOWN"}:
            message = ""
            if isinstance(payload, dict):
                message = str(payload.get("message") or "")
            if not message and isinstance(output, dict):
                message = str(output.get("message") or output.get("code") or "")
                if not message:
                    for result in output.get("results") or []:
                        if isinstance(result, dict) and (result.get("message") or result.get("code")):
                            message = str(result.get("message") or result.get("code"))
                            break
            return None, f"DashScope image task {task_id} {status.lower()}: {message or 'provider error'}"
        if time.monotonic() >= deadline:
            return None, (
                f"DashScope image task {task_id} timed out after {poll_timeout:g}s "
                f"(last status: {status or 'unknown'})"
            )
        time.sleep(max(0.0, poll_interval))


class DashScopeImageGeneratorTool(BaseTool):
    name: str = "DashScope image generator"
    description: str = "Generate or edit an image with Alibaba DashScope async image tasks."
    args_schema: type[BaseModel] = DashScopeImageSchema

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
        api_key = os.getenv("DASHSCOPE_API_KEY")
        if not api_key:
            return {"success": False, "error": "Missing required env var: DASHSCOPE_API_KEY"}
        if not str(prompt or "").strip():
            return {"success": False, "error": "prompt must not be empty"}

        model = (os.getenv("DASHSCOPE_IMAGE_MODEL") or DEFAULT_MODEL).strip()
        root = _api_root(os.getenv("DASHSCOPE_IMAGE_BASE_URL"))
        size = kwargs.pop("size", None)
        try:
            n = int(kwargs.pop("n", 1) or 1)
        except (TypeError, ValueError):
            n = 1
        timeout = float(kwargs.pop("timeout", 300))
        poll_timeout = float(kwargs.pop("poll_timeout", 600))
        poll_interval = float(kwargs.pop("poll_interval", 2.0))
        request_timeout = float(kwargs.pop("request_timeout", 60))
        download_timeout = float(kwargs.pop("download_timeout", timeout))
        reference_timeout = float(kwargs.pop("reference_timeout", 120))
        prompt_extend = bool(kwargs.pop("prompt_extend", True))
        watermark = bool(kwargs.pop("watermark", False))
        negative_prompt = kwargs.pop("negative_prompt", None)
        seed = kwargs.pop("seed", None)

        try:
            references = _normalize_references(reference_image_path, reference_image_paths)
            route = _route_for(model, references)
            resolved_size = _resolve_size(size, aspect_ratio, model, route)
            path, body = _build_body(
                route=route,
                model=model,
                prompt=prompt,
                size=resolved_size,
                n=n,
                references=references,
                reference_timeout=reference_timeout,
                prompt_extend=prompt_extend,
                watermark=watermark,
                negative_prompt=negative_prompt,
                seed=seed,
            )
            endpoint = f"{root}{path}"
            headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
            task_id: Optional[str] = None

            if route == "legacy_edit":
                logger.info("[dashscope-image] editing via %s (model=%s)", endpoint, model)
                response = requests.post(endpoint, headers=headers, json=body, timeout=timeout)
                if response.status_code >= 400:
                    return self._http_error(response)
                try:
                    result = response.json()
                except ValueError:
                    return {"success": False, "error": "DashScope image response was not valid JSON"}
            else:
                logger.info(
                    "[dashscope-image] creating async task via %s (model=%s, route=%s, references=%d)",
                    endpoint,
                    model,
                    route,
                    len(references),
                )
                response = requests.post(
                    endpoint,
                    headers={**headers, "X-DashScope-Async": "enable"},
                    json=body,
                    timeout=timeout,
                )
                if response.status_code >= 400:
                    return self._http_error(response)
                try:
                    created = response.json()
                except ValueError:
                    return {"success": False, "error": "DashScope image response was not valid JSON"}
                output = created.get("output") if isinstance(created, dict) else None
                task_id = output.get("task_id") if isinstance(output, dict) else None
                task_id = task_id or (created.get("task_id") if isinstance(created, dict) else None)
                if not task_id:
                    # Some compatible gateways return the image directly despite the async header.
                    inline, urls = _extract_image(created)
                    if inline or urls:
                        result = created
                    else:
                        message = _response_error_from_payload(created)
                        return {"success": False, "error": f"DashScope response did not contain a task_id: {message}"}
                else:
                    polled, error = _poll_task(
                        root,
                        str(task_id),
                        api_key,
                        poll_timeout,
                        poll_interval,
                        request_timeout,
                    )
                    if error:
                        return {"success": False, "error": error, "task_id": task_id}
                    result = polled or {}

            return self._finish(result, output_path, model, aspect_ratio, resolved_size, task_id, download_timeout)
        except (requests.RequestException, OSError, ValueError, binascii.Error) as exc:
            logger.warning("[dashscope-image] error: %s", exc)
            return {"success": False, "error": f"DashScope image error: {exc}"}
        except Exception as exc:  # noqa: BLE001
            logger.exception("[dashscope-image] unexpected error")
            return {"success": False, "error": f"DashScope image error: {exc.__class__.__name__}: {exc}"}

    @staticmethod
    def _http_error(response: requests.Response) -> dict[str, Any]:
        message = _response_error(response)
        logger.warning("[dashscope-image] request failed: HTTP %s: %s", response.status_code, message)
        return {
            "success": False,
            "error": f"DashScope image request failed: HTTP {response.status_code}: {message}",
            "status_code": response.status_code,
        }

    def _finish(
        self,
        result: Any,
        output_path: str,
        model: str,
        aspect_ratio: str,
        resolved_size: Optional[str],
        task_id: Optional[str],
        download_timeout: float,
    ) -> dict[str, Any]:
        inline, urls = _extract_image(result)
        image_bytes = inline
        image_url = urls[0] if urls else None
        if image_bytes is None and image_url:
            download = requests.get(image_url, timeout=download_timeout)
            download.raise_for_status()
            image_bytes = download.content
        if not image_bytes:
            return {"success": False, "error": "DashScope image response did not contain an image", "task_id": task_id}
        destination = Path(output_path).expanduser()
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(image_bytes)
        logger.info("[dashscope-image] saved image to %s", destination)
        return {
            "success": True,
            "provider": "dashscope",
            "model": model,
            "output_path": str(destination),
            "aspect_ratio": aspect_ratio,
            "size": resolved_size,
            "image_url": image_url,
            "image_urls": urls,
            "task_id": task_id,
        }


def _response_error_from_payload(payload: Any) -> str:
    if isinstance(payload, dict):
        error = payload.get("error")
        if isinstance(error, dict):
            return str(error.get("message") or error.get("code") or error)
        for key in ("message", "msg", "code"):
            if payload.get(key):
                return str(payload[key])
    return str(payload)[:500]
