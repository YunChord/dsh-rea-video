"""Seedance video generation through the 即梦画布 CLI (``dreamina-canvas``).

One implementation serves Seedance 2.5 and 2.0.  The CLI owns login, the
canvas, credits and the provider API.  Reference images/videos/audios are
registered with ``resource upload`` and passed as ``res:<id>`` references.

Generation modes follow the CLI's public vocabulary:

* ``text_to_video`` -> ``t2v``
* single-image / multimodal reference -> ``m2v``
* two ordered frames -> ``first_last_frame``
"""

from __future__ import annotations

import json
import logging
import os
import uuid
from pathlib import Path
from typing import Any, Optional, Sequence, Type

from pydantic import BaseModel, Field

from custom_tools.audio_generation.base_tool_compat import BaseTool
from src.jimeng_canvas_cli import (
    PROVIDER,
    RATIO_FALLBACK,
    VIDEO_RATIOS,
    JimengCanvasCli,
    JimengCanvasError,
    create_video_node,
    credit_ceiling,
    paid_generate,
    read_task,
    resolve_project_id,
    resolve_video_model,
    upload_resource,
)
from src.video_engines import require_engine_spec
from .output_dir_utils import default_video_output_dir, resolve_video_output_dir
from .reference_media import check_durations

logger = logging.getLogger(__name__)

DEFAULT_OUTPUT_DIR = default_video_output_dir("jimeng_canvas")
VIDEO_RESOLUTION_ENV = "JIMENG_CANVAS_VIDEO_RESOLUTION"
DEFAULT_RESOLUTION = "720p"
GENERATION_TYPES = ("text_to_video", "image_to_video", "first_last_frame", "multimodal")


class JimengCanvasVideoSchema(BaseModel):
    prompt: str = Field(..., description="Video prompt; describe camera/subject motion")
    generation_type: str = Field(
        "text_to_video",
        description="text_to_video, image_to_video, first_last_frame, or multimodal",
    )
    output_dir: str = Field(DEFAULT_OUTPUT_DIR, description="Local output directory")
    output_path: Optional[str] = Field(None, description="Exact local output path")
    image_path: Optional[str] = Field(None, description="Single input image")
    image_paths: Optional[list[str]] = Field(None, description="Reference images")
    first_frame_path: Optional[str] = Field(None, description="First-frame image")
    last_frame_path: Optional[str] = Field(None, description="Last-frame image")
    start_image_path: Optional[str] = Field(None, description="Compatibility alias for first frame")
    end_image_path: Optional[str] = Field(None, description="Compatibility alias for last frame")
    images: Optional[list[str]] = Field(None, description="Ordered frame images or compatibility reference list")
    video_paths: Optional[list[str]] = Field(None, description="Reference videos")
    audio_paths: Optional[list[str]] = Field(None, description="Reference audios")
    aspect_ratio: str = Field("9:16", description="Aspect ratio when the model accepts an explicit ratio")
    resolution: Optional[str] = Field(None, description="Resolution from the model's whitelist")
    duration: Optional[int | str] = Field(None, description="Whole seconds within the model's duration range")
    task_id: Optional[str] = Field(None, description="Existing submit id to resume")
    max_wait: Optional[int] = Field(None, description="Maximum seconds to wait for this generation")
    poll_interval: Optional[int] = Field(None, description="Seconds between status polls")
    dry_run: bool = Field(False, description="Validate and return the request summary without paid calls")


def _unique(values: Sequence[Optional[str]]) -> list[str]:
    result: list[str] = []
    for value in values:
        text = str(value or "").strip()
        if text and text not in result:
            result.append(text)
    return result


def _video_ratio(value: str, spec) -> Optional[str]:
    text = str(value or "").strip()
    if not text or text.lower() in ("adaptive", "auto"):
        return None
    candidate = text if text in VIDEO_RATIOS else RATIO_FALLBACK.get(text)
    if not candidate:
        raise ValueError(
            f"{spec.key} does not support ratio {text!r}; use one of {', '.join(VIDEO_RATIOS)}"
        )
    allowed = {str(item).lower() for item in spec.cap("aspect_ratios", [])}
    if allowed and candidate.lower() not in allowed:
        raise ValueError(f"{spec.key} does not support ratio {candidate!r}")
    return candidate


