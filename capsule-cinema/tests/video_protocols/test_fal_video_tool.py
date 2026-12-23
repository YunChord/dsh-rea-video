from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from _support import VIDEO_BYTES, Env, FakeResponse, make_test_output

from custom_tools.video_generation.fal_video_tool import FalVideoGeneratorTool


class FakeFalClient:
    def __init__(self):
        self.submissions = []
        self.uploads = []

    def submit(self, endpoint, arguments):
        self.submissions.append((endpoint, arguments))
        return SimpleNamespace(request_id="req_1")

    def status(self, endpoint, request_id):
        return {"status": "COMPLETED", "request_id": request_id}

    def result(self, endpoint, request_id):
        return {"video": {"url": "https://cdn.example/fal.mp4"}}

    def upload_file(self, path):
        self.uploads.append(Path(path))
        return "https://fal.media/uploaded"


class FalVideoToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = FalVideoGeneratorTool()
        self.out = make_test_output(self)
        self.frame = Path(self.out).parent / "frame.png"
        self.frame.write_bytes(b"\x89PNG\r\n\x1a\nframe")

    def test_text_to_video_submits_polls_and_downloads(self):
        fake = FakeFalClient()
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(FAL_API_KEY="fal-test"), patch.dict(sys.modules, {"fal_client": fake}), patch(
            "requests.get", return_value=download
        ) as get:
            result = self.tool._run(
                "a cat surfing",
                output_dir=str(self.out),
                duration=5,
                poll_interval=0,
                max_wait=5,
            )
        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), VIDEO_BYTES)
        endpoint, arguments = fake.submissions[0]
        self.assertEqual(endpoint, "fal-ai/kling-video/v3/pro/text-to-video")
        self.assertEqual(arguments["prompt"], "a cat surfing")
        self.assertEqual(arguments["aspect_ratio"], "9:16")
        self.assertEqual(arguments["duration"], "5")
        self.assertEqual(get.call_args.args[0], "https://cdn.example/fal.mp4")

    def test_image_to_video_swaps_endpoint_and_uploads_local_file(self):
        fake = FakeFalClient()
        download = FakeResponse(200, content=VIDEO_BYTES)
        with Env(FAL_API_KEY="fal-test"), patch.dict(sys.modules, {"fal_client": fake}), patch(
            "requests.get", return_value=download
        ):
            result = self.tool._run(
                "animate",
                output_dir=str(self.out),
                generation_type="image_to_video",
                image_path=str(self.frame),
                poll_interval=0,
                max_wait=5,
            )
        self.assertTrue(result["success"], result)
        endpoint, arguments = fake.submissions[0]
        self.assertEqual(endpoint, "fal-ai/kling-video/v3/pro/image-to-video")
        self.assertEqual(arguments["image_url"], "https://fal.media/uploaded")
        self.assertEqual(len(fake.uploads), 1)
        self.assertEqual(fake.uploads[0].name, "frame.png")

    def test_submit_error_and_missing_key_are_returned(self):
        class FailingFalClient(FakeFalClient):
            def submit(self, endpoint, arguments):
                raise RuntimeError("fal rejected the request")

        with Env(FAL_API_KEY="fal-test"), patch.dict(sys.modules, {"fal_client": FailingFalClient()}):
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("fal rejected the request", result["error"])
        with Env():
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("FAL_API_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
