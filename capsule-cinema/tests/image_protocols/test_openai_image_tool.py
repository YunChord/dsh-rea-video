from __future__ import annotations

import base64
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from _support import PNG_BYTES, Env, FakeResponse

from custom_tools.image_generation.openai_image_tool import OpenAIImageGeneratorTool


class OpenAIImageToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = OpenAIImageGeneratorTool()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / "nested" / "image.png"
        self.reference = Path(self.tmp.name) / "ref.png"
        self.reference.write_bytes(PNG_BYTES)

    def test_gpt_image_b64_omits_response_format_and_maps_size(self):
        response = FakeResponse(200, {"data": [{"b64_json": base64.b64encode(PNG_BYTES).decode()}]})
        with Env(OPENAI_IMAGE_API_KEY="sk-test"):
            with patch("requests.post", return_value=response) as post:
                result = self.tool._run("a cat", str(self.output), aspect_ratio="9:16", quality="high")
        self.assertTrue(result["success"], result)
        self.assertEqual(self.output.read_bytes(), PNG_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.openai.com/v1/images/generations")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer sk-test")
        payload = kwargs["json"]
        self.assertEqual(payload["model"], "gpt-image-1")
        self.assertEqual(payload["prompt"], "a cat")
        self.assertEqual(payload["size"], "1024x1536")
        self.assertEqual(payload["quality"], "high")
        self.assertEqual(payload["n"], 1)
        self.assertNotIn("response_format", payload)

    def test_url_response_downloads_through_compatible_xai_endpoint(self):
        response = FakeResponse(200, {"data": [{"url": "https://images.example/x.png"}]})
        download = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})
        env = {"OPENAI_IMAGE_API_KEY": "sk-test", "OPENAI_IMAGE_BASE_URL": "https://api.x.ai/v1",
               "OPENAI_IMAGE_MODEL": "grok-2-image-1212"}
        with Env(**env):
            with patch("requests.post", return_value=response) as post, patch("requests.get", return_value=download) as get:
                result = self.tool._run("a dog", str(self.output))
        self.assertTrue(result["success"], result)
        self.assertEqual(result["image_url"], "https://images.example/x.png")
        self.assertTrue(self.output.is_file())
        payload = post.call_args.kwargs["json"]
        self.assertEqual(post.call_args.args[0], "https://api.x.ai/v1/images/generations")
        self.assertEqual(payload["model"], "grok-2-image-1212")
        self.assertNotIn("size", payload)
        self.assertNotIn("response_format", payload)
        get.assert_called_once()
        self.assertEqual(get.call_args.args[0], "https://images.example/x.png")

    def test_siliconflow_uses_image_size(self):
        response = FakeResponse(200, {"images": [{"url": "https://images.example/sf.png"}]})
        download = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})
        env = {"OPENAI_IMAGE_API_KEY": "sk-test", "OPENAI_IMAGE_BASE_URL": "https://api.siliconflow.cn/v1",
               "OPENAI_IMAGE_MODEL": "black-forest-labs/FLUX.1-schnell"}
        with Env(**env):
            with patch("requests.post", return_value=response) as post, patch("requests.get", return_value=download):
                result = self.tool._run("a dog", str(self.output))
        self.assertTrue(result["success"], result)
        payload = post.call_args.kwargs["json"]
        self.assertEqual(payload["image_size"], "1024x1536")
        self.assertNotIn("size", payload)

    def test_edits_uses_multipart_image_field(self):
        response = FakeResponse(200, {"data": [{"b64_json": base64.b64encode(PNG_BYTES).decode()}]})
        with Env(OPENAI_IMAGE_API_KEY="sk-test"):
            with patch("requests.post", return_value=response) as post:
                result = self.tool._run("make it night", str(self.output), reference_image_path=str(self.reference))
        self.assertTrue(result["success"], result)
        self.assertEqual(self.output.read_bytes(), PNG_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.openai.com/v1/images/edits")
        self.assertEqual(kwargs["data"]["model"], "gpt-image-1")
        self.assertEqual(kwargs["data"]["size"], "1024x1536")
        self.assertEqual(kwargs["data"]["quality"], "high")
        self.assertNotIn("response_format", kwargs["data"])
        files = kwargs["files"]
        self.assertEqual(len(files), 1)
        field_name, (filename, content, mime) = files[0]
        self.assertEqual(field_name, "image[]")
        self.assertEqual(filename, "ref.png")
        self.assertEqual(content, PNG_BYTES)
        self.assertEqual(mime, "image/png")

    def test_dashscope_compatible_reference_uses_generations_image_field(self):
        response = FakeResponse(200, {"data": [{"b64_json": base64.b64encode(PNG_BYTES).decode()}]})
        env = {"OPENAI_IMAGE_API_KEY": "sk-test",
               "OPENAI_IMAGE_BASE_URL": "https://dashscope.aliyuncs.com/compatible-mode/v1",
               "OPENAI_IMAGE_MODEL": "qwen-image-3.0-pro"}
        with Env(**env):
            with patch("requests.post", return_value=response) as post:
                result = self.tool._run("edit", str(self.output), reference_image_path=str(self.reference))
        self.assertTrue(result["success"], result)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://dashscope.aliyuncs.com/compatible-mode/v1/images/generations")
        self.assertTrue(kwargs["json"]["image"].startswith("data:image/png;base64,"))
        self.assertEqual(kwargs["json"]["size"], "1024x1536")

    def test_retries_without_size_for_generic_gateway(self):
        error = FakeResponse(400, {"error": {"message": "unknown parameter: size"}})
        ok = FakeResponse(200, {"data": [{"b64_json": base64.b64encode(PNG_BYTES).decode()}]})
        env = {"OPENAI_IMAGE_API_KEY": "sk-test", "OPENAI_IMAGE_BASE_URL": "https://gateway.example/v1",
               "OPENAI_IMAGE_MODEL": "custom-image-model"}
        with Env(**env):
            with patch("requests.post", side_effect=[error, ok]) as post:
                result = self.tool._run("a cat", str(self.output))
        self.assertTrue(result["success"], result)
        self.assertEqual(post.call_count, 2)
        self.assertNotIn("size", post.call_args.kwargs["json"])

    def test_http_error_is_returned_not_raised(self):
        response = FakeResponse(401, {"error": {"message": "Incorrect API key"}})
        with Env(OPENAI_IMAGE_API_KEY="sk-test"):
            with patch("requests.post", return_value=response):
                result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("401", result["error"])
        self.assertIn("Incorrect API key", result["error"])
        self.assertFalse(self.output.exists())

    def test_missing_key_and_empty_prompt(self):
        with Env():
            result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("OPENAI_IMAGE_API_KEY", result["error"])
        with Env(OPENAI_IMAGE_API_KEY="sk-test"):
            result = self.tool._run("   ", str(self.output))
        self.assertFalse(result["success"])


if __name__ == "__main__":
    unittest.main()