def _plan_references(
    *,
    generation_type: str,
    image_path: Optional[str],
    image_paths: Optional[Sequence[str]],
    first_frame_path: Optional[str],
    last_frame_path: Optional[str],
    start_image_path: Optional[str],
    end_image_path: Optional[str],
    images: Optional[Sequence[str]],
    video_paths: Optional[Sequence[str]],
    audio_paths: Optional[Sequence[str]],
) -> tuple[str, list[str], list[str], list[str]]:
    legacy = list(images or [])
    image_list = list(image_paths or [])
    videos = _unique(list(video_paths or []))
    audios = _unique(list(audio_paths or []))

    if generation_type == "text_to_video":
        if _unique([image_path, first_frame_path, last_frame_path, start_image_path, end_image_path, *image_list, *legacy, *videos, *audios]):
            raise ValueError("text_to_video does not accept media references")
        return "t2v", [], [], []

    if generation_type == "image_to_video":
        first = image_path or start_image_path or first_frame_path or (legacy[0] if legacy else None) or (image_list[0] if image_list else None)
        if not first:
            raise ValueError("image_to_video requires an input image")
        references = _unique([first, image_path, start_image_path, first_frame_path, *image_list, *legacy])
        return "m2v", references, videos, audios

    if generation_type == "first_last_frame":
        first = start_image_path or first_frame_path or image_path or (legacy[0] if legacy else None) or (image_list[0] if image_list else None)
        last = end_image_path or last_frame_path or (legacy[1] if len(legacy) > 1 else None) or (image_list[1] if len(image_list) > 1 else None)
        if not first:
            raise ValueError("first_last_frame requires a first-frame image")
        extras = [item for item in [*image_list, *legacy] if item not in {first, last}]
        if extras or videos or audios:
            raise ValueError("first_last_frame accepts only one or two frame images")
        if last:
            return "first_last_frame", [first, last], [], []
        return "m2v", [first], [], []

    if generation_type == "multimodal":
        references = _unique([image_path, *image_list, *legacy])
        if not references and not videos and not audios:
            raise ValueError("multimodal requires at least one reference image, video or audio")
        return "m2v", references, videos, audios

    raise ValueError(f"Unsupported generation_type: {generation_type}")


