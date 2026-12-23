from __future__ import annotations

import unittest
from pathlib import Path
from unittest.mock import patch

from _support import VIDEO_BYTES, Env, FakeResponse, make_test_output

from custom_tools.video_generation.replicate_video_tool import ReplicateVideoGeneratorTool


class ReplicateVideoToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = ReplicateVideoGeneratorTool()
        self.out = make_test_output(self)
        self.frame = Path(self.out).parent / "frame.png"
        self.frame.write_bytes(b"\x89PNG\r\n\x1a\nframe")

    def test_official_model_prediction_polls_and_downloads(self):
        created = FakeResponse(200, {"id": "p1", "status": "starting"})
        polled = FakeResponse(
            200,
            {
                "id": "p1",
                "status": "succeeded",
                "output": ["https://replicate.delivery/p1.mp4"],
            },
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        env = {"REPLICATE_API_TOKEN": "r8-test", "REPLICATE_VIDEO_MODEL": "owner/name"}
        with Env(**env):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[polled, download]
            ) as get, patch("time.sleep"):
                result = self.tool._run(
                    "a bear riding a bicycle",
                    output_dir=str(self.out),
                    duration=5,
                    poll_interval=0,
                    max_wait=5,
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), VIDEO_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.replicate.com/v1/models/owner/name/predictions")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer r8-test")
        self.assertNotIn("version", kwargs["json"])
        self.assertEqual(kwargs["json"]["input"]["prompt"], "a bear riding a bicycle")
        self.assertEqual(kwargs["json"]["input"]["duration"], 5)
        self.assertEqual(get.call_args_list[0].args[0], "https://api.replicate.com/v1/predictions/p1")
        self.assertEqual(get.call_args_list[1].args[0], "https://replicate.delivery/p1.mp4")
        self.assertEqual(get.call_args_list[1].kwargs["headers"]["Authorization"], "Bearer r8-test")

    def test_versioned_endpoint_and_local_image_data_url(self):
        created = FakeResponse(200, {"id": "p2", "status": "starting"})
        polled = FakeResponse(
            200, {"id": "p2", "status": "succeeded", "output": "https://replicate.delivery/p2.mp4"}
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        env = {
            "REPLICATE_API_TOKEN": "r8-test",
            "REPLICATE_VIDEO_MODEL": "owner/name",
            "REPLICATE_VIDEO_VERSION": "abc123",
        }
        with Env(**env), patch("requests.post", return_value=created) as post, patch(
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
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.replicate.com/v1/predictions")
        self.assertEqual(kwargs["json"]["version"], "abc123")
        self.assertTrue(kwargs["json"]["input"]["image"].startswith("data:image/png;base64,"))

    def test_failed_prediction_and_missing_token_are_returned(self):
        created = FakeResponse(200, {"id": "p3", "status": "starting"})
        polled = FakeResponse(200, {"id": "p3", "status": "failed", "error": "NSFW content"})
        env = {"REPLICATE_API_TOKEN": "r8-test", "REPLICATE_VIDEO_MODEL": "owner/name"}
        with Env(**env), patch("requests.post", return_value=created), patch(
            "requests.get", return_value=polled
        ), patch("time.sleep"):
            result = self.tool._run("x", output_dir=str(self.out), poll_interval=0, max_wait=5)
        self.assertFalse(result["success"])
        self.assertIn("NSFW content", result["error"])
        with Env(REPLICATE_VIDEO_MODEL="owner/name"):
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("REPLICATE_API_TOKEN", result["error"])


if __name__ == "__main__":
    unittest.main()
