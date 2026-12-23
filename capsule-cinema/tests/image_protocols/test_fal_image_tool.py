from __future__ import annotations

import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

from _support import PNG_BYTES, Env, FakeResponse

from custom_tools.image_generation.fal_image_tool import FalImageGeneratorTool


class FakeFalClient:
    def __init__(self, result=None, error=None):
        self.result = result if result is not None else {"images": [{"url": "https://fal.media/output.png"}]}
        self.error = error
        self.uploads = []
        self.calls = []

    def upload_file(self, path):
        self.uploads.append(path)
        return f"https://fal.media/files/{len(self.uploads)}.png"

    def subscribe(self, application, arguments=None, with_logs=False, **kwargs):
        self.calls.append((application, arguments, with_logs, kwargs))
        if self.error:
            raise self.error
        return self.result


def _fake_module(client: FakeFalClient) -> types.ModuleType:
    module = types.ModuleType("fal_client")
    module.upload_file = client.upload_file
    module.subscribe = client.subscribe
    return module


class FalImageToolTests(unittest.TestCase):
    def setUp(self):
        self.tool = FalImageGeneratorTool()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / "nested" / "image.png"
        self.reference = Path(self.tmp.name) / "ref.png"
        self.reference.write_bytes(PNG_BYTES)

    def test_flux_dev_uses_image_size_and_uploads_reference(self):
        fake = FakeFalClient()
        download = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})
        with Env(FAL_API_KEY="fal-test"):
            with patch.dict(sys.modules, {"fal_client": _fake_module(fake)}), patch(
                "requests.get", return_value=download
            ) as get:
                result = self.tool._run(
                    "a cat", str(self.output), aspect_ratio="9:16", reference_image_path=str(self.reference)
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(self.output.read_bytes(), PNG_BYTES)
        application, arguments, with_logs, _ = fake.calls[0]
        self.assertEqual(application, "fal-ai/flux/dev")
        self.assertEqual(arguments["prompt"], "a cat")
        self.assertEqual(arguments["image_size"], "portrait_16_9")
        self.assertEqual(arguments["image_url"], "https://fal.media/files/1.png")
        self.assertEqual(arguments["num_images"], 1)
        self.assertNotIn("aspect_ratio", arguments)
        self.assertFalse(with_logs)
        self.assertEqual(fake.uploads, [str(self.reference)])
        self.assertEqual(get.call_args.args[0], "https://fal.media/output.png")

    def test_nano_banana_uses_aspect_ratio_and_image_urls(self):
        fake = FakeFalClient()
        download = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})
        env = {"FAL_API_KEY": "fal-test", "FAL_IMAGE_MODEL": "fal-ai/nano-banana/edit"}
        with Env(**env):
            with patch.dict(sys.modules, {"fal_client": _fake_module(fake)}), patch("requests.get", return_value=download):
                result = self.tool._run(
                    "combine them",
                    str(self.output),
                    aspect_ratio="16:9",
                    reference_image_path="https://example.com/a.png",
                    reference_image_paths=[str(self.reference)],
                )
        self.assertTrue(result["success"], result)
        application, arguments, _, _ = fake.calls[0]
        self.assertEqual(application, "fal-ai/nano-banana/edit")
        self.assertEqual(arguments["aspect_ratio"], "16:9")
        self.assertEqual(arguments["image_urls"], ["https://example.com/a.png", "https://fal.media/files/1.png"])
        self.assertNotIn("image_size", arguments)
        self.assertEqual(fake.uploads, [str(self.reference)])

    def test_extra_kwargs_are_passed_through(self):
        fake = FakeFalClient()
        download = FakeResponse(200, content=PNG_BYTES, headers={"Content-Type": "image/png"})
        with Env(FAL_API_KEY="fal-test"):
            with patch.dict(sys.modules, {"fal_client": _fake_module(fake)}), patch("requests.get", return_value=download):
                result = self.tool._run(
                    "a cat", str(self.output), aspect_ratio="1:1", num_images=2, seed=42, guidance_scale=3.5
                )
        self.assertTrue(result["success"], result)
        arguments = fake.calls[0][1]
        self.assertEqual(arguments["image_size"], "square_hd")
        self.assertEqual(arguments["num_images"], 2)
        self.assertEqual(arguments["seed"], 42)
        self.assertEqual(arguments["guidance_scale"], 3.5)

    def test_subscribe_error_returns_failure(self):
        fake = FakeFalClient(error=RuntimeError("invalid api key"))
        with Env(FAL_API_KEY="fal-test"):
            with patch.dict(sys.modules, {"fal_client": _fake_module(fake)}):
                result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("invalid api key", result["error"])
        self.assertFalse(self.output.exists())

    def test_missing_result_and_missing_key(self):
        fake = FakeFalClient(result={"images": []})
        with Env(FAL_API_KEY="fal-test"):
            with patch.dict(sys.modules, {"fal_client": _fake_module(fake)}):
                result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("did not contain an image", result["error"])
        with Env():
            result = self.tool._run("a cat", str(self.output))
        self.assertFalse(result["success"])
        self.assertIn("FAL_API_KEY", result["error"])


if __name__ == "__main__":
    unittest.main()
