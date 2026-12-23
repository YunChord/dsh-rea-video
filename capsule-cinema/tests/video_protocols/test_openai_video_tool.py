from __future__ import annotations

import unittest
from pathlib import Path
from unittest.mock import patch

from _support import VIDEO_BYTES, Env, FakeResponse, make_test_output

from custom_tools.video_generation.openai_video_tool import OpenAIVideoGeneratorTool


class OpenAIVideoToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = OpenAIVideoGeneratorTool()
        self.out = make_test_output(self)
        self.frame = Path(self.out).parent / "frame.png"
        self.frame.write_bytes(b"\x89PNG\r\n\x1a\nframe")

    def test_text_to_video_polls_and_downloads(self):
        created = FakeResponse(200, {"id": "vid_1", "status": "queued", "model": "sora-2"})
        polled = FakeResponse(
            200,
            {"id": "vid_1", "status": "completed", "model": "sora-2", "size": "720x1280", "seconds": "8"},
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(OPENAI_VIDEO_API_KEY="sk-test"):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[polled, download]
            ) as get, patch("time.sleep"):
                result = self.tool._run(
                    "a cat walking", output_dir=str(self.out), duration=8, poll_interval=0, max_wait=5
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), VIDEO_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.openai.com/v1/videos")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer sk-test")
        payload = kwargs["json"]
        self.assertEqual(payload["model"], "sora-2")
        self.assertEqual(payload["prompt"], "a cat walking")
        self.assertEqual(payload["size"], "720x1280")
        self.assertEqual(payload["seconds"], "8")
        self.assertEqual(get.call_args_list[0].args[0], "https://api.openai.com/v1/videos/vid_1")
        self.assertEqual(get.call_args_list[1].args[0], "https://api.openai.com/v1/videos/vid_1/content")
        self.assertEqual(get.call_args_list[1].kwargs["headers"]["Authorization"], "Bearer sk-test")
        self.assertEqual(result["task_id"], "vid_1")

    def test_image_to_video_sends_multipart_input_reference(self):
        created = FakeResponse(200, {"id": "vid_2", "status": "in_progress"})
        polled = FakeResponse(200, {"id": "vid_2", "status": "completed"})
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(OPENAI_VIDEO_API_KEY="sk-test"), patch(
            "requests.post", return_value=created
        ) as post, patch("requests.get", side_effect=[polled, download]), patch("time.sleep"):
            result = self.tool._run(
                "animate this",
                output_dir=str(self.out),
                generation_type="image_to_video",
                image_path=str(self.frame),
                duration=4,
                poll_interval=0,
                max_wait=5,
            )
        self.assertTrue(result["success"], result)
        kwargs = post.call_args.kwargs
        self.assertNotIn("json", kwargs)
        self.assertEqual(kwargs["data"]["model"], "sora-2")
        self.assertEqual(kwargs["data"]["seconds"], "4")
        filename, content, mime = kwargs["files"]["input_reference"]
        self.assertEqual(filename, "frame.png")
        self.assertEqual(content, self.frame.read_bytes())
        self.assertEqual(mime, "image/png")

    def test_http_error_is_returned_not_raised(self):
        error = FakeResponse(401, {"error": {"message": "Incorrect API key"}})
        with Env(OPENAI_VIDEO_API_KEY="sk-test"), patch("requests.post", return_value=error):
            result = self.tool._run("a cat", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("401", result["error"])
        self.assertIn("Incorrect API key", result["error"])

    def test_missing_key_and_unsupported_ratio(self):
        with Env():
            result = self.tool._run("a cat", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("OPENAI_VIDEO_API_KEY", result["error"])
        with Env(OPENAI_VIDEO_API_KEY="sk-test"):
            result = self.tool._run("a cat", output_dir=str(self.out), aspect_ratio="1:1")
        self.assertFalse(result["success"])
        self.assertIn("aspect_ratio", result["error"])


if __name__ == "__main__":
    unittest.main()
