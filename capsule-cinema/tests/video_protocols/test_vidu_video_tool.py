from __future__ import annotations

import unittest
from pathlib import Path
from unittest.mock import patch

from _support import VIDEO_BYTES, Env, FakeResponse, make_test_output

from custom_tools.video_generation.vidu_video_tool import ViduVideoGeneratorTool


class ViduVideoToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = ViduVideoGeneratorTool()
        self.out = make_test_output(self)
        self.frame = Path(self.out).parent / "frame.png"
        self.frame.write_bytes(b"\x89PNG\r\n\x1a\nframe")

    def test_text_to_video_polls_creations_and_downloads(self):
        created = FakeResponse(200, {"task_id": "v1", "state": "queueing"})
        polled = FakeResponse(
            200, {"id": "v1", "state": "success", "creations": [{"url": "https://cdn.example/vidu.mp4"}]}
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(VIDU_API_KEY="vidu-test"):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[polled, download]
            ) as get, patch("time.sleep"):
                result = self.tool._run(
                    "an astronaut walking through fog",
                    output_dir=str(self.out),
                    duration=5,
                    poll_interval=0,
                    max_wait=5,
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), VIDEO_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.vidu.com/ent/v2/text2video")
        self.assertEqual(kwargs["headers"]["Authorization"], "Token vidu-test")
        body = kwargs["json"]
        self.assertEqual(body["model"], "viduq2")
        self.assertEqual(body["prompt"], "an astronaut walking through fog")
        self.assertEqual(body["aspect_ratio"], "9:16")
        self.assertEqual(body["duration"], 5)
        self.assertEqual(
            get.call_args_list[0].args[0], "https://api.vidu.com/ent/v2/tasks/v1/creations"
        )

    def test_image_to_video_inlines_local_image(self):
        created = FakeResponse(200, {"task_id": "v2", "state": "queueing"})
        polled = FakeResponse(
            200, {"id": "v2", "state": "success", "creations": [{"url": "https://cdn.example/v2.mp4"}]}
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(VIDU_API_KEY="vidu-test"), patch("requests.post", return_value=created) as post, patch(
            "requests.get", side_effect=[polled, download]
        ), patch("time.sleep"):
            result = self.tool._run(
                "animate",
                output_dir=str(self.out),
                generation_type="image_to_video",
                image_path=str(self.frame),
                poll_interval=0,
                max_wait=5,
            )
        self.assertTrue(result["success"], result)
        self.assertEqual(post.call_args.args[0], "https://api.vidu.com/ent/v2/img2video")
        images = post.call_args.kwargs["json"]["images"]
        self.assertEqual(len(images), 1)
        self.assertTrue(images[0].startswith("data:image/png;base64,"))

    def test_task_failure_and_missing_key_are_returned(self):
        created = FakeResponse(200, {"task_id": "v3", "state": "queueing"})
        polled = FakeResponse(200, {"id": "v3", "state": "failed", "err_code": "ContentViolation"})
        with Env(VIDU_API_KEY="vidu-test"), patch("requests.post", return_value=created), patch(
            "requests.get", return_value=polled
        ), patch("time.sleep"):
            result = self.tool._run("x", output_dir=str(self.out), poll_interval=0, max_wait=5)
        self.assertFalse(result["success"])
        self.assertIn("ContentViolation", result["error"])
        with Env():
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("VIDU_API_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
