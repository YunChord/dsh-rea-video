from __future__ import annotations

import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from _support import PNG_BYTES, Env, FakeResponse

from custom_tools.image_generation.gemini_image_tool import GeminiImageGeneratorTool


def _image_response(data: bytes = PNG_BYTES) -> FakeResponse:
    return FakeResponse(
        200,
        {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {"text": "done"},
                            {"inlineData": {"mimeType": "image/png", "data": base64.b64encode(data).decode()}},
                        ]
                    },
                    "finishReason": "STOP",
                }
            ]
        },
    )


class GeminiImageToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = GeminiImageGeneratorTool()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / "nested" / "image.png"
        self.reference = Path(self.tmp.name) / "ref.png"
        self.reference.write_bytes(PNG_BYTES)

    def test_text_to_image_request_shape(self):
        with Env(GEMINI_IMAGE_API_KEY="gem-test"):
            with patch("requests.post", return_value=_image_response()) as post:
                result = self.tool._run("a cat", str(self.output), aspect_ratio="16:9")
        self.assertTrue(result["success"], result)
        self.assertEqual(self.output.read_bytes(), PNG_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(
            args[0],
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
        )
        self.assertEqual(kwargs["headers"]["x-goog-api-key"], "gem-test")
        body = kwargs["json"]
        parts = body["contents"][0]["parts"]
        self.assertEqual(parts, [{"text": "a cat"}])
        config = body["generationConfig"]
        self.assertEqual(config["responseModalities"], ["TEXT", "IMAGE"])
        self.assertEqual(config["imageConfig"]["aspectRatio"], "16:9")

    def test_base_with_v1beta_and_model_prefix_is_normalized(self):
        env = {"GEMINI_IMAGE_API_KEY": "gem-test",
               "GEMINI_IMAGE_BASE_URL": "https://generativelanguage.googleapis.com/v1beta/",
               "GEMINI_IMAGE_MODEL": "models/gemini-2.5-flash-image"}
        with Env(**env):
            with patch("requests.post", return_value=_image_response()) as post:
                result = self.tool._run("a cat", str(self.output))
        self.assertTrue(result["success"], result)
        self.assertEqual(
            post.call_args.args[0],
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
        )

    def test_reference_image_is_inline_data(self):
        with Env(GEMINI_IMAGE_API_KEY="gem-test"):
            with patch("requests.post", return_value=_image_response()) as post:
                result = self.tool._run(
                    "make it blue",
                    str(self.output),
                    reference_image_path=str(self.reference),
                    size="2K",
                )
        self.assertTrue(result["success"], result)
        body = post.call_args.kwargs["json"]
        parts = body["contents"][0]["parts"]
        self.assertEqual(parts[0], {"text": "make it blue"})
        inline = parts[1]["inlineData"]
        self.assertEqual(inline["mimeType"], "image/png")
        self.assertEqual(base64.b64decode(inline["data"]), PNG_BYTES)
        self.assertEqual(body["generationConfig"]["imageConfig"]["imageSize"], "2K")
        self.assertEqual(body["generationConfig"]["imageConfig"]["aspectRatio"], "9:16")

    def test_unsupported_aspect_ratio_maps_to_nearest_supported(self):
        with Env(GEMINI_IMAGE_API_KEY="gem-test"):
            with patch("requests.post", return_value=_image_response()) as post:
                result = self.tool._run("a cat", str(self.output), aspect_ratio="4:7")
        self.assertTrue(result["success"], result)
        ratio = post.call_args.kwargs["json"]["generationConfig"]["imageConfig"]["aspectRatio"]
        self.assertIn(ratio, {"1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"})
        self.assertEqual(ratio, "9:16")

    def test_blocked_prompt_returns_error(self):
        blocked = FakeResponse(200, {"candidates": [{"finishReason": "SAFETY", "content": {"parts": []}}]})
        with Env(GEMINI_IMAGE_API_KEY="gem-test"):
            with patch("requests.post", return_value=blocked):
                result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("SAFETY", result["error"])
        self.assertFalse(self.output.exists())

    def test_http_error_and_missing_key(self):
        error = FakeResponse(400, {"error": {"message": "API key not valid"}})
        with Env(GEMINI_IMAGE_API_KEY="gem-test"):
            with patch("requests.post", return_value=error):
                result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("400", result["error"])
        self.assertIn("API key not valid", result["error"])
        with Env():
            result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("GEMINI_IMAGE_API_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
