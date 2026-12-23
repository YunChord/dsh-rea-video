"""Shared runner for the 即梦画布 CLI (``dreamina-canvas``).

The CLI owns authentication (browser OAuth), the canvas, credits and the
provider API.  This module only shells out to it, reads its JSON envelope and
keeps the small amount of non-secret state needed to resume a task:

* the plugin-dedicated canvas id (unless ``JIMENG_CANVAS_PROJECT_ID`` is set);
* uploaded reference resources keyed by file hash;
* per-output task files with ``projectId`` / ``nodeId`` / ``submitId``.

Paid generation always follows the CLI's quote -> confirm -> run chain.  The
short-lived ``creditConfirmationToken`` is kept in memory only and is never
written to disk or returned in an error message.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Optional, Sequence

logger = logging.getLogger("jimeng_canvas")

PROVIDER = "jimeng_canvas"

BIN_ENV = "JIMENG_CANVAS_BIN"
PROJECT_ENV = "JIMENG_CANVAS_PROJECT_ID"
CEILING_ENV = "JIMENG_CANVAS_CREDIT_CEILING"
TIMEOUT_ENV = "JIMENG_CANVAS_TIMEOUT_SECONDS"
POLL_ENV = "JIMENG_CANVAS_POLL_INTERVAL_SECONDS"
IMAGE_MODEL_ENV = "JIMENG_CANVAS_IMAGE_MODEL"
IMAGE_RESOLUTION_ENV = "JIMENG_CANVAS_IMAGE_RESOLUTION"
VIDEO_RESOLUTION_ENV = "JIMENG_CANVAS_VIDEO_RESOLUTION"
SEEDANCE20_MODEL_ENV = "JIMENG_CANVAS_SEEDANCE20_MODEL"
SEEDANCE25_MODEL_ENV = "JIMENG_CANVAS_SEEDANCE25_MODEL"

DEFAULT_CANVAS_NAME = "Capsule Cinema"
DEFAULT_IMAGE_MODEL = "seedream_5.5"
DEFAULT_IMAGE_RESOLUTION = "2K"
DEFAULT_VIDEO_RESOLUTION = "720p"
DEFAULT_SEEDANCE25_MODEL = "seedance_2.5"
DEFAULT_SEEDANCE20_MODEL = "seedance_2.0_vip"
DEFAULT_TIMEOUT_SECONDS = 1800
DEFAULT_POLL_SECONDS = 5

IMAGE_RATIOS = ("1:1", "3:4", "4:3", "16:9", "9:16", "2:3", "3:2", "21:9")
VIDEO_RATIOS = ("1:1", "3:4", "16:9", "4:3", "9:16", "21:9")
RATIO_FALLBACK = {
    "4:5": "3:4",
    "5:4": "4:3",
    "2:1": "21:9",
    "1:2": "9:16",
    "9:21": "9:16",
    "3:1": "21:9",
    "1:3": "9:16",
    "16:10": "3:2",
    "10:16": "2:3",
}

SUCCESS_STATES = {"success", "succeeded", "done", "completed"}
FAILED_STATES = {"fail", "failed", "error", "canceled", "cancelled", "expired", "rejected"}


class JimengCanvasError(RuntimeError):
    """A user-facing 即梦画布 CLI failure, optionally carrying task identity."""

    def __init__(
        self,
        message: str,
        *,
        exit_code: Optional[int] = None,
        code: Optional[str] = None,
        submit_id: Optional[str] = None,
        node_id: Optional[str] = None,
        project_id: Optional[str] = None,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.exit_code = exit_code
        self.code = code
        self.submit_id = submit_id
        self.node_id = node_id
        self.project_id = project_id
        self.details = details

    def as_result(self, **extra: Any) -> dict[str, Any]:
        result: dict[str, Any] = {"success": False, "provider": PROVIDER, "error": str(self)}
        for key, value in (
            ("exit_code", self.exit_code),
            ("error_code", self.code),
            ("submit_id", self.submit_id),
            ("node_id", self.node_id),
            ("project_id", self.project_id),
        ):
            if value is not None:
                result[key] = value
        if self.submit_id is not None:
            result.setdefault("task_id", self.submit_id)
        if self.details:
            result["details"] = self.details
        result.update(extra)
        return result


@dataclass
class CliResult:
    code: int
    stdout: str
    stderr: str
    data: Any = None
    error: Optional[dict[str, Any]] = None
    command: str = ""


# ---------------------------------------------------------------------------
# Environment and small filesystem helpers
# ---------------------------------------------------------------------------

def _env(name: str) -> str:
    return os.getenv(name, "").strip()


def _env_int(name: str, default: int, *, minimum: int = 1) -> int:
    raw = _env(name)
    if not raw:
        return default
    try:
        value = int(float(raw))
    except ValueError:
        return default
    return value if value >= minimum else default


def timeout_seconds() -> int:
    return _env_int(TIMEOUT_ENV, DEFAULT_TIMEOUT_SECONDS)


def poll_seconds() -> int:
    return _env_int(POLL_ENV, DEFAULT_POLL_SECONDS)


def credit_ceiling() -> int:
    raw = _env(CEILING_ENV)
    if not raw:
        raise JimengCanvasError(
            "未设置本次积分上限：请在「确认并生成」里填写上限，或设置 JIMENG_CANVAS_CREDIT_CEILING 后再试。",
            code="credit-ceiling-missing",
        )
    try:
        value = int(float(raw))
    except ValueError as exc:
        raise JimengCanvasError(
            f"JIMENG_CANVAS_CREDIT_CEILING 必须是正整数：{raw!r}", code="credit-ceiling-invalid"
        ) from exc
    if value <= 0:
        raise JimengCanvasError(
            "JIMENG_CANVAS_CREDIT_CEILING 必须大于 0；未设置上限时不会提交付费生成。",
            code="credit-ceiling-invalid",
        )
    return value


def runtime_root() -> Path:
    configured = _env("DSH_CAPSULE_CINEMA_ROOT")
    if configured:
        return Path(configured).expanduser()
    return Path(__file__).resolve().parents[2]


def state_dir() -> Path:
    return runtime_root() / "state" / "jimeng-canvas"


def _canvas_state_file() -> Path:
    return state_dir() / "canvas.json"


def _resource_state_file(digest: str) -> Path:
    return state_dir() / "resources" / f"{digest}.json"


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _write_json_atomic(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"{path.name}.{os.getpid()}.{uuid.uuid4().hex}.tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _unique(values: Iterable[Optional[str]]) -> list[str]:
    result: list[str] = []
    for value in values:
        text = str(value or "").strip()
        if text and text not in result:
            result.append(text)
    return result


# ---------------------------------------------------------------------------
# CLI invocation
# ---------------------------------------------------------------------------

def find_binary() -> str:
    configured = _env(BIN_ENV)
    if configured:
        candidate = Path(configured).expanduser()
        if candidate.is_file():
            return str(candidate)
        found = shutil.which(configured)
        if found:
            return found
        raise JimengCanvasError(
            f"{BIN_ENV} 指向的 dreamina-canvas 不存在：{configured}",
            code="cli-not-found",
        )
    names = ["dreamina-canvas"] + (["dreamina-canvas.exe"] if os.name == "nt" else [])
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    home = Path.home()
    for base in (home / ".local" / "bin", home / "bin"):
        for name in names:
            candidate = base / name
            if candidate.is_file() and (os.name == "nt" or os.access(candidate, os.X_OK)):
                return str(candidate)
    raise JimengCanvasError(
        "未找到 dreamina-canvas CLI。请先安装并登录：\n"
        "  macOS/Linux: curl -fsSL https://jimeng.jianying.com/canvas-cli/install.sh | bash\n"
        "  Windows PowerShell: irm https://jimeng.jianying.com/canvas-cli/install.ps1 | iex\n"
        "  然后运行: dreamina-canvas auth login",
        code="cli-not-found",
    )


def _extract_json(text: str) -> Any:
    stripped = (text or "").strip()
    if not stripped:
        return None
    try:
        return json.loads(stripped)
    except ValueError:
        pass
    for line in reversed(stripped.splitlines()):
        line = line.strip()
        if line.startswith("{") and line.endswith("}"):
            try:
                return json.loads(line)
            except ValueError:
                continue
    decoder = json.JSONDecoder()
    for index, character in enumerate(stripped):
        if character != "{":
            continue
        try:
            value, _ = decoder.raw_decode(stripped[index:])
            return value
        except ValueError:
            continue
    return None


def _command_label(args: Sequence[Any]) -> str:
    words: list[str] = []
    for item in args:
        text = str(item)
        if text.startswith("-"):
            break
        words.append(text)
        if len(words) >= 3:
            break
    return " ".join(words)


def _deep_find(value: Any, keys: Sequence[str]) -> Any:
    if isinstance(value, dict):
        for key in keys:
            found = value.get(key)
            if found not in (None, ""):
                return found
        for item in value.values():
            found = _deep_find(item, keys)
            if found not in (None, ""):
                return found
    elif isinstance(value, list):
        for item in value:
            found = _deep_find(item, keys)
            if found not in (None, ""):
                return found
    return None


def _error_from_result(result: CliResult, context: str = "", *, redact: Sequence[str] = ()) -> JimengCanvasError:
    error = result.error if isinstance(result.error, dict) else {}
    code = error.get("code") or error.get("errorCode")
    message = error.get("message") or error.get("msg") or ""
    if not message:
        raw = (result.stderr or result.stdout or "").strip()
        payload = _extract_json(raw)
        if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
            nested = payload["error"]
            code = code or nested.get("code")
            message = nested.get("message") or nested.get("msg") or ""
        if not message:
            message = raw
    message = str(message or "")
    for secret in redact:
        if secret:
            message = message.replace(str(secret), "***")
    message = re.sub(r"\s+", " ", message).strip()
    if len(message) > 1200:
        message = message[:1200] + "…"
    if result.code == 11:
        hint = "（需要登录：在终端运行 dreamina-canvas auth login，然后在「渠道与环境」刷新状态）"
    elif result.code == 10:
        hint = "（需要积分确认：请检查本次积分上限后重试）"
    elif result.code == 13:
        hint = "（被账号或权限策略阻断）"
    elif result.code == 20:
        hint = "（操作尚未完成；保留原任务身份继续查询，不要重新提交）"
    else:
        hint = ""
    label = f"dreamina-canvas {context}".strip()
    detail = f"（退出码 {result.code}{', ' + str(code) if code else ''}）"
    text = f"{label} 失败{detail}: {message}{hint}" if message else f"{label} 失败{detail}{hint}"
    return JimengCanvasError(text, exit_code=result.code, code=str(code) if code else None)


class JimengCanvasCli:
    """Thin wrapper around ``dreamina-canvas --format json``."""

    def __init__(self, binary: Optional[str] = None) -> None:
        self.binary = binary or find_binary()

    def run(self, args: Sequence[Any], *, timeout: int = 120, assume_yes: bool = False) -> CliResult:
        command = _command_label(args)
        argv = [self.binary, "--format", "json", "--non-interactive"]
        if assume_yes:
            argv.append("--yes")
        argv.extend(str(item) for item in args)
        try:
            completed = subprocess.run(
                argv,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
            )
        except FileNotFoundError as exc:
            raise JimengCanvasError(
                f"无法执行 dreamina-canvas（{self.binary}）：请确认 CLI 已安装并在 PATH 或 {BIN_ENV} 中。",
                code="cli-not-found",
            ) from exc
        except subprocess.TimeoutExpired as exc:
            raise JimengCanvasError(
                f"dreamina-canvas {command} 超时（{timeout}s）；如已提交生成，请用原任务记录继续查询，不要重复提交。",
                code="cli-timeout",
            ) from exc
        stdout = completed.stdout or ""
        stderr = completed.stderr or ""
        payload = _extract_json(stdout)
        if payload is None:
            payload = _extract_json(stderr)
        data = payload.get("data") if isinstance(payload, dict) else None
        error = payload.get("error") if isinstance(payload, dict) else None
        return CliResult(
            code=int(completed.returncode),
            stdout=stdout,
            stderr=stderr,
            data=data,
            error=error if isinstance(error, dict) else None,
            command=command,
        )

    def run_checked(
        self,
        args: Sequence[Any],
        *,
        timeout: int = 120,
        assume_yes: bool = False,
        context: str = "",
    ) -> Any:
        result = self.run(args, timeout=timeout, assume_yes=assume_yes)
        if result.code == 0:
            if result.data is None and result.error is None:
                return {}
            if result.data is not None:
                return result.data
        raise _error_from_result(result, context)


# ---------------------------------------------------------------------------
# Canvas, resources and models
# ---------------------------------------------------------------------------

def read_canvas_state() -> dict[str, Any]:
    value = _read_json(_canvas_state_file())
    return value if isinstance(value, dict) else {}


def resolve_project_id(cli: JimengCanvasCli) -> tuple[str, Optional[str]]:
    """Return ``(projectId, webUrl)``.

    A configured ``JIMENG_CANVAS_PROJECT_ID`` wins and is validated without
    switching the CLI's current canvas.  Otherwise one plugin-dedicated canvas
    is created lazily and reused across tasks.
    """

    configured = _env(PROJECT_ENV)
    if configured:
        result = cli.run(
            ["node", "ls", "--project-id", configured, "--limit", "1"],
            timeout=60,
            assume_yes=True,
        )
        if result.code != 0:
            error = _error_from_result(result, f"检查指定画布 {configured}")
            error.project_id = configured
            raise error
        return configured, None

    state = read_canvas_state()
    project_id = str(state.get("projectId") or "").strip()
    pending = bool(project_id) and state.get("created") is False
    if project_id and not pending:
        return project_id, (state.get("webUrl") if isinstance(state.get("webUrl"), str) else None)

    created_at = state.get("createdAt") if isinstance(state.get("createdAt"), int) else int(time.time())
    if not project_id:
        project_id = str(uuid.uuid4())
        _write_json_atomic(
            _canvas_state_file(),
            {
                "projectId": project_id,
                "name": DEFAULT_CANVAS_NAME,
                "created": False,
                "createdAt": created_at,
            },
        )
    data = cli.run_checked(
        ["canvas", "create", DEFAULT_CANVAS_NAME, "--project-id", project_id],
        timeout=180,
        assume_yes=True,
        context="创建即梦画布",
    )
    project = data.get("project") if isinstance(data, dict) else None
    if not isinstance(project, dict):
        project = data.get("canvas") if isinstance(data, dict) else {}
    project = project if isinstance(project, dict) else {}
    returned = project.get("projectId") or (data.get("projectId") if isinstance(data, dict) else None)
    if returned and str(returned) != project_id:
        raise JimengCanvasError(
            f"canvas create 返回的 projectId（{returned}）与请求的（{project_id}）不一致，已停止。",
            code="canvas-contract",
            project_id=project_id,
        )
    web_url = project.get("webUrl") or (data.get("webUrl") if isinstance(data, dict) else None)
    _write_json_atomic(
        _canvas_state_file(),
        {
            "projectId": project_id,
            "name": DEFAULT_CANVAS_NAME,
            "webUrl": web_url,
            "created": True,
            "createdAt": created_at,
        },
    )
    return project_id, (str(web_url) if web_url else None)


def wait_resource_ready(
    cli: JimengCanvasCli,
    project_id: str,
    resource_id: str,
    *,
    timeout: int = 180,
    poll: int = 3,
) -> None:
    deadline = time.monotonic() + timeout
    while True:
        result = cli.run(
            ["resource", "get", resource_id, "--project-id", project_id],
            timeout=60,
            assume_yes=True,
        )
        if result.code == 11:
            raise _error_from_result(result, "查询参考素材")
        if result.code == 0:
            data = result.data if isinstance(result.data, dict) else {}
            resource = data.get("resource") if isinstance(data.get("resource"), dict) else data
            status = str(resource.get("status") or "").lower()
            if status in ("success", "succeeded", "ready"):
                return
            if status in ("failed", "fail", "error"):
                raise JimengCanvasError(
                    f"参考素材 {resource_id} 处理失败。", code="resource-failed", project_id=project_id
                )
            if not status:
                return
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise JimengCanvasError(
                f"参考素材 {resource_id} 在 {timeout}s 内未就绪。",
                code="resource-timeout",
                project_id=project_id,
            )
        time.sleep(min(poll, max(0.1, remaining)))


def upload_resource(cli: JimengCanvasCli, project_id: str, value: Optional[str]) -> str:
    """Register a local file or URL on the canvas and return ``res:<id>``."""

    text = str(value or "").strip()
    if not text:
        raise JimengCanvasError("参考素材路径为空。", code="reference-missing")
    if text.startswith(("res:", "node:")):
        return text

    if text.startswith(("http://", "https://")):
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        upload_args = [
            "resource", "upload",
            "--source-url", text,
            "--import-kind", "external_generated",
        ]
    else:
        path = Path(text).expanduser()
        if not path.is_file():
            raise JimengCanvasError(f"参考素材不存在：{path}", code="reference-missing")
        digest = _sha256_file(path)
        upload_args = [
            "resource", "upload",
            "--file", str(path.resolve()),
            "--import-kind", "local_upload",
        ]

    cache_path = _resource_state_file(digest)
    cached = _read_json(cache_path)
    if (
        isinstance(cached, dict)
        and cached.get("projectId") == project_id
        and cached.get("resourceId")
    ):
        if cached.get("confirmed") is True:
            return f"res:{cached['resourceId']}"
        # A previous upload was interrupted/ambiguous; reuse its idempotency id.
        resource_id = str(cached["resourceId"])
    else:
        resource_id = str(uuid.uuid4())
        _write_json_atomic(
            cache_path,
            {
                "projectId": project_id,
                "resourceId": resource_id,
                "source": text,
                "confirmed": False,
            },
        )
    data = cli.run_checked(
        [*upload_args, "--project-id", project_id, "--resource-id", resource_id],
        timeout=300,
        assume_yes=True,
        context="上传参考素材",
    )

    returned = None
    if isinstance(data, dict):
        returned = data.get("resourceId")
        resource = data.get("resource")
        if not returned and isinstance(resource, dict):
            returned = resource.get("resourceId")
    returned = str(returned or resource_id)
    wait_resource_ready(cli, project_id, returned, poll=min(3, poll_seconds()))
    _write_json_atomic(
        cache_path,
        {
            "projectId": project_id,
            "resourceId": returned,
            "source": text,
            "confirmed": True,
        },
    )
    return f"res:{returned}"


def _model_records(data: Any) -> list[dict[str, Any]]:
    candidates: Any = data
    if isinstance(data, dict):
        for key in ("models", "items", "list", "records"):
            if isinstance(data.get(key), list):
                candidates = data[key]
                break
        else:
            candidates = [data]
    if not isinstance(candidates, list):
        return []
    return [item for item in candidates if isinstance(item, dict)]


def _model_canonical(record: dict[str, Any]) -> str:
    for key in ("model", "modelId", "model_id", "id", "value", "token"):
        value = record.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _model_text(record: dict[str, Any]) -> str:
    parts: list[str] = []
    for key in ("name", "displayName", "display_name", "title", "label", "model", "modelId", "id", "aliases"):
        value = record.get(key)
        if isinstance(value, str):
            parts.append(value)
        elif isinstance(value, list):
            parts.extend(str(item) for item in value if isinstance(item, (str, int, float)))
    return " ".join(parts).lower()


def _pick_model(records: Sequence[dict[str, Any]], terms: Sequence[str], exclude: Sequence[str]) -> str:
    best: tuple[int, str] | None = None
    for record in records:
        text = _model_text(record)
        if any(word in text for word in exclude):
            continue
        score = sum(1 for word in terms if word in text)
        if score <= 0:
            continue
        canonical = _model_canonical(record)
        if not canonical:
            continue
        if best is None or score > best[0]:
            best = (score, canonical)
    return best[1] if best else ""


def resolve_image_model() -> str:
    return _env(IMAGE_MODEL_ENV) or DEFAULT_IMAGE_MODEL


def resolve_video_model(cli: JimengCanvasCli, engine: str) -> str:
    if engine == "jimeng-seedance2.5":
        return _env(SEEDANCE25_MODEL_ENV) or DEFAULT_SEEDANCE25_MODEL
    if engine == "jimeng-seedance2.0":
        override = _env(SEEDANCE20_MODEL_ENV)
        if override:
            return override
        try:
            data = cli.run_checked(
                ["model", "list", "--type", "video"],
                timeout=60,
                assume_yes=True,
                context="查询视频模型",
            )
        except JimengCanvasError:
            return DEFAULT_SEEDANCE20_MODEL
        records = _model_records(data)
        excluded = ("fast", "mini", "flash", "draft", "sample", "样片")
        chosen = _pick_model(
            records,
            ("seedance 2.0 vip", "seedance_2.0_vip", "seedance2.0_vip", "seedance 2.0 pro"),
            excluded,
        )
        if not chosen:
            chosen = _pick_model(records, ("seedance 2.0", "seedance_2.0", "seedance2.0"), excluded)
        return chosen or DEFAULT_SEEDANCE20_MODEL
    return ""


# ---------------------------------------------------------------------------
# Node creation
# ---------------------------------------------------------------------------

def _extract_node_id(data: Any) -> str:
    if isinstance(data, dict):
        node = data.get("node")
        if isinstance(node, dict):
            node_id = node.get("nodeId") or node.get("node_id")
            if isinstance(node_id, str) and node_id:
                return node_id
        for key in ("nodeId", "node_id"):
            value = data.get(key)
            if isinstance(value, str) and value:
                return value
    found = _deep_find(data, ("nodeId",))
    return found if isinstance(found, str) else ""


def create_image_node(
    cli: JimengCanvasCli,
    project_id: str,
    *,
    prompt: str,
    model: str,
    ratio: str,
    resolution: str,
    references: Sequence[str],
    title: str,
) -> str:
    args: list[str] = [
        "node", "create", "image",
        "--project-id", project_id,
        "--title", title,
        "--mode", "i2i" if references else "t2i",
        "--model", model,
        "--prompt", prompt,
        "--ratio", ratio,
        "--resolution", resolution,
        "--count", "1",
    ]
    for reference in references:
        args.extend(["--ref", reference])
    data = cli.run_checked(args, timeout=180, context="保存图片节点")
    node_id = _extract_node_id(data)
    if not node_id:
        raise JimengCanvasError("node create image 未返回 nodeId。", code="node-missing", project_id=project_id)
    return node_id


def create_video_node(
    cli: JimengCanvasCli,
    project_id: str,
    *,
    prompt: str,
    model: str,
    mode: str,
    duration: int,
    resolution: str,
    ratio: Optional[str],
    references: Sequence[str],
    title: str,
) -> str:
    args: list[str] = [
        "node", "create", "video",
        "--project-id", project_id,
        "--title", title,
        "--mode", mode,
        "--model", model,
        "--prompt", prompt,
        "--duration", str(duration),
        "--resolution", resolution,
    ]
    if ratio:
        args.extend(["--ratio", ratio])
    for reference in references:
        args.extend(["--ref", reference])
    data = cli.run_checked(args, timeout=180, context="保存视频节点")
    node_id = _extract_node_id(data)
    if not node_id:
        raise JimengCanvasError("node create video 未返回 nodeId。", code="node-missing", project_id=project_id)
    return node_id


# ---------------------------------------------------------------------------
# Quote -> confirm -> run -> wait -> download
# ---------------------------------------------------------------------------

def _node_records(data: Any) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    if isinstance(data, dict):
        nodes = data.get("nodes")
        if isinstance(nodes, list):
            for entry in nodes:
                if isinstance(entry, dict):
                    node = entry.get("node") if isinstance(entry.get("node"), dict) else entry
                    if isinstance(node, dict):
                        records.append(node)
        node = data.get("node")
        if isinstance(node, dict):
            records.append(node)
    return records


def _node_id(node: dict[str, Any]) -> str:
    for key in ("nodeId", "node_id", "id"):
        value = node.get(key)
        if isinstance(value, str) and value:
            return value
    return ""


def _node_status(node: dict[str, Any]) -> str:
    return str(node.get("status") or node.get("state") or "").lower()


def _node_resource_ids(node: dict[str, Any]) -> list[str]:
    ids: list[str] = []
    for key in ("resources", "outputs", "results", "assets"):
        values = node.get(key)
        if not isinstance(values, list):
            continue
        for entry in values:
            if not isinstance(entry, dict):
                continue
            resource_id = entry.get("resourceId") or entry.get("resource_id") or entry.get("id")
            status = str(entry.get("status") or "").lower()
            if isinstance(resource_id, str) and resource_id and status in ("", "success", "succeeded", "ready"):
                if resource_id not in ids:
                    ids.append(resource_id)
    return ids


def node_resources(data: Any, node_id: Optional[str] = None) -> tuple[list[str], str]:
    records = _node_records(data)
    if node_id:
        matched = [node for node in records if _node_id(node) == node_id]
        if matched:
            records = matched
    ids: list[str] = []
    statuses: list[str] = []
    for node in records:
        statuses.append(_node_status(node))
        for resource_id in _node_resource_ids(node):
            if resource_id not in ids:
                ids.append(resource_id)
    if not ids:
        def walk(value: Any) -> None:
            if isinstance(value, dict):
                resource_id = value.get("resourceId")
                status = str(value.get("status") or "").lower()
                if isinstance(resource_id, str) and resource_id and status in ("", "success", "succeeded", "ready"):
                    if resource_id not in ids:
                        ids.append(resource_id)
                for item in value.values():
                    walk(item)
            elif isinstance(value, list):
                for item in value:
                    walk(item)

        walk(data)
    status = statuses[0] if statuses else ""
    return ids, status


def _submission_info(data: Any) -> tuple[str, Optional[bool]]:
    if not isinstance(data, dict):
        return "", None
    candidates: list[dict[str, Any]] = []
    if isinstance(data.get("submission"), dict):
        candidates.append(data["submission"])
    candidates.append(data)
    for key in ("operation", "result", "task"):
        if isinstance(data.get(key), dict):
            candidates.append(data[key])
    for candidate in candidates:
        state = candidate.get("state") or candidate.get("submissionState")
        if isinstance(state, str) and state:
            resubmittable = candidate.get("resubmittable")
            return state.lower(), resubmittable if isinstance(resubmittable, bool) else None
    return "", None


def _attach_ids(error: JimengCanvasError, *, submit_id: Optional[str] = None,
                node_id: Optional[str] = None, project_id: Optional[str] = None) -> JimengCanvasError:
    if submit_id and not error.submit_id:
        error.submit_id = submit_id
    if node_id and not error.node_id:
        error.node_id = node_id
    if project_id and not error.project_id:
        error.project_id = project_id
    return error


def _quote_and_confirm(
    cli: JimengCanvasCli,
    *,
    project_id: str,
    node_id: str,
    ceiling: int,
) -> tuple[str, dict[str, Any]]:
    quote = cli.run_checked(
        ["node", "quote", "--node-id", node_id, "--project-id", project_id],
        timeout=120,
        assume_yes=True,
        context="查询积分报价",
    )
    quote = quote if isinstance(quote, dict) else {}
    if quote.get("confirmable") is False:
        raise JimengCanvasError(
            "节点暂时无法报价（confirmable=false），未提交生成。",
            code="unquotable",
            node_id=node_id,
            project_id=project_id,
        )
    total = quote.get("totalMaxCredits")
    if total is not None:
        try:
            total_number = float(total)
        except (TypeError, ValueError):
            total_number = None
        if total_number is not None and total_number > ceiling:
            raise JimengCanvasError(
                f"本次报价最多 {total} 积分，超过上限 {ceiling}；未提交生成。",
                code="quote-over-ceiling",
                node_id=node_id,
                project_id=project_id,
                details={"totalMaxCredits": total, "ceiling": ceiling},
            )
    confirmed = cli.run_checked(
        [
            "node", "confirm",
            "--node-id", node_id,
            "--project-id", project_id,
            "--credit-ceiling", str(ceiling),
        ],
        timeout=120,
        context="确认积分上限",
    )
    token = confirmed.get("creditConfirmationToken") if isinstance(confirmed, dict) else None
    if not token:
        raise JimengCanvasError(
            "node confirm 未返回 creditConfirmationToken，未提交生成。",
            code="credit-token-missing",
            node_id=node_id,
            project_id=project_id,
        )
    return str(token), quote


def _run_node(
    cli: JimengCanvasCli,
    *,
    project_id: str,
    node_id: str,
    submit_id: str,
    token: str,
) -> CliResult:
    return cli.run(
        [
            "node", "run",
            "--node-id", node_id,
            "--project-id", project_id,
            "--credit-token", token,
            "--submit-id", submit_id,
        ],
        timeout=180,
    )


def _wait_for_operation(
    cli: JimengCanvasCli,
    *,
    submit_id: str,
    project_id: str,
    timeout: int,
    poll: int,
) -> None:
    remaining = max(1, int(timeout))
    result = cli.run(
        [
            "operation", "wait", submit_id,
            "--project-id", project_id,
            "--timeout", f"{remaining}s",
            "--interval", f"{max(1, int(poll))}s",
        ],
        timeout=remaining + 120,
        assume_yes=True,
    )
    if result.code == 0:
        return
    if result.code == 20:
        raise JimengCanvasError(
            f"等待生成超时（{remaining}s），任务可能仍在进行；请稍后用同一任务继续查询。",
            exit_code=20,
            code="still-running",
            submit_id=submit_id,
            project_id=project_id,
        )
    error = _error_from_result(result, "等待生成")
    raise _attach_ids(error, submit_id=submit_id, project_id=project_id)


def _wait_for_node_resources(
    cli: JimengCanvasCli,
    *,
    project_id: str,
    node_id: str,
    submit_id: str,
    timeout: int,
    poll: int,
) -> list[str]:
    deadline = time.monotonic() + max(1, int(timeout))
    while True:
        result = cli.run(
            ["node", "show", "--node-id", node_id, "--project-id", project_id],
            timeout=60,
            assume_yes=True,
        )
        if result.code != 0:
            error = _error_from_result(result, "查询生成节点")
            raise _attach_ids(error, submit_id=submit_id, node_id=node_id, project_id=project_id)
        resource_ids, status = node_resources(result.data, node_id)
        if resource_ids:
            return resource_ids
        if status in FAILED_STATES:
            raise JimengCanvasError(
                f"生成节点 {node_id} 失败（状态 {status}）。",
                code="generation-failed",
                submit_id=submit_id,
                node_id=node_id,
                project_id=project_id,
            )
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise JimengCanvasError(
                "等待生成结果超时，任务可能仍在服务端进行；保留原 submitId，不要重新提交。",
                code="result-timeout",
                submit_id=submit_id,
                node_id=node_id,
                project_id=project_id,
            )
        time.sleep(min(max(1, int(poll)), max(0.1, remaining)))


def _verify_download(path: Path, data: Any) -> None:
    if not isinstance(data, dict):
        return
    expected_size = data.get("byteCount") or data.get("size") or data.get("bytes")
    if isinstance(expected_size, (int, float)) and int(expected_size) != path.stat().st_size:
        raise JimengCanvasError(
            f"下载产物大小不一致：期望 {expected_size} 字节，实际 {path.stat().st_size} 字节。",
            code="download-mismatch",
        )
    expected_hash = data.get("sha256") or data.get("checksum")
    if isinstance(expected_hash, str) and expected_hash:
        actual_hash = _sha256_file(path)
        if actual_hash.lower() != expected_hash.lower():
            raise JimengCanvasError(
                "下载产物 SHA-256 校验失败。", code="download-mismatch"
            )


def download_resources(
    cli: JimengCanvasCli,
    *,
    project_id: str,
    resource_ids: Sequence[str],
    destination: Path,
) -> list[str]:
    if not resource_ids:
        raise JimengCanvasError("生成完成但没有返回 resourceId。", code="resource-missing", project_id=project_id)
    paths: list[str] = []
    for index, resource_id in enumerate(resource_ids):
        target = destination if index == 0 else destination.with_name(
            f"{destination.stem}-{index + 1}{destination.suffix}"
        )
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            try:
                target.unlink()
            except OSError:
                pass
        result = cli.run(
            [
                "resource", "download", resource_id,
                "--project-id", project_id,
                "--output", str(target),
            ],
            timeout=600,
            assume_yes=True,
        )
        if result.code != 0:
            error = _error_from_result(result, "下载生成产物")
            raise _attach_ids(error, project_id=project_id)
        actual = target
        if not actual.is_file() or actual.stat().st_size == 0:
            data = result.data if isinstance(result.data, dict) else {}
            for key in ("path", "outputPath", "localPath", "filePath"):
                value = data.get(key)
                if isinstance(value, str) and Path(value).expanduser().is_file():
                    actual = Path(value).expanduser()
                    break
            if not actual.is_file() or actual.stat().st_size == 0:
                raise JimengCanvasError(
                    f"下载后未找到有效产物：{target}", code="download-missing", project_id=project_id
                )
        _verify_download(actual, result.data)
        paths.append(str(actual))
    return paths


def _task_meta(
    *,
    engine: str,
    model: str,
    project_id: str,
    node_id: str,
    submit_id: str,
    destination: Path,
    extra: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    meta: dict[str, Any] = {
        "schema": "jimeng-canvas.task.v1",
        "provider": PROVIDER,
        "engine": engine,
        "model": model,
        "projectId": project_id,
        "nodeId": node_id,
        "submitId": submit_id,
        "outputPath": str(destination),
        "createdAt": int(time.time()),
        "status": "submitted",
    }
    if extra:
        meta.update(extra)
    return meta


def _read_task(path: Path) -> Optional[dict[str, Any]]:
    value = _read_json(path)
    return value if isinstance(value, dict) else None


def read_task(path: Path) -> Optional[dict[str, Any]]:
    """Read a per-output task file (used by adapters to resume before creating a node)."""

    return _read_task(Path(path))


def _download_and_finish(
    cli: JimengCanvasCli,
    *,
    meta: dict[str, Any],
    task_path: Path,
    destination: Path,
    timeout: int,
    poll: int,
) -> dict[str, Any]:
    project_id = str(meta["projectId"])
    node_id = str(meta["nodeId"])
    submit_id = str(meta["submitId"])
    resource_ids = _wait_for_node_resources(
        cli,
        project_id=project_id,
        node_id=node_id,
        submit_id=submit_id,
        timeout=timeout,
        poll=poll,
    )
    paths = download_resources(
        cli, project_id=project_id, resource_ids=resource_ids, destination=destination
    )
    meta.update(
        {
            "status": "completed",
            "resourceId": resource_ids[0],
            "outputPath": paths[0],
            "completedAt": int(time.time()),
        }
    )
    _write_json_atomic(task_path, meta)
    return {
        "output_path": paths[0],
        "resource_ids": list(resource_ids),
        "project_id": project_id,
        "node_id": node_id,
        "submit_id": submit_id,
    }


def _resume_task(
    cli: JimengCanvasCli,
    *,
    meta: dict[str, Any],
    task_path: Path,
    destination: Path,
    ceiling: int,
    timeout: int,
    poll: int,
) -> dict[str, Any]:
    project_id = str(meta.get("projectId") or "")
    node_id = str(meta.get("nodeId") or "")
    submit_id = str(meta.get("submitId") or "")
    if not project_id or not node_id or not submit_id:
        raise JimengCanvasError(
            "任务记录缺少 projectId / nodeId / submitId，无法安全续查。",
            code="task-state-invalid",
        )
    status_result = cli.run(
        ["operation", "status", submit_id, "--project-id", project_id],
        timeout=60,
        assume_yes=True,
    )
    state, resubmittable = _submission_info(status_result.data)
    if status_result.code == 11:
        error = _error_from_result(status_result, "查询生成任务")
        raise _attach_ids(error, submit_id=submit_id, node_id=node_id, project_id=project_id)
    if status_result.code == 0 and state in FAILED_STATES:
        raise JimengCanvasError(
            f"原生成任务已失败（状态 {state}）；未重新提交。",
            code="generation-failed",
            submit_id=submit_id,
            node_id=node_id,
            project_id=project_id,
        )
    if status_result.code == 0 and state == "absent":
        if not resubmittable:
            raise JimengCanvasError(
                "原提交在服务端不存在且不可重提，请重新准备任务。",
                code="submission-absent",
                submit_id=submit_id,
                node_id=node_id,
                project_id=project_id,
            )
        token, _quote = _quote_and_confirm(
            cli, project_id=project_id, node_id=node_id, ceiling=ceiling
        )
        run_result = _run_node(
            cli,
            project_id=project_id,
            node_id=node_id,
            submit_id=submit_id,
            token=token,
        )
        if run_result.code == 2:
            try:
                task_path.unlink()
            except OSError:
                pass
            error = _error_from_result(run_result, "提交生成", redact=(token,))
            raise _attach_ids(error, submit_id=submit_id, node_id=node_id, project_id=project_id)
        if run_result.code not in (0, 20):
            error = _error_from_result(run_result, "提交生成", redact=(token,))
            raise _attach_ids(error, submit_id=submit_id, node_id=node_id, project_id=project_id)
    if status_result.code != 0 or state not in SUCCESS_STATES:
        _wait_for_operation(
            cli,
            submit_id=submit_id,
            project_id=project_id,
            timeout=timeout,
            poll=poll,
        )
    result = _download_and_finish(
        cli,
        meta=meta,
        task_path=task_path,
        destination=destination,
        timeout=timeout,
        poll=poll,
    )
    result["resumed"] = True
    return result


def paid_generate(
    cli: JimengCanvasCli,
    *,
    engine: str,
    model: str,
    project_id: str,
    node_id: str,
    destination: Path,
    task_path: Path,
    ceiling: int,
    timeout: Optional[int] = None,
    poll: Optional[int] = None,
    extra: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Quote, confirm, submit, wait and download one saved node.

    A task file written before ``node run`` makes a retry resume the same
    ``submitId`` instead of submitting a second paid task.
    """

    wait_timeout = timeout if timeout is not None else timeout_seconds()
    wait_poll = poll if poll is not None else poll_seconds()
    existing = _read_task(task_path)
    if existing:
        if existing.get("submitId"):
            if (
                existing.get("status") == "completed"
                and Path(str(existing.get("outputPath") or destination)).is_file()
                and Path(str(existing.get("outputPath") or destination)).stat().st_size > 0
            ):
                return {
                    "output_path": str(existing.get("outputPath") or destination),
                    "resource_ids": [existing.get("resourceId")] if existing.get("resourceId") else [],
                    "project_id": str(existing.get("projectId") or project_id),
                    "node_id": str(existing.get("nodeId") or node_id),
                    "submit_id": str(existing["submitId"]),
                    "resumed": True,
                }
            return _resume_task(
                cli,
                meta=existing,
                task_path=task_path,
                destination=destination,
                ceiling=ceiling,
                timeout=wait_timeout,
                poll=wait_poll,
            )
        # A task file without a submitId means nothing was submitted yet; start fresh.

    token, quote = _quote_and_confirm(
        cli, project_id=project_id, node_id=node_id, ceiling=ceiling
    )
    submit_id = str(uuid.uuid4())
    meta = _task_meta(
        engine=engine,
        model=model,
        project_id=project_id,
        node_id=node_id,
        submit_id=submit_id,
        destination=destination,
        extra={
            **(extra or {}),
            "quoteMaxCredits": quote.get("totalMaxCredits") if isinstance(quote, dict) else None,
        },
    )
    _write_json_atomic(task_path, meta)
    run_result = _run_node(
        cli,
        project_id=project_id,
        node_id=node_id,
        submit_id=submit_id,
        token=token,
    )
    if run_result.code == 2:
        try:
            task_path.unlink()
        except OSError:
            pass
        error = _error_from_result(run_result, "提交生成", redact=(token,))
        raise _attach_ids(error, submit_id=submit_id, node_id=node_id, project_id=project_id)
    if run_result.code not in (0, 20):
        error = _error_from_result(run_result, "提交生成", redact=(token,))
        raise _attach_ids(error, submit_id=submit_id, node_id=node_id, project_id=project_id)
    _wait_for_operation(
        cli,
        submit_id=submit_id,
        project_id=project_id,
        timeout=wait_timeout,
        poll=wait_poll,
    )
    result = _download_and_finish(
        cli,
        meta=meta,
        task_path=task_path,
        destination=destination,
        timeout=wait_timeout,
        poll=wait_poll,
    )
    result["quote"] = quote
    return result


__all__ = [
    "BIN_ENV",
    "CEILING_ENV",
    "CliResult",
    "DEFAULT_IMAGE_MODEL",
    "DEFAULT_IMAGE_RESOLUTION",
    "DEFAULT_VIDEO_RESOLUTION",
    "IMAGE_RATIOS",
    "JimengCanvasCli",
    "JimengCanvasError",
    "PROVIDER",
    "VIDEO_RATIOS",
    "RATIO_FALLBACK",
    "create_image_node",
    "create_video_node",
    "credit_ceiling",
    "download_resources",
    "find_binary",
    "paid_generate",
    "poll_seconds",
    "read_task",
    "resolve_image_model",
    "resolve_project_id",
    "resolve_video_model",
    "timeout_seconds",
    "upload_resource",
]
