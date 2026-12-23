"""Offline tests for the cloud/edge TTS adapters and TTS_PROVIDER override.

Run with:
    PYTHONPATH=capsule-cinema/lib \
      /Users/bianxueming/.dsh/rea-video/capsule-venv/bin/python -m unittest \
      discover -s capsule-cinema/tests/voice_upload -v
"""

import base64
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from custom_tools.audio_generation import cloud_tts_providers as cloud
from custom_tools.audio_generation import tts_tool
from custom_tools.audio_generation.cloud_tts_providers import (
    synthesize_with_azure,
    synthesize_with_cloud_provider,
    synthesize_with_edge,
    synthesize_with_elevenlabs,
    synthesize_with_google,
    synthesize_with_openai,
)
from custom_tools.audio_generation.tts_tool import (
    UniversalTTSTool,
    is_provider_supported,
)


class FakeResponse:
    def __init__(self, status_code=200, content=b"", payload=None, text=""):
        self.status_code = status_code
        self.content = content
        self._payload = payload
        self.text = text

    def json(self):
        if self._payload is None:
            raise ValueError("no json body")
        return self._payload


class FakeCommunicate:
    instances = []

    def __init__(self, text, voice, rate=None, **kwargs):
        self.text = text
        self.voice = voice
        self.rate = rate
        FakeCommunicate.instances.append(self)

    async def save(self, path):
        Path(path).write_bytes(b"EDGE-MP3-BYTES")


def fake_edge_module():
    module = types.ModuleType("edge_tts")
    module.Communicate = FakeCommunicate
    return module


def env(**values):
    return mock.patch.dict(os.environ, values, clear=True)


class CloudTTSProviderTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        FakeCommunicate.instances.clear()

    def tearDown(self):
        self._tmp.cleanup()

    # ---- OpenAI ---------------------------------------------------------
    def test_openai_request_defaults_and_custom_base(self):
        out = self.tmp / "voice.mp3"
        with env(OPENAI_TTS_API_KEY="sk-test", OPENAI_TTS_BASE_URL="https://gateway.example/v1"):
            with mock.patch.object(
                cloud.requests, "post", return_value=FakeResponse(content=b"ID3-openai")
            ) as post:
                result = synthesize_with_openai("你好", str(out), speed=1.25)

        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "openai")
        self.assertEqual(result["audio_path"], str(out))
        self.assertEqual(out.read_bytes(), b"ID3-openai")
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://gateway.example/v1/audio/speech")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer sk-test")
        self.assertEqual(kwargs["json"]["model"], "gpt-4o-mini-tts")
        self.assertEqual(kwargs["json"]["voice"], "alloy")
        self.assertEqual(kwargs["json"]["input"], "你好")
        self.assertEqual(kwargs["json"]["response_format"], "mp3")
        self.assertEqual(kwargs["json"]["speed"], 1.25)

    def test_openai_default_base_and_wav_format(self):
        out = self.tmp / "voice.wav"
        with env(OPENAI_TTS_API_KEY="sk-test", OPENAI_TTS_MODEL="tts-1", OPENAI_TTS_VOICE="nova"):
            with mock.patch.object(
                cloud.requests, "post", return_value=FakeResponse(content=b"RIFF-wav")
            ) as post:
                result = synthesize_with_openai("hello", str(out))

        self.assertTrue(result["success"], result)
        self.assertEqual(post.call_args.args[0], "https://api.openai.com/v1/audio/speech")
        self.assertEqual(post.call_args.kwargs["json"]["model"], "tts-1")
        self.assertEqual(post.call_args.kwargs["json"]["voice"], "nova")
        self.assertEqual(post.call_args.kwargs["json"]["response_format"], "wav")
        self.assertEqual(result["format"], "wav")
        self.assertNotIn("format_note", result)

    def test_openai_missing_credentials_is_clean(self):
        out = self.tmp / "voice.mp3"
        with env():
            result = synthesize_with_openai("hello", str(out))
        self.assertFalse(result["success"])
        self.assertEqual(result["provider"], "openai")
        self.assertIn("OPENAI_TTS_API_KEY", result["error"])
        self.assertFalse(out.exists())

    def test_openai_http_error_is_reported(self):
        out = self.tmp / "voice.mp3"
        with env(OPENAI_TTS_API_KEY="sk-test"):
            with mock.patch.object(
                cloud.requests,
                "post",
                return_value=FakeResponse(status_code=401, payload={"error": {"message": "bad key"}}),
            ):
                result = synthesize_with_openai("hello", str(out))
        self.assertFalse(result["success"])
        self.assertIn("HTTP 401", result["error"])
        self.assertIn("bad key", result["error"])

    # ---- ElevenLabs -----------------------------------------------------
    def test_elevenlabs_request(self):
        out = self.tmp / "voice.mp3"
        with env(ELEVENLABS_API_KEY="el-key"):
            with mock.patch.object(
                cloud.requests, "post", return_value=FakeResponse(content=b"ID3-eleven")
            ) as post:
                result = synthesize_with_elevenlabs("hello", str(out), speed=1.1)

        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "elevenlabs")
        args, kwargs = post.call_args
        self.assertEqual(
            args[0],
            "https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb",
        )
        self.assertEqual(kwargs["headers"]["xi-api-key"], "el-key")
        self.assertEqual(kwargs["params"], {"output_format": "mp3_44100_128"})
        self.assertEqual(kwargs["json"]["model_id"], "eleven_multilingual_v2")
        self.assertEqual(kwargs["json"]["text"], "hello")
        self.assertEqual(kwargs["json"]["voice_settings"]["speed"], 1.1)
        self.assertEqual(out.read_bytes(), b"ID3-eleven")

    def test_elevenlabs_custom_base_with_v1_and_missing_key(self):
        out = self.tmp / "voice.mp3"
        with env(ELEVENLABS_API_KEY="el-key", ELEVENLABS_BASE_URL="https://proxy.example/v1",
                 ELEVENLABS_VOICE_ID="customVoice", ELEVENLABS_MODEL="eleven_turbo_v2_5"):
            with mock.patch.object(
                cloud.requests, "post", return_value=FakeResponse(content=b"ID3")
            ) as post:
                result = synthesize_with_elevenlabs("hi", str(out))
        self.assertTrue(result["success"], result)
        self.assertEqual(
            post.call_args.args[0],
            "https://proxy.example/v1/text-to-speech/customVoice",
        )
        self.assertEqual(post.call_args.kwargs["json"]["model_id"], "eleven_turbo_v2_5")

        with env():
            failed = synthesize_with_elevenlabs("hi", str(self.tmp / "x.mp3"))
        self.assertFalse(failed["success"])
        self.assertIn("ELEVENLABS_API_KEY", failed["error"])

    # ---- Azure ----------------------------------------------------------
    def test_azure_request_ssml_and_region_endpoint(self):
        out = self.tmp / "voice.mp3"
        with env(AZURE_TTS_API_KEY="az-key", AZURE_TTS_REGION="eastus"):
            with mock.patch.object(
                cloud.requests, "post", return_value=FakeResponse(content=b"ID3-azure")
            ) as post:
                result = synthesize_with_azure(
                    'a < b & "c"', str(out), speed=1.3
                )

        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "azure")
        args, kwargs = post.call_args
        self.assertEqual(
            args[0], "https://eastus.tts.speech.microsoft.com/cognitiveservices/v1"
        )
        self.assertEqual(kwargs["headers"]["Ocp-Apim-Subscription-Key"], "az-key")
        self.assertEqual(
            kwargs["headers"]["X-Microsoft-OutputFormat"],
            "audio-24khz-48kbitrate-mono-mp3",
        )
        ssml = kwargs["data"].decode("utf-8")
        self.assertIn('name="zh-CN-XiaoxiaoNeural"', ssml)
        self.assertIn('rate="+30%"', ssml)
        self.assertIn("a &lt; b &amp;", ssml)
        self.assertEqual(out.read_bytes(), b"ID3-azure")

    def test_azure_custom_base_and_missing_region(self):
        out = self.tmp / "voice.mp3"
        with env(
            AZURE_TTS_API_KEY="az-key",
            AZURE_TTS_BASE_URL="https://speech.example.com/",
            AZURE_TTS_VOICE="en-US-JennyNeural",
        ):
            with mock.patch.object(
                cloud.requests, "post", return_value=FakeResponse(content=b"ID3")
            ) as post:
                result = synthesize_with_azure("hello", str(out))
        self.assertTrue(result["success"], result)
        self.assertEqual(
            post.call_args.args[0],
            "https://speech.example.com/cognitiveservices/v1",
        )
        self.assertIn('name="en-US-JennyNeural"', post.call_args.kwargs["data"].decode("utf-8"))

        with env(AZURE_TTS_API_KEY="az-key"):
            failed = synthesize_with_azure("hello", str(self.tmp / "x.mp3"))
        self.assertFalse(failed["success"])
        self.assertIn("AZURE_TTS_REGION", failed["error"])

    # ---- Google ---------------------------------------------------------
    def test_google_request_and_base64_decode(self):
        out = self.tmp / "voice.mp3"
        audio = b"MP3-GOOGLE"
        with env(GOOGLE_TTS_API_KEY="g-key"):
            with mock.patch.object(
                cloud.requests,
                "post",
                return_value=FakeResponse(
                    payload={"audioContent": base64.b64encode(audio).decode("ascii")}
                ),
            ) as post:
                result = synthesize_with_google("你好", str(out))

        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "google")
        self.assertEqual(out.read_bytes(), audio)
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://texttospeech.googleapis.com/v1/text:synthesize")
        self.assertEqual(kwargs["params"], {"key": "g-key"})
        self.assertEqual(
            kwargs["json"]["voice"],
            {"languageCode": "cmn-CN", "name": "cmn-CN-Standard-A"},
        )
        self.assertEqual(kwargs["json"]["audioConfig"]["audioEncoding"], "MP3")
        self.assertEqual(kwargs["json"]["input"]["text"], "你好")

    def test_google_missing_key_and_missing_audio(self):
        with env():
            failed = synthesize_with_google("hi", str(self.tmp / "x.mp3"))
        self.assertFalse(failed["success"])
        self.assertIn("GOOGLE_TTS_API_KEY", failed["error"])

        with env(GOOGLE_TTS_API_KEY="g-key"):
            with mock.patch.object(
                cloud.requests, "post", return_value=FakeResponse(payload={"error": "bad"})
            ):
                failed = synthesize_with_google("hi", str(self.tmp / "x.mp3"))
        self.assertFalse(failed["success"])
        self.assertIn("audioContent", failed["error"])

    # ---- Edge -----------------------------------------------------------
    def test_edge_provider_uses_env_voice_and_rate(self):
        out = self.tmp / "voice.mp3"
        with env(EDGE_TTS_VOICE="zh-CN-YunxiNeural"):
            with mock.patch.dict(sys.modules, {"edge_tts": fake_edge_module()}):
                result = synthesize_with_edge("你好", str(out), speed=1.2)
        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "edge")
        self.assertEqual(out.read_bytes(), b"EDGE-MP3-BYTES")
        communicate = FakeCommunicate.instances[-1]
        self.assertEqual(communicate.voice, "zh-CN-YunxiNeural")
        self.assertEqual(communicate.rate, "+20%")

    def test_edge_provider_default_voice_follows_voice_type(self):
        with mock.patch.dict(sys.modules, {"edge_tts": fake_edge_module()}):
            result = synthesize_with_edge(
                "hi", str(self.tmp / "a.mp3"), voice_type="male_narrator"
            )
        self.assertTrue(result["success"], result)
        self.assertEqual(FakeCommunicate.instances[-1].voice, "zh-CN-YunxiNeural")

        with mock.patch.dict(sys.modules, {"edge_tts": fake_edge_module()}):
            result = synthesize_with_edge("hi", str(self.tmp / "b.mp3"))
        self.assertTrue(result["success"], result)
        self.assertEqual(FakeCommunicate.instances[-1].voice, "zh-CN-XiaoxiaoNeural")

    def test_edge_provider_missing_package_is_clean(self):
        with mock.patch.dict(sys.modules, {"edge_tts": None}):
            result = synthesize_with_edge("hi", str(self.tmp / "x.mp3"))
        self.assertFalse(result["success"])
        self.assertEqual(result["provider"], "edge")
        self.assertIn("edge-tts", result["error"])

    # ---- Shared behaviour ----------------------------------------------
    def test_input_validation(self):
        with env(OPENAI_TTS_API_KEY="sk-test"):
            missing_path = synthesize_with_openai("hi", None)
            empty_text = synthesize_with_openai("   ", str(self.tmp / "x.mp3"))
        self.assertFalse(missing_path["success"])
        self.assertIn("output_path", missing_path["error"])
        self.assertFalse(empty_text["success"])
        self.assertIn("non-empty text", empty_text["error"])

    def test_dispatcher_and_unknown_provider(self):
        with env(OPENAI_TTS_API_KEY="sk-test"):
            with mock.patch.object(
                cloud.requests, "post", return_value=FakeResponse(content=b"ID3")
            ):
                result = synthesize_with_cloud_provider(
                    "openai", "hi", str(self.tmp / "dispatch.mp3")
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "openai")

        failed = synthesize_with_cloud_provider("unknown", "hi", str(self.tmp / "x.mp3"))
        self.assertFalse(failed["success"])
        self.assertIn("Unsupported cloud TTS provider", failed["error"])

    def test_registry_lists_new_providers(self):
        for name in (
            "minimax", "doubao", "openai", "elevenlabs",
            "azure", "google", "edge", "local_system",
        ):
            self.assertTrue(is_provider_supported(name), name)
        self.assertIn("openai", tts_tool.get_supported_providers())


class UniversalTTSToolOverrideTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        FakeCommunicate.instances.clear()

    def tearDown(self):
        self._tmp.cleanup()

    def test_tts_provider_env_overrides_planner_provider(self):
        out = self.tmp / "voice.mp3"
        with env(TTS_PROVIDER="openai", OPENAI_TTS_API_KEY="sk-test"):
            with mock.patch.object(
                cloud.requests, "post", return_value=FakeResponse(content=b"ID3-override")
            ):
                result = UniversalTTSTool()._run(
                    text="你好",
                    output_path=str(out),
                    provider="doubao",
                    allow_provider_fallback=False,
                    allow_local_fallback=False,
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "openai")
        self.assertEqual(out.read_bytes(), b"ID3-override")

    def test_tts_provider_edge_overrides_minimax(self):
        out = self.tmp / "voice.mp3"
        with env(TTS_PROVIDER="edge"):
            with mock.patch.dict(sys.modules, {"edge_tts": fake_edge_module()}):
                result = UniversalTTSTool()._run(
                    text="你好",
                    output_path=str(out),
                    provider="minimax",
                    allow_provider_fallback=False,
                    allow_local_fallback=False,
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "edge")
        self.assertEqual(out.read_bytes(), b"EDGE-MP3-BYTES")

    def test_tts_provider_local_system_overrides_provider_argument(self):
        with env(TTS_PROVIDER="local_system"):
            with mock.patch.object(
                UniversalTTSTool,
                "_synthesize_with_local_system",
                return_value={
                    "success": True,
                    "provider": "local_system",
                    "audio_path": "x.mp3",
                },
            ) as local:
                result = UniversalTTSTool()._run(
                    text="你好",
                    output_path=str(self.tmp / "x.mp3"),
                    provider="doubao",
                    allow_provider_fallback=False,
                    allow_local_fallback=False,
                )
        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "local_system")
        self.assertTrue(local.called)

    def test_default_provider_reads_selector(self):
        with env(TTS_PROVIDER="openai"):
            self.assertEqual(tts_tool._default_provider(), "openai")
        with env(TTS_PROVIDER="edge"):
            self.assertEqual(tts_tool._default_provider(), "edge")
        with env(TTS_PROVIDER="local_system"):
            self.assertEqual(tts_tool._default_provider(), "local_system")
        with env():
            self.assertEqual(tts_tool._default_provider(), "local_system")

    def test_missing_cloud_credentials_return_clean_error(self):
        out = self.tmp / "voice.mp3"
        with env(TTS_PROVIDER="openai"):
            result = UniversalTTSTool()._run(
                text="你好",
                output_path=str(out),
                provider="doubao",
                allow_provider_fallback=False,
                allow_local_fallback=False,
            )
        self.assertFalse(result["success"])
        self.assertIn("OPENAI_TTS_API_KEY", result["error"])

    def test_cloud_failure_falls_back_to_local(self):
        out = self.tmp / "voice.mp3"
        with env(TTS_PROVIDER="openai", OPENAI_TTS_API_KEY="sk-test"):
            with mock.patch.object(
                cloud.requests,
                "post",
                return_value=FakeResponse(status_code=500, text="upstream down"),
            ):
                with mock.patch.object(
                    UniversalTTSTool,
                    "_synthesize_with_local_system",
                    return_value={
                        "success": True,
                        "provider": "local_system",
                        "audio_path": str(out),
                        "output_path": str(out),
                    },
                ) as local:
                    result = UniversalTTSTool()._run(
                        text="你好",
                        output_path=str(out),
                        provider="doubao",
                        allow_provider_fallback=False,
                        allow_local_fallback=True,
                    )
        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "local_system")
        self.assertEqual(result["fallback_from"], "openai")
        self.assertIn("HTTP 500", result["openai_error"])
        self.assertTrue(local.called)

    def test_cloud_failure_falls_back_to_legacy_provider(self):
        out = self.tmp / "voice.mp3"
        with env(TTS_PROVIDER="openai", OPENAI_TTS_API_KEY="sk-test", MINIMAX_API_KEY="mm"):
            with mock.patch.object(
                cloud.requests,
                "post",
                return_value=FakeResponse(status_code=502, text="bad gateway"),
            ):
                with mock.patch.object(
                    tts_tool,
                    "synthesize_with_minimax",
                    return_value={
                        "success": True,
                        "provider": "minimax",
                        "audio_path": str(out),
                    },
                ) as minimax:
                    result = UniversalTTSTool()._run(
                        text="你好",
                        output_path=str(out),
                        provider="doubao",
                        allow_provider_fallback=True,
                        allow_local_fallback=False,
                    )
        self.assertTrue(result["success"], result)
        self.assertEqual(result["provider"], "minimax")
        self.assertEqual(result["fallback_from"], "openai")
        self.assertTrue(minimax.called)


if __name__ == "__main__":
    unittest.main()
