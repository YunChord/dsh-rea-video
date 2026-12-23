from __future__ import annotations

import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from _support import PNG_BYTES, Env, FakeResponse

from custom_tools.image_generation.stability_image_tool import StabilityImageGeneratorTool


class StabilityImageToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = StabilityImageGeneratorTool()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / "nested" / "image.png"
        self.reference = Path(self.tmp.name) / "ref.png"
        self.reference.write_bytes(PNG_BYTES)

    def test_ultra_text_to_image_returns_bytes(self):
        response = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})
        with Env(STABILITY_API_KEY="st-test"):
            with patch("requests.post", return_value=response) as post:
                result = self.tool._run("a cat", str(self.output), aspect_ratio="9:16")
        self.assertTrue(result["success"], result)
        self.assertEqual(self.output.read_bytes(), PNG_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.stability.ai/v2beta/stable-image/generate/ultra")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer st-test")
        self.assertEqual(kwargs["headers"]["Accept"], "image/*")
        self.assertEqual(kwargs["data"]["prompt"], "a cat")
        self.assertEqual(kwargs["data"]["aspect_ratio"], "9:16")
        self.assertEqual(kwargs["data"]["output_format"], "png")
        # A falsy files list makes requests use urlencoded instead of multipart.
        self.assertTrue(kwargs["files"])
        self.assertEqual(kwargs["files"], [("_multipart", (None, None))])

    def test_core_endpoint_and_json_base64_response(self):
        response = FakeResponse(
            200, {"image": base64.b64encode(PNG_BYTES).decode()}, headers={"Content-Type": "application/json"}
        )
        env = {"STABILITY_API_KEY": "st-test", "STABILITY_IMAGE_MODEL": "stable-image-core"}
        with Env(**env):
            with patch("requests.post", return_value=response) as post:
                result = self.tool._run("a cat", str(self.output))
        self.assertTrue(result["success"], result)
        self.assertEqual(self.output.read_bytes(), PNG_BYTES)
        self.assertEqual(post.call_args.args[0], "https://api.stability.ai/v2beta/stable-image/generate/core")

    def test_sd3_image_to_image_with_two_references(self):
        second = Path(self.tmp.name) / "ref2.png"
        second.write_bytes(PNG_BYTES)
        output = Path(self.tmp.name) / "image.jpg"
        response = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/jpeg"})
        env = {"STABILITY_API_KEY": "st-test", "STABILITY_IMAGE_MODEL": "sd3.5-large"}
        with Env(**env):
            with patch("requests.post", return_value=response) as post:
                result = self.tool._run(
                    "a cat",
                    str(output),
                    aspect_ratio="4:3",
                    reference_image_path=str(self.reference),
                    reference_image_paths=[str(second)],
                )
        self.assertTrue(result["success"], result)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.stability.ai/v2beta/stable-image/generate/sd3")
        self.assertEqual(kwargs["data"]["mode"], "image-to-image")
        self.assertIn("strength", kwargs["data"])
        self.assertEqual(kwargs["data"]["aspect_ratio"], "5:4")
        self.assertEqual(kwargs["data"]["output_format"], "jpeg")
        field_names = [field_name for field_name, _ in kwargs["files"]]
        self.assertEqual(field_names, ["image", "image2"])

    def test_http_error_is_returned(self):
        error = FakeResponse(403, {"name": "content_moderation", "message": "blocked"})
        with Env(STABILITY_API_KEY="st-test"):
            with patch("requests.post", return_value=error):
                result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("403", result["error"])
        self.assertIn("blocked", result["error"])
        self.assertFalse(self.output.exists())

    def test_missing_key(self):
        with Env():
            result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("STABILITY_API_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
