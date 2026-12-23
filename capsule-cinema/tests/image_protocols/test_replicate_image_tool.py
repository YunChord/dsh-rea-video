from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from _support import PNG_BYTES, Env, FakeResponse

from custom_tools.image_generation.replicate_image_tool import ReplicateImageGeneratorTool


class ReplicateImageToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = ReplicateImageGeneratorTool()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / "nested" / "image.png"
        self.reference = Path(self.tmp.name) / "ref.png"
        self.reference.write_bytes(PNG_BYTES)
        self.download = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})

    def test_model_endpoint_polls_until_succeeded(self):
        created = FakeResponse(
            200,
            {
                "id": "pred-1",
                "status": "starting",
                "urls": {"get": "https://api.replicate.com/v1/predictions/pred-1"},
            },
        )
        processing = FakeResponse(
            200,
            {
                "id": "pred-1",
                "status": "processing",
                "urls": {"get": "https://api.replicate.com/v1/predictions/pred-1"},
            },
        )
        succeeded = FakeResponse(
            200,
            {
                "id": "pred-1",
                "status": "succeeded",
                "output": ["https://replicate.delivery/out.png"],
            },
        )
        env = {"REPLICATE_API_TOKEN": "r8-test", "REPLICATE_IMAGE_MODEL": "black-forest-labs/flux-schnell"}
        with Env(**env):
            with patch("requests.post", return_value=created) as post, patch(
                "requests.get", side_effect=[processing, succeeded, self.download]
            ) as get, patch("time.sleep"):
                result = self.tool._run("a cat", str(self.output), aspect_ratio="9:16", poll_interval=0)
        self.assertTrue(result["success"], result)
        self.assertEqual(self.output.read_bytes(), PNG_BYTES)
        self.assertEqual(result["prediction_id"], "pred-1")
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer r8-test")
        self.assertEqual(kwargs["json"], {"input": {"prompt": "a cat", "aspect_ratio": "9:16"}})
        poll_calls = [call for call in get.call_args_list if "predictions/pred-1" in call.args[0]]
        self.assertEqual(len(poll_calls), 2)
        self.assertEqual(poll_calls[0].args[0], "https://api.replicate.com/v1/predictions/pred-1")
        self.assertEqual(get.call_args_list[-1].args[0], "https://replicate.delivery/out.png")

    def test_version_endpoint(self):
        created = FakeResponse(
            200,
            {
                "id": "pred-2",
                "status": "succeeded",
                "output": "https://replicate.delivery/v.png",
            },
        )
        env = {"REPLICATE_API_TOKEN": "r8-test", "REPLICATE_IMAGE_VERSION": "abc123version"}
        with Env(**env):
            with patch("requests.post", return_value=created) as post, patch("requests.get", return_value=self.download):
                result = self.tool._run("a cat", str(self.output))
        self.assertTrue(result["success"], result)
        self.assertEqual(post.call_args.args[0], "https://api.replicate.com/v1/predictions")
        body = post.call_args.kwargs["json"]
        self.assertEqual(body["version"], "abc123version")
        self.assertEqual(body["input"]["prompt"], "a cat")

    def test_kontext_reference_mapping(self):
        created = FakeResponse(
            200,
            {"id": "pred-3", "status": "succeeded", "output": "https://replicate.delivery/k.png"},
        )
        env = {"REPLICATE_API_TOKEN": "r8-test", "REPLICATE_IMAGE_MODEL": "black-forest-labs/flux-kontext-pro"}
        with Env(**env):
            with patch("requests.post", return_value=created) as post, patch("requests.get", return_value=self.download):
                result = self.tool._run("make it blue", str(self.output), reference_image_path=str(self.reference))
        self.assertTrue(result["success"], result)
        prediction_input = post.call_args.kwargs["json"]["input"]
        self.assertTrue(prediction_input["input_image"].startswith("data:image/png;base64,"))
        self.assertEqual(prediction_input["aspect_ratio"], "9:16")
        self.assertEqual(post.call_args.args[0], "https://api.replicate.com/v1/models/black-forest-labs/flux-kontext-pro/predictions")

    def test_sdxl_uses_width_and_height(self):
        created = FakeResponse(
            200,
            {"id": "pred-4", "status": "succeeded", "output": ["https://replicate.delivery/s.png"]},
        )
        env = {"REPLICATE_API_TOKEN": "r8-test", "REPLICATE_IMAGE_MODEL": "stability-ai/sdxl"}
        with Env(**env):
            with patch("requests.post", return_value=created) as post, patch("requests.get", return_value=self.download):
                result = self.tool._run("a cat", str(self.output), aspect_ratio="9:16")
        self.assertTrue(result["success"], result)
        prediction_input = post.call_args.kwargs["json"]["input"]
        self.assertEqual(prediction_input["width"], 768)
        self.assertEqual(prediction_input["height"], 1344)
        self.assertNotIn("aspect_ratio", prediction_input)

    def test_nano_banana_reference_uses_image_input_list(self):
        created = FakeResponse(
            200,
            {"id": "pred-5", "status": "succeeded", "output": ["https://replicate.delivery/n.png"]},
        )
        env = {"REPLICATE_API_TOKEN": "r8-test", "REPLICATE_IMAGE_MODEL": "google/nano-banana"}
        with Env(**env):
            with patch("requests.post", return_value=created) as post, patch("requests.get", return_value=self.download):
                result = self.tool._run(
                    "combine",
                    str(self.output),
                    reference_image_path="https://example.com/a.png",
                    reference_image_paths=[str(self.reference)],
                )
        self.assertTrue(result["success"], result)
        prediction_input = post.call_args.kwargs["json"]["input"]
        self.assertEqual(prediction_input["image_input"][0], "https://example.com/a.png")
        self.assertTrue(prediction_input["image_input"][1].startswith("data:image/png;base64,"))

    def test_failed_prediction_returns_error(self):
        created = FakeResponse(
            200,
            {
                "id": "pred-6",
                "status": "starting",
                "urls": {"get": "https://api.replicate.com/v1/predictions/pred-6"},
            },
        )
        failed = FakeResponse(
            200, {"id": "pred-6", "status": "failed", "error": "NSFW content detected"}
        )
        env = {"REPLICATE_API_TOKEN": "r8-test", "REPLICATE_IMAGE_MODEL": "black-forest-labs/flux-dev"}
        with Env(**env):
            with patch("requests.post", return_value=created), patch("requests.get", return_value=failed), patch(
                "time.sleep"
            ):
                result = self.tool._run("a cat", str(self.output), poll_interval=0)
        self.assertFalse(result["success"])
        self.assertIn("failed", result["error"])
        self.assertIn("NSFW content detected", result["error"])
        self.assertFalse(self.output.exists())

    def test_http_error_missing_target_and_missing_token(self):
        error = FakeResponse(422, {"detail": "Input validation failed"})
        env = {"REPLICATE_API_TOKEN": "r8-test", "REPLICATE_IMAGE_MODEL": "black-forest-labs/flux-dev"}
        with Env(**env):
            with patch("requests.post", return_value=error):
                result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("422", result["error"])
        self.assertIn("Input validation failed", result["error"])
        with Env(REPLICATE_API_TOKEN="r8-test"):
            result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("REPLICATE_IMAGE_MODEL", result["error"])
        with Env():
            result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("REPLICATE_API_TOKEN", result["error"])


if __name__ == "__main__":
    unittest.main()
