from __future__ import annotations

import unittest
from pathlib import Path
from unittest.mock import patch

from _support import VIDEO_BYTES, Env, FakeResponse, make_test_output

from custom_tools.video_generation.dashscope_video_tool import DashScopeVideoGeneratorTool


class DashScopeVideoToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = DashScopeVideoGeneratorTool()
        self.out = make_test_output(self)
        self.first = Path(self.out).parent / "first.png"
        self.last = Path(self.out).parent / "last.png"
        self.first.write_bytes(b"\x89PNG\r\n\x1a\nfirst")
        self.last.write_bytes(b"\x89PNG\r\n\x1a\nlast")

    def test_text_to_video_maps_model_size_and_downloads(self):
        created = FakeResponse(200, {"output": {"task_id": "d1", "task_status": "PENDING"}})
        polled = FakeResponse(
            200,
            {
                "output": {
                    "task_id": "d1",
                    "task_status": "SUCCEEDED",
                    "video_url": "https://cdn.example/wan.mp4",
                }
            },
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(DASHSCOPE_API_KEY="ds-test"):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[polled, download]
            ) as get, patch("time.sleep"):
                result = self.tool._run(
                    "a kitten running in the moonlight",
                    output_dir=str(self.out),
                    duration=5,
                    poll_interval=0,
                    max_wait=5,
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), VIDEO_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(
            args[0],
            "https://dashscope.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis",
        )
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer ds-test")
        self.assertEqual(kwargs["headers"]["X-DashScope-Async"], "enable")
        body = kwargs["json"]
        self.assertEqual(body["model"], "wan2.6-t2v")
        self.assertEqual(body["input"]["prompt"], "a kitten running in the moonlight")
        self.assertEqual(body["parameters"]["size"], "720*1280")
        self.assertEqual(body["parameters"]["duration"], 5)
        self.assertEqual(
            get.call_args_list[0].args[0], "https://dashscope.aliyuncs.com/api/v1/tasks/d1"
        )
        self.assertEqual(get.call_args_list[1].args[0], "https://cdn.example/wan.mp4")

    def test_first_last_frame_uses_image2video_endpoint_and_kf2v_model(self):
        created = FakeResponse(200, {"output": {"task_id": "d2", "task_status": "PENDING"}})
        polled = FakeResponse(
            200,
            {
                "output": {
                    "task_id": "d2",
                    "task_status": "SUCCEEDED",
                    "video_url": "https://cdn.example/wan2.mp4",
                }
            },
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(DASHSCOPE_API_KEY="ds-test"), patch("requests.post", return_value=created) as post, patch(
            "requests.get", side_effect=[polled, download]
        ), patch("time.sleep"):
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
        args, kwargs = post.call_args
        self.assertEqual(
            args[0],
            "https://dashscope.aliyuncs.com/api/v1/services/aigc/image2video/video-synthesis",
        )
        body = kwargs["json"]
        self.assertEqual(body["model"], "wan2.2-kf2v-flash")
        self.assertTrue(body["input"]["first_frame_url"].startswith("data:image/png;base64,"))
        self.assertTrue(body["input"]["last_frame_url"].startswith("data:image/png;base64,"))

    def test_multimodal_sends_reference_urls(self):
        created = FakeResponse(200, {"output": {"task_id": "d3", "task_status": "PENDING"}})
        polled = FakeResponse(
            200,
            {
                "output": {
                    "task_id": "d3",
                    "task_status": "SUCCEEDED",
                    "video_url": "https://cdn.example/wan3.mp4",
                }
            },
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(DASHSCOPE_API_KEY="ds-test"), patch("requests.post", return_value=created) as post, patch(
            "requests.get", side_effect=[polled, download]
        ), patch("time.sleep"):
            result = self.tool._run(
                "character1 walks",
                output_dir=str(self.out),
                generation_type="multimodal",
                image_path="https://images.example/ref.png",
                video_paths=["https://videos.example/ref.mp4"],
                poll_interval=0,
                max_wait=5,
            )
        self.assertTrue(result["success"], result)
        body = post.call_args.kwargs["json"]
        self.assertEqual(body["model"], "wan2.6-r2v-flash")
        self.assertEqual(
            body["input"]["reference_urls"],
            ["https://images.example/ref.png", "https://videos.example/ref.mp4"],
        )
        self.assertEqual(body["parameters"]["size"], "720*1280")

    def test_provider_error_and_missing_key_are_returned(self):
        error = FakeResponse(200, {"code": "InvalidApiKey", "message": "No API-key provided."})
        with Env(DASHSCOPE_API_KEY="ds-test"), patch("requests.post", return_value=error):
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("InvalidApiKey", result["error"])
        with Env():
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("DASHSCOPE_API_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
