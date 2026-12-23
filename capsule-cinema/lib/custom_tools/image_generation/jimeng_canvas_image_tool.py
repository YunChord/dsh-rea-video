"""Seedream image generation through the 即梦画布 CLI (``dreamina-canvas``).

The CLI owns login, the canvas, credits and the provider API.  This adapter
creates an image node (t2i or i2i), then follows the CLI's
quote -> confirm -> run -> wait -> download chain and returns the same
``{success, output_path, ...}`` shape as the other image adapters.
"""

from __future__ import annotations

import logging
import os
import re
import uuid
from pathlib import Path
from typing import Any, Optional, Sequence, Type

from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool
from src.jimeng_canvas_cli import (
    IMAGE_RATIOS,
    RATIO_FALLBACK,
    JimengCanvasCli,
    JimengCanvasError,
    PROVIDER,
    create_image_node,
    credit_ceiling,
    paid_generate,
    read_task,
    resolve_image_model,
    resolve_project_id,
    upload_resource,
)

logger = logging.getLogger(__name__)

ENGINE_ID = "jimeng-seedream"
IMAGE_RESOLUTION_ENV = "JIMENG_CANVAS_IMAGE_RESOLUTION"
DEFAULT_RESOLUTION = "2K"
MAX_REFERENCE_IMAGES = 10


class JimengCanvasImageSchema(BaseModel):
    prompt: str = Field(..., description="Image prompt")
    output_path: str = Field(..., description="Local output image path")
    aspect_ratio: str = Field("9:16", description="Output aspect ratio")
    quality: str = Field("high", description="Compatibility-only quality hint")
    size: Optional[str] = Field(None, description="Optional resolution hint such as 2K")
    resolution: Optional[str] = Field(None, description="Resolution from the model's whitelist")
    reference_image_path: Optional[str] = Field(None, description="Optional local or HTTPS reference image")
    reference_image_paths: Optional[list[str]] = Field(None, description="Up to 10 reference images")
    dry_run: bool = Field(False, description="Validate and return the request summary without paid calls")


def _normalize_ratio(aspect_ratio: str) -> str:
    value = str(aspect_ratio or "").strip()
    if value in IMAGE_RATIOS:
        return value
    mapped = RATIO_FALLBACK.get(value)
    if mapped:
        return mapped
    raise ValueError(
        f"Seedream 5.5 does not support ratio {value!r}; use one of {', '.join(IMAGE_RATIOS)}"
    )


def _references(reference_image_path: Optional[str], reference_image_paths: Optional[Sequence[str]]) -> list[str]:
    result: list[str] = []
    for value in ([reference_image_path] if reference_image_path else []) + list(reference_image_paths or []):
        text = str(value or "").strip()
        if text and text not in result:
            result.append(text)
    if len(result) > MAX_REFERENCE_IMAGES:
        raise ValueError(f"Seedream 5.5 accepts at most {MAX_REFERENCE_IMAGES} reference images")
    return result


def _resolution_value(resolution: Optional[str], size: Optional[str]) -> str:
    explicit = str(resolution or "").strip()
    if explicit:
        return explicit
    candidate = str(size or "").strip()
    if re.fullmatch(r"\d+(?:\.\d+)?[Kk]", candidate):
        return candidate
    return os.getenv(IMAGE_RESOLUTION_ENV, "").strip() or DEFAULT_RESOLUTION


