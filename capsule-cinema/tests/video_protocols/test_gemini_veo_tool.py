from __future__ import annotations

import base64
import unittest
from pathlib import Path
from unittest.mock import patch

from _support import VIDEO_BYTES, Env, FakeResponse, make_test_output

from custom_tools.video_generation.gemini_veo_tool import GeminiVeoVideoGeneratorTool


class GeminiVeoToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = GeminiVeoVideoGeneratorTool()
        self.out = make_test_output(self)
        self.first = Path(self.out).parent / "first.png"
        self.last = Path(self.out).parent / "last.png"
        self.first.write_bytes(b"\x89PNG\r\n\x1a\nfirst")
        self.last.write_bytes(b"\x89PNG\r\n\x1a\nlast")

    def test_text_to_video_uses_predict_long_running_and_downloads(self):
        created = FakeResponse(200, {"name": "operations/op1"})
        polled = FakeResponse(
            200,
            {
                "name": "operations/op1",
                "done": True,
                "response": {
                    "generateVideoResponse": {
                        "generatedSamples": [{"video": {"uri": "https://files.example/veo.mp4"}}]
                    }
                },
            },
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(GEMINI_VIDEO_API_KEY="gm-test"):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[polled, download]
            ) as get, patch("time.sleep"):
                result = self.tool._run(
                    "a lion in the savannah",
                    output_dir=str(self.out),
                    duration=8,
                    poll_interval=0,
                    max_wait=5,
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), VIDEO_BYTES)
        self.assertEqual(
            post.call_args.args[0],
            "https://generativelanguage.googleapis.com/v1beta/models/"
            "veo-3.1-fast-generate-001:predictLongRunning",
        )
        self.assertEqual(post.call_args.kwargs["headers"]["x-goog-api-key"], "gm-test")
        payload = post.call_args.kwargs["json"]
        self.assertEqual(payload["instances"][0]["prompt"], "a lion in the savannah")
        self.assertEqual(payload["parameters"]["aspectRatio"], "9:16")
        self.assertEqual(payload["parameters"]["durationSeconds"], "8")
        self.assertEqual(
            get.call_args_list[0].args[0],
            "https://generativelanguage.googleapis.com/v1beta/operations/op1",
        )
        self.assertEqual(get.call_args_list[1].args[0], "https://files.example/veo.mp4")
        self.assertEqual(get.call_args_list[1].kwargs["headers"]["x-goog-api-key"], "gm-test")
        self.assertEqual(result["task_id"], "operations/op1")

    def test_first_last_frame_inline_images_and_inline_video(self):
        created = FakeResponse(200, {"name": "operations/op2"})
        polled = FakeResponse(
            200,
            {
                "name": "operations/op2",
                "done": True,
                "response": {
                    "generateVideoResponse": {
                        "generatedSamples": [
                            {"video": {"bytesBase64Encoded": base64.b64encode(VIDEO_BYTES).decode()}}
                        ]
                    }
                },
            },
        )
        with Env(GEMINI_VIDEO_API_KEY="gm-test"), patch(
            "requests.post", return_value=created
        ) as post, patch("requests.get", return_value=polled), patch("time.sleep"):
            result = self.tool._run(
                "morph",
                output_dir=str(self.out),
                generation_type="first_last_frame",
                start_image_path=str(self.first),
                end_image_path=str(self.last),
                poll_interval=0,
                max_wait=5,
            )
        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), VIDEO_BYTES)
        instance = post.call_args.kwargs["json"]["instances"][0]
        self.assertEqual(instance["image"]["inlineData"]["mimeType"], "image/png")
        self.assertEqual(instance["lastFrame"]["inlineData"]["mimeType"], "image/png")
        self.assertEqual(
            base64.b64decode(instance["image"]["inlineData"]["data"]), self.first.read_bytes()
        )

    def test_http_error_and_missing_key_are_returned_not_raised(self):
        error = FakeResponse(403, {"error": {"message": "API key not valid"}})
        with Env(GEMINI_VIDEO_API_KEY="gm-test"), patch("requests.post", return_value=error):
            result = self.tool._run("a cat", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("403", result["error"])
        self.assertIn("API key not valid", result["error"])
        with Env():
            result = self.tool._run("a cat", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("GEMINI_VIDEO_API_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
