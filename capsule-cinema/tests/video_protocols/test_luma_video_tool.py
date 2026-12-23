from __future__ import annotations

import unittest
from pathlib import Path
from unittest.mock import patch

from _support import VIDEO_BYTES, Env, FakeResponse, make_test_output

from custom_tools.video_generation.luma_video_tool import LumaVideoGeneratorTool


class LumaVideoToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = LumaVideoGeneratorTool()
        self.out = make_test_output(self)

    def test_text_to_video_polls_generation_and_downloads(self):
        created = FakeResponse(200, {"id": "l1", "state": "dreaming"})
        polled = FakeResponse(
            200,
            {
                "id": "l1",
                "state": "completed",
                "assets": {"video": "https://cdn.example/luma.mp4"},
            },
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(LUMA_API_KEY="luma-test"):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[polled, download]
            ) as get, patch("time.sleep"):
                result = self.tool._run(
                    "a tiger walking in snow",
                    output_dir=str(self.out),
                    duration=5,
                    poll_interval=0,
                    max_wait=5,
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), VIDEO_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.lumalabs.ai/dream-machine/v1/generations")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer luma-test")
        body = kwargs["json"]
        self.assertEqual(body["model"], "ray-2")
        self.assertEqual(body["prompt"], "a tiger walking in snow")
        self.assertEqual(body["aspect_ratio"], "9:16")
        self.assertEqual(body["duration"], "5s")
        self.assertEqual(
            get.call_args_list[0].args[0],
            "https://api.lumalabs.ai/dream-machine/v1/generations/l1",
        )

    def test_image_to_video_uses_keyframes_url(self):
        created = FakeResponse(200, {"id": "l2", "state": "dreaming"})
        polled = FakeResponse(
            200, {"id": "l2", "state": "completed", "assets": {"video": "https://cdn.example/l2.mp4"}}
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(LUMA_API_KEY="luma-test"), patch("requests.post", return_value=created) as post, patch(
            "requests.get", side_effect=[polled, download]
        ), patch("time.sleep"):
            result = self.tool._run(
                "animate",
                output_dir=str(self.out),
                generation_type="image_to_video",
                image_path="https://images.example/frame.png",
                poll_interval=0,
                max_wait=5,
            )
        self.assertTrue(result["success"], result)
        body = post.call_args.kwargs["json"]
        self.assertEqual(
            body["keyframes"]["frame0"], {"type": "image", "url": "https://images.example/frame.png"}
        )

    def test_local_frame_without_uploader_reports_upload_error(self):
        frame = Path(self.out).parent / "frame.png"
        frame.write_bytes(b"\x89PNG\r\n\x1a\nframe")
        with Env(LUMA_API_KEY="luma-test"):
            result = self.tool._run(
                "animate",
                output_dir=str(self.out),
                generation_type="image_to_video",
                image_path=str(frame),
            )
        self.assertFalse(result["success"])
        self.assertIn("upload", result["error"].lower())

    def test_failed_state_and_missing_key_are_returned(self):
        created = FakeResponse(200, {"id": "l3", "state": "dreaming"})
        polled = FakeResponse(200, {"id": "l3", "state": "failed", "failure_reason": "moderation"})
        with Env(LUMA_API_KEY="luma-test"), patch("requests.post", return_value=created), patch(
            "requests.get", return_value=polled
        ), patch("time.sleep"):
            result = self.tool._run("x", output_dir=str(self.out), poll_interval=0, max_wait=5)
        self.assertFalse(result["success"])
        self.assertIn("moderation", result["error"])
        with Env():
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("LUMA_API_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
