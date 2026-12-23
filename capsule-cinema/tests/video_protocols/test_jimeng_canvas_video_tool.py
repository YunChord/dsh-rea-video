from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from _support import Env, make_test_output
from jimeng_canvas_fake import FakeJimengCli

from custom_tools.video_generation.jimeng_canvas_video_tool import (
    JimengSeedance20VideoGeneratorTool,
    JimengSeedance25VideoGeneratorTool,
)


class JimengCanvasVideoToolTests(unittest.TestCase):
    def setUp(self):
        self.fake = FakeJimengCli()
        self.addCleanup(self.fake.close)
        self.state = tempfile.TemporaryDirectory()
        self.addCleanup(self.state.cleanup)
        self.out = make_test_output(self)
        self.first = Path(self.out).parent / "first.png"
        self.last = Path(self.out).parent / "last.png"
        self.video = Path(self.out).parent / "ref.mp4"
        self.audio = Path(self.out).parent / "ref.mp3"
        for index, path in enumerate((self.first, self.last, self.video, self.audio), start=1):
            path.write_bytes(f"fake-media-bytes-{index}".encode())

    def env(self, **overrides):
        values = {
            "JIMENG_CANVAS_BIN": str(self.fake.path),
            "DSH_CAPSULE_CINEMA_ROOT": self.state.name,
            "JIMENG_CANVAS_CREDIT_CEILING": "20",
            "FAKE_JIMENG_LOG": str(self.fake.log),
        }
        values.update(overrides)
        return Env(**values)

    def calls_with(self, *words):
        result = []
        for call in self.fake.calls():
            for index in range(len(call) - len(words) + 1):
                if call[index:index + len(words)] == list(words):
                    result.append(call)
                    break
        return result

    def call_with(self, *words):
        calls = self.calls_with(*words)
        self.assertTrue(calls, f"missing command: {' '.join(words)}")
        return calls[0]

    def test_text_to_video_uses_t2v_and_downloads(self):
        with self.env():
            result = JimengSeedance25VideoGeneratorTool()._run(
                "waves at sunset, slow push in",
                output_dir=self.out,
                duration=5,
                aspect_ratio="9:16",
            )

        self.assertTrue(result["success"], result)
        self.assertEqual(Path(result["output_path"]).read_bytes(), b"fake-jimeng-media")
        self.assertEqual(result["engine"], "jimeng-seedance2.5")
        self.assertEqual(result["model"], "seedance_2.5")
        create = self.call_with("node", "create", "video")
        self.assertEqual(create[create.index("--mode") + 1], "t2v")
        self.assertEqual(create[create.index("--model") + 1], "seedance_2.5")
        self.assertEqual(create[create.index("--ratio") + 1], "9:16")
        self.assertEqual(create[create.index("--duration") + 1], "5")
        self.assertEqual(create[create.index("--resolution") + 1], "720p")
        self.assertNotIn("--ref", create)
        self.assertTrue(self.calls_with("node", "quote"))
        self.assertTrue(self.calls_with("node", "confirm"))
        self.assertTrue(self.calls_with("node", "run"))
        self.assertTrue(self.calls_with("operation", "wait"))
        self.assertTrue(self.calls_with("resource", "download"))

    def test_single_image_uses_m2v_and_uploads_reference(self):
        with self.env():
            result = JimengSeedance25VideoGeneratorTool()._run(
                "the subject turns slowly",
                generation_type="image_to_video",
                image_path=str(self.first),
                output_dir=self.out,
                duration=5,
            )

        self.assertTrue(result["success"], result)
        create = self.call_with("node", "create", "video")
        self.assertEqual(create[create.index("--mode") + 1], "m2v")
        refs = [create[index + 1] for index, value in enumerate(create) if value == "--ref"]
        self.assertEqual(len(refs), 1)
        self.assertTrue(refs[0].startswith("res:"))
        uploads = self.calls_with("resource", "upload")
        self.assertEqual(len(uploads), 1)

    def test_first_last_frame_uses_ordered_refs_and_no_ratio(self):
        with self.env():
            result = JimengSeedance20VideoGeneratorTool()._run(
                "smooth transition between the two frames",
                generation_type="first_last_frame",
                start_image_path=str(self.first),
                end_image_path=str(self.last),
                output_dir=self.out,
                duration=5,
                aspect_ratio="16:9",
            )

        self.assertTrue(result["success"], result)
        self.assertEqual(result["model"], "seedance_2.0_vip")
        create = self.call_with("node", "create", "video")
        self.assertEqual(create[create.index("--mode") + 1], "first_last_frame")
        self.assertNotIn("--ratio", create)
        refs = [create[index + 1] for index, value in enumerate(create) if value == "--ref"]
        self.assertEqual(len(refs), 2)
        self.assertTrue(self.calls_with("model", "list"))

    def test_multimodal_keeps_image_video_audio_order(self):
        with self.env():
            result = JimengSeedance25VideoGeneratorTool()._run(
                "use the references",
                generation_type="multimodal",
                image_paths=[str(self.first)],
                video_paths=[str(self.video)],
                audio_paths=[str(self.audio)],
                output_dir=self.out,
                duration=5,
            )

        self.assertTrue(result["success"], result)
        create = self.call_with("node", "create", "video")
        self.assertEqual(create[create.index("--mode") + 1], "m2v")
        refs = [create[index + 1] for index, value in enumerate(create) if value == "--ref"]
        self.assertEqual(len(refs), 3)
        uploads = self.calls_with("resource", "upload")
        self.assertEqual(len(uploads), 3)

    def test_first_last_frame_rejects_extra_images(self):
        third = Path(self.out).parent / "third.png"
        third.write_bytes(b"fake-media-bytes")
        with self.env():
            result = JimengSeedance25VideoGeneratorTool()._run(
                "transition",
                generation_type="first_last_frame",
                start_image_path=str(self.first),
                end_image_path=str(self.last),
                images=[str(third)],
                output_dir=self.out,
                duration=5,
            )

        self.assertFalse(result["success"])
        self.assertIn("first_last_frame", result["error"])
        self.assertFalse(self.calls_with("node", "create", "video"))

    def test_missing_credit_ceiling_never_submits(self):
        with self.env(JIMENG_CANVAS_CREDIT_CEILING=""):
            result = JimengSeedance25VideoGeneratorTool()._run(
                "waves", output_dir=self.out, duration=5
            )

        self.assertFalse(result["success"])
        self.assertIn("积分上限", result["error"])
        self.assertFalse(self.calls_with("node", "create", "video"))
        self.assertFalse(self.calls_with("node", "run"))

    def test_existing_task_resumes_without_resubmitting(self):
        output_path = Path(self.out) / "shot.mp4"
        task_path = output_path.with_suffix(".task.json")
        task_path.write_text(json.dumps({
            "schema": "jimeng-canvas.task.v1",
            "provider": "jimeng_canvas",
            "engine": "jimeng-seedance2.5",
            "model": "seedance_2.5",
            "projectId": "proj-resume",
            "nodeId": "node-resume",
            "submitId": "sub-resume",
            "outputPath": str(output_path),
            "status": "submitted",
        }), encoding="utf-8")

        with self.env(JIMENG_CANVAS_PROJECT_ID="proj-resume"):
            result = JimengSeedance25VideoGeneratorTool()._run(
                "waves",
                output_dir=self.out,
                output_path=str(output_path),
                duration=5,
            )

        self.assertTrue(result["success"], result)
        self.assertTrue(result.get("resumed"))
        self.assertTrue(self.calls_with("operation", "status"))
        self.assertFalse(self.calls_with("node", "create", "video"))
        self.assertFalse(self.calls_with("node", "quote"))
        self.assertFalse(self.calls_with("node", "confirm"))
        self.assertFalse(self.calls_with("node", "run"))
        self.assertEqual(output_path.read_bytes(), b"fake-jimeng-media")

    def test_engines_are_registered(self):
        from src.video_engines import get_engine_spec, registered_video_engines

        engines = registered_video_engines()
        self.assertIn("jimeng-seedance2.5", engines)
        self.assertIn("jimeng-seedance2.0", engines)
        self.assertEqual(get_engine_spec("jimeng-seedance2.5").duration_range, (4, 30))
        self.assertEqual(get_engine_spec("jimeng-seedance2.0").duration_range, (4, 15))

    def test_dry_run_makes_no_cli_calls(self):
        with self.env():
            result = JimengSeedance25VideoGeneratorTool()._run(
                "waves", output_dir=self.out, duration=5, dry_run=True
            )

        self.assertTrue(result["success"])
        self.assertTrue(result["dry_run"])
        self.assertEqual(self.fake.calls(), [])


if __name__ == "__main__":
    unittest.main()
