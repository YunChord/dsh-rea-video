from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from _support import Env
from jimeng_canvas_fake import FakeJimengCli

from custom_tools.image_generation.jimeng_canvas_image_tool import JimengCanvasImageGeneratorTool


class JimengCanvasImageToolTests(unittest.TestCase):
    def setUp(self):
        self.fake = FakeJimengCli()
        self.addCleanup(self.fake.close)
        self.state = tempfile.TemporaryDirectory()
        self.addCleanup(self.state.cleanup)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / "nested" / "image.png"
        self.reference = Path(self.tmp.name) / "reference.png"
        self.reference.write_bytes(b"\x89PNG\r\n\x1a\nreference")

    def env(self, **overrides):
        values = {
            "JIMENG_CANVAS_BIN": str(self.fake.path),
            "DSH_CAPSULE_CINEMA_ROOT": self.state.name,
            "JIMENG_CANVAS_CREDIT_CEILING": "10",
            "FAKE_JIMENG_LOG": str(self.fake.log),
        }
        values.update(overrides)
        return Env(**values)

    def calls_with(self, *words):
        result = []
        for call in self.fake.calls():
            for index in range(len(call) - len(words) + 1):
                if call[index:index + len(words)] == list(words):
                    result.append(call)
                    break
        return result

    def call_with(self, *words):
        calls = self.calls_with(*words)
        self.assertTrue(calls, f"missing command: {' '.join(words)}")
        return calls[0]

    def test_text_to_image_uses_quote_confirm_run_and_download(self):
        with self.env():
            result = JimengCanvasImageGeneratorTool()._run("a fox in the snow", str(self.output))

        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), b"fake-jimeng-media")
        self.assertEqual(result["engine"], "jimeng-seedream")
        self.assertEqual(result["model"], "seedream_5.5")
        self.assertTrue(result.get("project_id"))
        self.assertTrue(result.get("node_id"))
        self.assertTrue(result.get("submit_id"))

        create = self.call_with("node", "create", "image")
        self.assertEqual(create[create.index("--mode") + 1], "t2i")
        self.assertEqual(create[create.index("--ratio") + 1], "9:16")
        self.assertEqual(create[create.index("--resolution") + 1], "2K")
        self.assertEqual(create[create.index("--model") + 1], "seedream_5.5")
        self.assertEqual(create[create.index("--count") + 1], "1")
        self.assertNotIn("--ref", create)

        quote = self.call_with("node", "quote")
        self.assertIn("--node-id", quote)
        confirm = self.call_with("node", "confirm")
        self.assertEqual(confirm[confirm.index("--credit-ceiling") + 1], "10")
        run = self.call_with("node", "run")
        self.assertIn("--submit-id", run)
        self.assertIn("--credit-token", run)
        self.assertTrue(self.calls_with("operation", "wait"))
        self.assertTrue(self.calls_with("node", "show"))
        self.assertTrue(self.calls_with("resource", "download"))

        task_path = self.output.with_suffix(".task.json")
        task = json.loads(task_path.read_text(encoding="utf-8"))
        self.assertEqual(task["status"], "completed")
        self.assertEqual(task["projectId"], result["project_id"])
        self.assertEqual(task["nodeId"], result["node_id"])
        self.assertEqual(task["submitId"], result["submit_id"])
        self.assertNotIn("tok-secret-123", task_path.read_text(encoding="utf-8"))

        canvas_state = json.loads(
            (Path(self.state.name) / "state" / "jimeng-canvas" / "canvas.json").read_text(encoding="utf-8")
        )
        self.assertEqual(canvas_state["projectId"], result["project_id"])

    def test_image_to_image_uploads_reference_once(self):
        first = Path(self.tmp.name) / "first.png"
        second = Path(self.tmp.name) / "second.png"
        with self.env():
            tool = JimengCanvasImageGeneratorTool()
            one = tool._run("make it blue", str(first), reference_image_path=str(self.reference))
            two = tool._run("make it red", str(second), reference_image_path=str(self.reference))

        self.assertTrue(one["success"], one)
        self.assertTrue(two["success"], two)
        uploads = self.calls_with("resource", "upload")
        self.assertEqual(len(uploads), 1, uploads)
        upload = uploads[0]
        resource_id = upload[upload.index("--resource-id") + 1]
        self.assertIn("--file", upload)

        create = self.call_with("node", "create", "image")
        self.assertEqual(create[create.index("--mode") + 1], "i2i")
        refs = [create[index + 1] for index, value in enumerate(create) if value == "--ref"]
        self.assertEqual(refs, [f"res:{resource_id}"])

    def test_missing_credit_ceiling_never_submits(self):
        with self.env(JIMENG_CANVAS_CREDIT_CEILING=""):
            result = JimengCanvasImageGeneratorTool()._run("a fox", str(self.output))

        self.assertFalse(result["success"])
        self.assertIn("积分上限", result["error"])
        self.assertFalse(self.calls_with("node", "create", "image"))
        self.assertFalse(self.calls_with("node", "run"))

    def test_quote_over_ceiling_stops_before_confirm_and_run(self):
        with self.env(JIMENG_CANVAS_CREDIT_CEILING="5", FAKE_JIMENG_QUOTE="6"):
            result = JimengCanvasImageGeneratorTool()._run("a fox", str(self.output))

        self.assertFalse(result["success"])
        self.assertIn("超过上限", result["error"])
        self.assertTrue(self.calls_with("node", "create", "image"))
        self.assertTrue(self.calls_with("node", "quote"))
        self.assertFalse(self.calls_with("node", "confirm"))
        self.assertFalse(self.calls_with("node", "run"))
        self.assertFalse(self.output.with_suffix(".task.json").exists())

    def test_login_failure_reports_actionable_error(self):
        with self.env(FAKE_JIMENG_RUN_EXIT="11"):
            result = JimengCanvasImageGeneratorTool()._run("a fox", str(self.output))

        self.assertFalse(result["success"])
        self.assertIn("需要登录", result["error"])
        self.assertTrue(result.get("submit_id"))
        self.assertTrue(self.output.with_suffix(".task.json").exists())

    def test_existing_task_resumes_without_resubmitting(self):
        task_path = self.output.with_suffix(".task.json")
        task_path.parent.mkdir(parents=True, exist_ok=True)
        task_path.write_text(json.dumps({
            "schema": "jimeng-canvas.task.v1",
            "provider": "jimeng_canvas",
            "engine": "jimeng-seedream",
            "model": "seedream_5.5",
            "projectId": "proj-resume",
            "nodeId": "node-resume",
            "submitId": "sub-resume",
            "outputPath": str(self.output),
            "status": "submitted",
        }), encoding="utf-8")

        with self.env(JIMENG_CANVAS_PROJECT_ID="proj-resume"):
            result = JimengCanvasImageGeneratorTool()._run("a fox", str(self.output))

        self.assertTrue(result["success"], result)
        self.assertTrue(result.get("resumed"))
        self.assertTrue(self.calls_with("operation", "status"))
        self.assertFalse(self.calls_with("node", "create", "image"))
        self.assertFalse(self.calls_with("node", "quote"))
        self.assertFalse(self.calls_with("node", "confirm"))
        self.assertFalse(self.calls_with("node", "run"))
        self.assertEqual(Path(result["output_path"]).read_bytes(), b"fake-jimeng-media")

    def test_registry_dispatches_jimeng_seedream(self):
        from custom_tools.image_generation.image_generation_tool import GenerateSceneImageTool

        output = Path(self.tmp.name) / "scene.png"
        with self.env():
            result = GenerateSceneImageTool()._run(
                scene={"index": 1, "image_prompt": "a lighthouse"},
                output_dir=str(Path(self.tmp.name)),
                output_path=str(output),
                engine="jimeng-seedream",
            )

        self.assertEqual(result["status"], "success", result)
        self.assertEqual(result["engine"], "jimeng-seedream")
        self.assertTrue(output.is_file())


if __name__ == "__main__":
    unittest.main()
