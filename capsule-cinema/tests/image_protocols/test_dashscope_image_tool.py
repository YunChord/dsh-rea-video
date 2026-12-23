from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from _support import PNG_BYTES, Env, FakeResponse

from custom_tools.image_generation.dashscope_image_tool import DashScopeImageGeneratorTool


class DashScopeImageToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = DashScopeImageGeneratorTool()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / "nested" / "image.png"
        self.reference = Path(self.tmp.name) / "ref.png"
        self.reference.write_bytes(PNG_BYTES)

    def test_legacy_text_to_image_creates_and_polls_task(self):
        created = FakeResponse(200, {"output": {"task_id": "task-1", "task_status": "PENDING"}})
        running = FakeResponse(200, {"output": {"task_id": "task-1", "task_status": "RUNNING"}})
        done = FakeResponse(
            200,
            {
                "output": {
                    "task_id": "task-1",
                    "task_status": "SUCCEEDED",
                    "results": [{"url": "https://dashscope-result.example/1.png"}],
                }
            },
        )
        download = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})
        with Env(DASHSCOPE_API_KEY="ds-test"):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[running, done, download]
            ) as get, patch("time.sleep"):
                result = self.tool._run("a cat", str(self.output), aspect_ratio="9:16", poll_interval=0)
        self.assertTrue(result["success"], result)
        self.assertEqual(self.output.read_bytes(), PNG_BYTES)
        self.assertEqual(result["task_id"], "task-1")
        self.assertEqual(result["image_urls"], ["https://dashscope-result.example/1.png"])
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis")
        self.assertEqual(kwargs["headers"]["X-DashScope-Async"], "enable")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer ds-test")
        body = kwargs["json"]
        self.assertEqual(body["model"], "qwen-image")
        self.assertEqual(body["input"]["prompt"], "a cat")
        self.assertEqual(body["parameters"]["size"], "928*1664")
        self.assertEqual(body["parameters"]["n"], 1)
        self.assertTrue(body["parameters"]["prompt_extend"])
        poll_calls = [call for call in get.call_args_list if "tasks/task-1" in call.args[0]]
        self.assertEqual(len(poll_calls), 2)
        self.assertEqual(poll_calls[0].args[0], "https://dashscope.aliyuncs.com/api/v1/tasks/task-1")
        self.assertEqual(get.call_args_list[-1].args[0], "https://dashscope-result.example/1.png")

    def test_legacy_edit_model_uses_sync_multimodal_endpoint(self):
        response = FakeResponse(
            200,
            {
                "output": {
                    "choices": [
                        {"message": {"content": [{"image": "https://dashscope-result.example/edit.png"}]}}
                    ]
                }
            },
        )
        download = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})
        env = {"DASHSCOPE_API_KEY": "ds-test", "DASHSCOPE_IMAGE_MODEL": "qwen-image-edit"}
        with Env(**env):
            with patch("requests.post", return_value=response) as post, patch("requests.get", return_value=download):
                result = self.tool._run(
                    "make it night", str(self.output), reference_image_path=str(self.reference)
                )
        self.assertTrue(result["success"], result)
        args, kwargs = post.call_args
        self.assertEqual(
            args[0],
            "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
        )
        self.assertNotIn("X-DashScope-Async", kwargs["headers"])
        body = kwargs["json"]
        content = body["input"]["messages"][0]["content"]
        self.assertTrue(content[0]["image"].startswith("data:image/png;base64,"))
        self.assertEqual(content[-1], {"text": "make it night"})

    def test_modern_qwen_model_uses_image_generation_endpoint(self):
        created = FakeResponse(200, {"output": {"task_id": "task-2", "task_status": "PENDING"}})
        done = FakeResponse(
            200,
            {
                "output": {
                    "task_id": "task-2",
                    "task_status": "SUCCEEDED",
                    "choices": [
                        {"message": {"content": [{"image": "https://dashscope-result.example/2.png"}]}}
                    ],
                }
            },
        )
        download = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})
        env = {"DASHSCOPE_API_KEY": "ds-test", "DASHSCOPE_IMAGE_MODEL": "qwen-image-3.0-pro"}
        with Env(**env):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[done, download]
            ), patch("time.sleep"):
                result = self.tool._run("a cat", str(self.output))
        self.assertTrue(result["success"], result)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://dashscope.aliyuncs.com/api/v1/services/aigc/image-generation/generation")
        self.assertEqual(kwargs["headers"]["X-DashScope-Async"], "enable")
        body = kwargs["json"]
        self.assertEqual(body["input"]["messages"][0]["content"], [{"text": "a cat"}])
        self.assertEqual(body["parameters"]["size"], "1080*1920")

    def test_wan25_size_mapping(self):
        created = FakeResponse(200, {"output": {"task_id": "task-3"}})
        done = FakeResponse(
            200,
            {"output": {"task_status": "SUCCEEDED", "results": [{"url": "https://dashscope-result.example/3.png"}]}},
        )
        download = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})
        env = {"DASHSCOPE_API_KEY": "ds-test", "DASHSCOPE_IMAGE_MODEL": "wan2.5-t2i-preview"}
        with Env(**env):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[done, download]
            ), patch("time.sleep"):
                result = self.tool._run("a cat", str(self.output), aspect_ratio="9:16")
        self.assertTrue(result["success"], result)
        self.assertEqual(post.call_args.kwargs["json"]["parameters"]["size"], "960*1696")
        self.assertEqual(
            post.call_args.args[0], "https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis"
        )

    def test_reference_image_for_plain_qwen_image_returns_error(self):
        with Env(DASHSCOPE_API_KEY="ds-test"):
            result = self.tool._run("edit", str(self.output), reference_image_path=str(self.reference))
        self.assertFalse(result["success"])
        self.assertIn("reference images", result["error"])

    def test_failed_task_returns_error(self):
        created = FakeResponse(200, {"output": {"task_id": "task-4"}})
        failed = FakeResponse(
            200,
            {"output": {"task_id": "task-4", "task_status": "FAILED", "message": "DataInspectionFailed"}},
        )
        with Env(DASHSCOPE_API_KEY="ds-test"):
            with patch("requests.post", return_value=created), patch("requests.get", return_value=failed), patch(
                "time.sleep"
            ):
                result = self.tool._run("a cat", str(self.output), poll_interval=0)
        self.assertFalse(result["success"])
        self.assertIn("failed", result["error"])
        self.assertIn("DataInspectionFailed", result["error"])
        self.assertFalse(self.output.exists())

    def test_timeout_returns_error(self):
        created = FakeResponse(200, {"output": {"task_id": "task-5"}})
        pending = FakeResponse(200, {"output": {"task_id": "task-5", "task_status": "PENDING"}})
        with Env(DASHSCOPE_API_KEY="ds-test"):
            with patch("requests.post", return_value=created), patch("requests.get", return_value=pending), patch(
                "time.sleep"
            ):
                result = self.tool._run("a cat", str(self.output), poll_timeout=0, poll_interval=0)
        self.assertFalse(result["success"])
        self.assertIn("timed out", result["error"])

    def test_http_error_and_missing_key(self):
        error = FakeResponse(401, {"code": "InvalidApiKey", "message": "Invalid API-key provided."})
        with Env(DASHSCOPE_API_KEY="ds-test"):
            with patch("requests.post", return_value=error):
                result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("401", result["error"])
        self.assertIn("InvalidApiKey", result["error"])
        with Env():
            result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("DASHSCOPE_API_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