class JimengCanvasVideoBaseTool(BaseTool):
    name: str = "即梦画布 Seedance video generator"
    description: str = "Generate one video through the local dreamina-canvas CLI and download it locally."
    args_schema: Type[BaseModel] = JimengCanvasVideoSchema
    engine_key: str = ""
    default_model: str = ""

    def _run(
        self,
        prompt: str,
        generation_type: str = "text_to_video",
        output_dir: str = DEFAULT_OUTPUT_DIR,
        output_path: Optional[str] = None,
        image_path: Optional[str] = None,
        image_paths: Optional[list[str]] = None,
        first_frame_path: Optional[str] = None,
        last_frame_path: Optional[str] = None,
        start_image_path: Optional[str] = None,
        end_image_path: Optional[str] = None,
        images: Optional[list[str]] = None,
        video_paths: Optional[list[str]] = None,
        audio_paths: Optional[list[str]] = None,
        aspect_ratio: str = "9:16",
        resolution: Optional[str] = None,
        duration: Optional[int | str] = None,
        task_id: Optional[str] = None,
        max_wait: Optional[int] = None,
        poll_interval: Optional[int] = None,
        dry_run: bool = False,
        **extra: Any,
    ) -> dict[str, Any]:
        del extra
        spec = require_engine_spec(self.engine_key)
        try:
            text = str(prompt or "").strip()
            if not text:
                raise ValueError("prompt is required")
            generation_type = str(generation_type or "text_to_video").strip().lower()
            if generation_type not in GENERATION_TYPES:
                raise ValueError(
                    f"Unsupported generation_type: {generation_type}. Use one of {', '.join(GENERATION_TYPES)}"
                )
            resolved_dir = resolve_video_output_dir(output_dir, output_path, DEFAULT_OUTPUT_DIR, ())
            destination = (
                Path(output_path).expanduser()
                if output_path
                else Path(resolved_dir) / f"jimeng_{uuid.uuid4().hex[:12]}.mp4"
            )
            destination.parent.mkdir(parents=True, exist_ok=True)
            task_path = destination.with_suffix(".task.json")
            existing = None if dry_run else read_task(task_path)
            if existing and existing.get("submitId"):
                model = str(existing.get("model") or self.default_model)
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
                    timeout=max_wait if max_wait else None,
                    poll=poll_interval if poll_interval else None,
                )
                return {
                    "success": True,
                    "provider": PROVIDER,
                    "engine": self.engine_key,
                    "model": model,
                    "generation_type": str(existing.get("generation_type") or generation_type),
                    "mode": existing.get("mode"),
                    "output_path": generated.get("output_path", str(destination)),
                    "ratio": existing.get("ratio"),
                    "resolution": existing.get("resolution"),
                    "duration": existing.get("duration"),
                    "project_id": generated.get("project_id", project_id),
                    "node_id": generated.get("node_id", node_id),
                    "submit_id": generated.get("submit_id"),
                    "task_id": generated.get("submit_id"),
                    "resource_ids": generated.get("resource_ids", []),
                    "usage": generated.get("quote"),
                    "resumed": bool(generated.get("resumed")),
                }
            mode, image_refs, video_refs, audio_refs = _plan_references(
                generation_type=generation_type,
                image_path=image_path,
                image_paths=image_paths,
                first_frame_path=first_frame_path,
                last_frame_path=last_frame_path,
                start_image_path=start_image_path,
                end_image_path=end_image_path,
                images=images,
                video_paths=video_paths,
                audio_paths=audio_paths,
            )
            for kind, values in (("image", image_refs), ("video", video_refs), ("audio", audio_refs)):
                limit = spec.max_references(kind)
                if len(values) > limit:
                    raise ValueError(f"{spec.key} supports at most {limit} reference {kind}s (got {len(values)})")
            if audio_refs and not image_refs and not video_refs and not spec.cap("audio_only_reference", False):
                raise ValueError(f"{spec.key} audio references require at least one image or video")
            check_durations(
                video_refs,
                kind="video",
                per_item_range=spec.cap("reference_video_seconds"),
                max_total=spec.cap("max_reference_video_total_seconds"),
            )
            check_durations(
                audio_refs,
                kind="audio",
                per_item_range=spec.cap("reference_audio_seconds"),
                max_total=spec.cap("max_reference_audio_total_seconds"),
            )
            if duration is None or str(duration).strip() in ("", "-1", "auto", "automatic"):
                duration_value = spec.cap("default_duration", 5)
            else:
                duration_value = duration
            resolved_duration = spec.validate_duration(duration_value)
            resolved_resolution = str(
                resolution or os.getenv(VIDEO_RESOLUTION_ENV, "").strip() or DEFAULT_RESOLUTION
            ).strip().lower()
            allowed_resolutions = {str(item).lower() for item in spec.cap("resolutions", [])}
            if allowed_resolutions and resolved_resolution not in allowed_resolutions:
                raise ValueError(
                    f"{spec.key} does not support resolution {resolution!r}; use one of {', '.join(sorted(allowed_resolutions))}"
                )
            ratio = _video_ratio(aspect_ratio, spec) if mode in ("t2v", "m2v") else None

            references = image_refs + video_refs + audio_refs

            if dry_run:
                return {
                    "success": True,
                    "dry_run": True,
                    "provider": PROVIDER,
                    "engine": self.engine_key,
                    "model": self.default_model,
                    "generation_type": generation_type,
                    "mode": mode,
                    "ratio": ratio,
                    "resolution": resolved_resolution,
                    "duration": resolved_duration,
                    "reference_count": len(references),
                    "output_path": str(destination),
                }

            ceiling = credit_ceiling()
            cli = JimengCanvasCli()
            project_id, canvas_url = resolve_project_id(cli)
            model = resolve_video_model(cli, self.engine_key)
            if not model:
                raise JimengCanvasError(
                    f"无法解析 {self.engine_key} 的即梦画布视频模型。",
                    code="model-unresolved",
                )
            uploaded = [upload_resource(cli, project_id, value) for value in references]
            node_id = create_video_node(
                cli,
                project_id,
                prompt=text,
                model=model,
                mode=mode,
                duration=resolved_duration,
                resolution=resolved_resolution,
                ratio=ratio,
                references=uploaded,
                title=f"Capsule Cinema video {uuid.uuid4().hex[:8]}",
            )
            if task_id and not task_path.is_file():
                # A caller may only know the submit id; still try to resume by it.
                task_path.write_text(
                    json.dumps(
                        {
                            "schema": "jimeng-canvas.task.v1",
                            "provider": PROVIDER,
                            "engine": self.engine_key,
                            "model": model,
                            "projectId": project_id,
                            "nodeId": node_id,
                            "submitId": task_id,
                            "outputPath": str(destination),
                            "createdAt": 0,
                            "status": "submitted",
                        },
                        ensure_ascii=False,
                        indent=2,
                    )
                    + "\n",
                    encoding="utf-8",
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
                timeout=max_wait if max_wait else None,
                poll=poll_interval if poll_interval else None,
                extra={
                    "generation_type": generation_type,
                    "mode": mode,
                    "ratio": ratio,
                    "resolution": resolved_resolution,
                    "duration": resolved_duration,
                },
            )
            return {
                "success": True,
                "provider": PROVIDER,
                "engine": self.engine_key,
                "model": model,
                "generation_type": generation_type,
                "mode": mode,
                "output_path": generated.get("output_path", str(destination)),
                "ratio": ratio,
                "resolution": resolved_resolution,
                "duration": resolved_duration,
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
                "error": f"即梦画布视频生成失败: {exc}",
            }


class JimengSeedance25VideoGeneratorTool(JimengCanvasVideoBaseTool):
    name: str = "即梦画布 Seedance 2.5 video generator"
    description: str = "Generate a Seedance 2.5 video through the local dreamina-canvas CLI."
    engine_key: str = "jimeng-seedance2.5"
    default_model: str = "seedance_2.5"


class JimengSeedance20VideoGeneratorTool(JimengCanvasVideoBaseTool):
    name: str = "即梦画布 Seedance 2.0 video generator"
    description: str = "Generate a Seedance 2.0 video through the local dreamina-canvas CLI."
    engine_key: str = "jimeng-seedance2.0"
    default_model: str = "seedance_2.0_vip"
