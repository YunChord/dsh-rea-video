from __future__ import annotations

import unittest
from pathlib import Path
from unittest.mock import patch

from _support import VIDEO_BYTES, Env, FakeResponse, make_test_output

from custom_tools.video_generation.runway_video_tool import RunwayVideoGeneratorTool


class RunwayVideoToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = RunwayVideoGeneratorTool()
        self.out = make_test_output(self)
        self.frame = Path(self.out).parent / "frame.png"
        self.frame.write_bytes(b"\x89PNG\r\n\x1a\nframe")

    def test_text_to_video_falls_back_to_text_capable_model(self):
        created = FakeResponse(200, {"id": "r1", "status": "PENDING"})
        polled = FakeResponse(
            200, {"id": "r1", "status": "SUCCEEDED", "output": ["https://cdn.example/runway.mp4"]}
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(RUNWAY_API_KEY="rw-test"):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[polled, download]
            ) as get, patch("time.sleep"):
                result = self.tool._run(
                    "a sunrise", output_dir=str(self.out), duration=5, poll_interval=0, max_wait=5
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), VIDEO_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.dev.runwayml.com/v1/text_to_video")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer rw-test")
        self.assertEqual(kwargs["headers"]["X-Runway-Version"], "2024-11-06")
        body = kwargs["json"]
        self.assertEqual(body["model"], "gen4.5")
        self.assertEqual(body["promptText"], "a sunrise")
        self.assertEqual(body["ratio"], "720:1280")
        self.assertEqual(body["duration"], 5)
        self.assertEqual(get.call_args_list[0].args[0], "https://api.dev.runwayml.com/v1/tasks/r1")
        self.assertEqual(get.call_args_list[1].args[0], "https://cdn.example/runway.mp4")

    def test_image_to_video_inlines_local_image_as_data_uri(self):
        created = FakeResponse(200, {"id": "r2", "status": "PENDING"})
        polled = FakeResponse(200, {"id": "r2", "status": "SUCCEEDED", "output": ["https://cdn.example/r2.mp4"]})
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(RUNWAY_API_KEY="rw-test"), patch("requests.post", return_value=created) as post, patch(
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
        self.assertEqual(args[0], "https://api.dev.runwayml.com/v1/image_to_video")
        body = kwargs["json"]
        self.assertEqual(body["model"], "gen4_turbo")
        self.assertTrue(body["promptImage"].startswith("data:image/png;base64,"))

    def test_http_error_and_missing_key_are_returned(self):
        error = FakeResponse(400, {"error": {"message": "Invalid ratio"}})
        with Env(RUNWAY_API_KEY="rw-test"), patch("requests.post", return_value=error):
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("400", result["error"])
        self.assertIn("Invalid ratio", result["error"])
        with Env():
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("RUNWAY_API_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