class JimengCanvasImageGeneratorTool(BaseTool):
    name: str = "即梦画布 Seedream image generator"
    description: str = "Generate one image with Seedream 5.5 through the local dreamina-canvas CLI and save it locally."
    args_schema: Type[BaseModel] = JimengCanvasImageSchema
    engine_key: str = ENGINE_ID

    def _run(
        self,
        prompt: str,
        output_path: str,
        aspect_ratio: str = "9:16",
        quality: str = "high",
        size: Optional[str] = None,
        resolution: Optional[str] = None,
        reference_image_path: Optional[str] = None,
        reference_image_paths: Optional[list[str]] = None,
        dry_run: bool = False,
        **_: Any,
    ) -> dict[str, Any]:
        del quality
        try:
            text = str(prompt or "").strip()
            if not text:
                raise ValueError("prompt must not be empty")
            if not str(output_path or "").strip():
                raise ValueError("output_path is required")
            destination = Path(output_path).expanduser()
            destination.parent.mkdir(parents=True, exist_ok=True)
            task_path = destination.with_suffix(".task.json")
            existing = None if dry_run else read_task(task_path)
            generated: dict[str, Any] = {}
            project_id = ""
            node_id = ""
            canvas_url: Optional[str] = None
            if existing and existing.get("submitId"):
                model = str(existing.get("model") or resolve_image_model())
                ratio = str(existing.get("aspect_ratio") or _normalize_ratio(aspect_ratio))
                resolved = str(existing.get("resolution") or resolution or "").strip()
                if not resolved:
                    resolved = _resolution_value(None, size)
                mode = str(existing.get("generation_type") or "t2i")
                project_id = str(existing.get("projectId") or "")
                node_id = str(existing.get("nodeId") or "")
                cli = JimengCanvasCli()
                ceiling = credit_ceiling()
                generated = paid_generate(
                    cli,
                    engine=self.engine_key,
                    model=model,
                    project_id=project_id,
                    node_id=node_id,
                    destination=destination,
                    task_path=task_path,
                    ceiling=ceiling,
                )
            else:
                ratio = _normalize_ratio(aspect_ratio)
                refs = _references(reference_image_path, reference_image_paths)
                model = resolve_image_model()
                resolved = _resolution_value(resolution, size)
                mode = "i2i" if refs else "t2i"
                if dry_run:
                    return {
                        "success": True,
                        "dry_run": True,
                        "provider": PROVIDER,
                        "engine": self.engine_key,
                        "model": model,
                        "mode": mode,
                        "aspect_ratio": ratio,
                        "resolution": resolved,
                        "reference_count": len(refs),
                        "output_path": str(destination),
                    }
                ceiling = credit_ceiling()
                cli = JimengCanvasCli()
                project_id, canvas_url = resolve_project_id(cli)
                references = [upload_resource(cli, project_id, value) for value in refs]
                node_id = create_image_node(
                    cli,
                    project_id,
                    prompt=text,
                    model=model,
                    ratio=ratio,
                    resolution=resolved,
                    references=references,
                    title=f"Capsule Cinema image {uuid.uuid4().hex[:8]}",
                )
                generated = paid_generate(
                    cli,
                    engine=self.engine_key,
                    model=model,
                    project_id=project_id,
                    node_id=node_id,
                    destination=destination,
                    task_path=task_path,
                    ceiling=ceiling,
                    extra={
                        "generation_type": mode,
                        "aspect_ratio": ratio,
                        "resolution": resolved,
                    },
                )

            return {
                "success": True,
                "provider": PROVIDER,
                "engine": self.engine_key,
                "model": model,
                "output_path": generated.get("output_path", str(destination)),
                "aspect_ratio": ratio,
                "resolution": resolved,
                "mode": mode,
                "project_id": generated.get("project_id", project_id),
                "canvas_url": canvas_url,
                "node_id": generated.get("node_id", node_id),
                "submit_id": generated.get("submit_id"),
                "task_id": generated.get("submit_id"),
                "resource_ids": generated.get("resource_ids", []),
                "usage": generated.get("quote"),
                "resumed": bool(generated.get("resumed")),
            }
        except JimengCanvasError as exc:
            return exc.as_result(engine=self.engine_key)
        except Exception as exc:  # noqa: BLE001 - adapters must not raise
            return {
                "success": False,
                "provider": PROVIDER,
                "engine": self.engine_key,
                "error": f"即梦画布图片生成失败: {exc}",
            }
