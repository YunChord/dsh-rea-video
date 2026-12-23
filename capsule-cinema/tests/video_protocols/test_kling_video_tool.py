from __future__ import annotations

import base64
import json
import unittest
from pathlib import Path
from unittest.mock import patch

from _support import VIDEO_BYTES, Env, FakeResponse, make_test_output

from custom_tools.video_generation.kling_video_tool import KlingVideoGeneratorTool


def _jwt_payload(token):
    _, payload, _ = token.split(".")
    padding = "=" * (-len(payload) % 4)
    return json.loads(base64.urlsafe_b64decode(payload + padding))


class KlingVideoToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = KlingVideoGeneratorTool()
        self.out = make_test_output(self)
        self.first = Path(self.out).parent / "first.png"
        self.last = Path(self.out).parent / "last.png"
        self.first.write_bytes(b"\x89PNG\r\n\x1a\nfirst")
        self.last.write_bytes(b"\x89PNG\r\n\x1a\nlast")

    def test_text_to_video_builds_hs256_jwt_and_downloads(self):
        created = FakeResponse(200, {"code": 0, "data": {"task_id": "k1", "task_status": "submitted"}})
        polled = FakeResponse(
            200,
            {
                "code": 0,
                "data": {
                    "task_id": "k1",
                    "task_status": "succeed",
                    "task_result": {"videos": [{"url": "https://cdn.example/kling.mp4"}]},
                },
            },
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        env = {"KLING_ACCESS_KEY": "ak-test", "KLING_SECRET_KEY": "sk-test"}
        with Env(**env):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[polled, download]
            ) as get, patch("time.sleep"):
                result = self.tool._run(
                    "a girl on a train",
                    output_dir=str(self.out),
                    duration=5,
                    poll_interval=0,
                    max_wait=5,
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), VIDEO_BYTES)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api-beijing.klingai.com/v1/videos/text2video")
        authorization = kwargs["headers"]["Authorization"]
        self.assertTrue(authorization.startswith("Bearer "))
        token = authorization.split(" ", 1)[1]
        claims = _jwt_payload(token)
        self.assertEqual(claims["iss"], "ak-test")
        self.assertGreater(claims["exp"], claims["nbf"])
        body = kwargs["json"]
        self.assertEqual(body["model_name"], "kling-v2-6")
        self.assertEqual(body["prompt"], "a girl on a train")
        self.assertEqual(body["aspect_ratio"], "9:16")
        self.assertEqual(body["duration"], "5")
        self.assertEqual(get.call_args_list[0].args[0], "https://api-beijing.klingai.com/v1/videos/text2video/k1")
        self.assertEqual(get.call_args_list[1].args[0], "https://cdn.example/kling.mp4")

    def test_api_key_uses_new_standard_endpoint(self):
        created = FakeResponse(200, {"code": 0, "data": {"id": "new1", "status": "submitted"}})
        polled = FakeResponse(
            200,
            {
                "code": 0,
                "data": [
                    {
                        "id": "new1",
                        "status": "succeeded",
                        "outputs": [{"type": "video", "url": "https://cdn.example/kling-new.mp4"}],
                    }
                ],
            },
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        env = {"KLING_API_KEY": "kling-key-test"}
        with Env(**env), patch("requests.post", return_value=created) as post, patch(
            "requests.get", side_effect=[polled, download]
        ) as get, patch("time.sleep"):
            result = self.tool._run(
                "a lighthouse at dusk",
                output_dir=str(self.out),
                duration=5,
                aspect_ratio="16:9",
                poll_interval=0,
                max_wait=5,
            )
        self.assertTrue(result["success"], result)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api-beijing.klingai.com/text-to-video/kling-3.0")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer kling-key-test")
        self.assertEqual(kwargs["json"]["prompt"], "a lighthouse at dusk")
        self.assertEqual(kwargs["json"]["settings"]["duration"], 5)
        self.assertEqual(kwargs["json"]["settings"]["aspect_ratio"], "16:9")
        self.assertEqual(get.call_args_list[0].args[0], "https://api-beijing.klingai.com/tasks")
        self.assertEqual(get.call_args_list[0].kwargs["params"], {"task_ids": "new1"})
        self.assertEqual(get.call_args_list[1].args[0], "https://cdn.example/kling-new.mp4")

    def test_first_last_frame_sends_plain_base64_image_and_tail(self):
        created = FakeResponse(200, {"code": 0, "data": {"task_id": "k2", "task_status": "submitted"}})
        polled = FakeResponse(
            200,
            {
                "code": 0,
                "data": {
                    "task_id": "k2",
                    "task_status": "succeed",
                    "task_result": {"videos": [{"url": "https://cdn.example/kling2.mp4"}]},
                },
            },
        )
        download = FakeResponse(200, content=VIDEO_BYTES)
        env = {"KLING_ACCESS_KEY": "ak-test", "KLING_SECRET_KEY": "sk-test"}
        with Env(**env), patch("requests.post", return_value=created) as post, patch(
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
        self.assertEqual(args[0], "https://api-beijing.klingai.com/v1/videos/image2video")
        body = kwargs["json"]
        self.assertEqual(base64.b64decode(body["image"]), self.first.read_bytes())
        self.assertEqual(base64.b64decode(body["image_tail"]), self.last.read_bytes())

    def test_task_failure_and_http_error_are_returned(self):
        created = FakeResponse(200, {"code": 0, "data": {"task_id": "k3", "task_status": "submitted"}})
        polled = FakeResponse(
            200,
            {"code": 0, "data": {"task_id": "k3", "task_status": "failed", "task_status_msg": "nsfw"}},
        )
        env = {"KLING_ACCESS_KEY": "ak-test", "KLING_SECRET_KEY": "sk-test"}
        with Env(**env), patch("requests.post", return_value=created), patch(
            "requests.get", return_value=polled
        ), patch("time.sleep"):
            result = self.tool._run("x", output_dir=str(self.out), poll_interval=0, max_wait=5)
        self.assertFalse(result["success"])
        self.assertIn("nsfw", result["error"])
        error = FakeResponse(200, {"code": 1201, "message": "Invalid parameter: prompt"})
        with Env(**env), patch("requests.post", return_value=error):
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("1201", result["error"])
        with Env():
            result = self.tool._run("x", output_dir=str(self.out))
        self.assertFalse(result["success"])
        self.assertIn("KLING_ACCESS_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
