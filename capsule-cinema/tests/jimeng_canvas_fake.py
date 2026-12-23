"""A small fake ``dreamina-canvas`` executable for offline adapter tests."""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path


SCRIPT = r'''
import hashlib
import json
import os
import sys
from pathlib import Path


def emit(data, code=0):
    sys.stdout.write(json.dumps({"ok": True, "data": data}, ensure_ascii=False))
    sys.exit(code)


def fail(message, code=1, error_code="fake.error"):
    sys.stderr.write(json.dumps({"ok": False, "error": {"code": error_code, "message": message}}, ensure_ascii=False))
    sys.exit(code)


args = sys.argv[1:]
log = os.environ.get("FAKE_JIMENG_LOG")
if log:
    with open(log, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(args, ensure_ascii=False) + "\n")

index = 0
while index < len(args):
    item = args[index]
    if item in ("--format", "--profile", "--region"):
        index += 2
        continue
    if item in ("--non-interactive", "--yes"):
        index += 1
        continue
    break
cmd = args[index:]


def opt(name, default=None):
    if name in cmd:
        position = cmd.index(name)
        if position + 1 < len(cmd):
            return cmd[position + 1]
    return default


def multi(name):
    return [cmd[position + 1] for position, item in enumerate(cmd) if item == name and position + 1 < len(cmd)]


if cmd[:1] == ["version"]:
    emit({"version": "1.5.2", "commit": "fake"})

if cmd[:2] == ["auth", "account"]:
    emit({"account": {"nickname": "tester", "email": "tester@example.com"}, "credits": {"availableCredits": 100}})

if cmd[:2] == ["space", "current"]:
    emit({
        "currentSpace": {"spaceId": "space-1", "name": "Personal"},
        "currentCanvas": {"canvas": {"projectId": "canvas-current", "webUrl": "https://jimeng.example/canvas/current"}},
    })

if cmd[:2] == ["canvas", "create"]:
    project_id = opt("--project-id") or "canvas-generated"
    emit({"project": {"projectId": project_id, "webUrl": f"https://jimeng.example/canvas/{project_id}"}})

if cmd[:2] == ["node", "ls"]:
    emit({"nodes": []})

if cmd[:3] == ["node", "create", "image"]:
    exit_code = os.environ.get("FAKE_JIMENG_CREATE_EXIT")
    if exit_code:
        fail("create failed", int(exit_code), "cli.create_failed")
    emit({"node": {"nodeId": "node_img_1", "status": "draft", "resources": []}})

if cmd[:3] == ["node", "create", "video"]:
    exit_code = os.environ.get("FAKE_JIMENG_CREATE_EXIT")
    if exit_code:
        fail("create failed", int(exit_code), "cli.create_failed")
    emit({"node": {"nodeId": "node_vid_1", "status": "draft", "resources": []}})

if cmd[:2] == ["node", "quote"]:
    exit_code = os.environ.get("FAKE_JIMENG_QUOTE_EXIT")
    if exit_code:
        fail("quote failed", int(exit_code), "cli.quote_failed")
    if os.environ.get("FAKE_JIMENG_UNQUOTABLE") == "1":
        emit({"items": [], "totalMaxCredits": 0, "confirmable": False, "confirmationRequired": False})
    total = float(os.environ.get("FAKE_JIMENG_QUOTE", "6"))
    emit({"items": [{"nodeId": opt("--node-id")}], "totalMaxCredits": total, "confirmable": True, "confirmationRequired": False})

if cmd[:2] == ["node", "confirm"]:
    ceiling = float(opt("--credit-ceiling", "0"))
    total = float(os.environ.get("FAKE_JIMENG_QUOTE", "6"))
    if ceiling < total:
        fail("ceiling below quote", 2, "cli.node_confirm_below_ceiling")
    emit({"creditConfirmationToken": "tok-secret-123"})

if cmd[:2] == ["node", "run"]:
    exit_code = os.environ.get("FAKE_JIMENG_RUN_EXIT")
    if exit_code:
        fail("run failed", int(exit_code), "cli.node_run_failed")
    submit_id = opt("--submit-id")
    if not submit_id:
        fail("missing submit id", 2, "cli.node_run_submit_id_required")
    emit({"items": [{"nodeId": opt("--node-id"), "submitId": submit_id, "state": "accepted"}]})

if cmd[:2] == ["operation", "wait"]:
    exit_code = os.environ.get("FAKE_JIMENG_WAIT_EXIT")
    if exit_code:
        fail("wait not complete", int(exit_code), "cli.wait_pending")
    emit({"state": "success"})

if cmd[:2] == ["operation", "status"]:
    exit_code = os.environ.get("FAKE_JIMENG_STATUS_EXIT")
    if exit_code:
        fail("status failed", int(exit_code), "cli.status_failed")
    state = os.environ.get("FAKE_JIMENG_STATUS_STATE", "success")
    emit({"submission": {"state": state, "resubmittable": state == "absent"}})

if cmd[:2] == ["node", "show"]:
    node_id = opt("--node-id")
    status = os.environ.get("FAKE_JIMENG_NODE_STATUS", "success")
    resource_id = os.environ.get("FAKE_JIMENG_RESOURCE_ID", "res-00000000-0000-0000-0000-000000000001")
    resources = [] if status in ("running", "querying") else [{"resourceId": resource_id, "status": "success"}]
    emit({"nodes": [{"node": {"nodeId": node_id, "status": status, "resources": resources}}]})

if cmd[:2] == ["resource", "upload"]:
    resource_id = opt("--resource-id") or "res-generated"
    emit({"resourceId": resource_id, "resource": {"resourceId": resource_id, "status": "success"}})

if cmd[:2] == ["resource", "get"]:
    emit({"resource": {"resourceId": cmd[2] if len(cmd) > 2 else "", "status": "success"}})

if cmd[:2] == ["resource", "download"]:
    output = opt("--output")
    if not output:
        fail("missing output", 2, "cli.download_output_required")
    path = Path(output)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = b"fake-jimeng-media"
    path.write_bytes(payload)
    emit({"path": str(path), "byteCount": len(payload), "sha256": hashlib.sha256(payload).hexdigest()})

if cmd[:2] == ["model", "list"]:
    emit({"models": [
        {"model": "seedance_2.5", "name": "即梦 Seedance 2.5"},
        {"model": "seedance_2.5_flash", "name": "即梦 Seedance 2.5 Flash"},
        {"model": "seedance_2.0_vip", "name": "即梦 Seedance 2.0 VIP"},
        {"model": "seedance_2.0_fast", "name": "即梦 Seedance 2.0 Fast VIP"},
    ]})

fail("unsupported command: " + " ".join(cmd), 2, "cli.unsupported_command")
'''


class FakeJimengCli:
    def __init__(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.path = self.root / "dreamina-canvas"
        self.log = self.root / "calls.jsonl"
        self.path.write_text(f"#!{sys.executable}\n{SCRIPT}", encoding="utf-8")
        self.path.chmod(0o755)

    def calls(self) -> list[list[str]]:
        if not self.log.is_file():
            return []
        return [
            json.loads(line)
            for line in self.log.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]

    def close(self) -> None:
        self._tmp.cleanup()
