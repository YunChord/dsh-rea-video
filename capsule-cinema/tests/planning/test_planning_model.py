from __future__ import annotations

import os
import unittest
from unittest.mock import patch

from src import planning_model as pm


class _Response:
    def __init__(self, payload, status=200):
        self._payload = payload
        self.status_code = status
        self.text = str(payload)

    def json(self):
        return self._payload


class _Env:
    KEYS = (
        "CREW_PROTOCOL", "CREW_API_KEY", "CREW_BASE_URL", "CREW_MODEL_NAME", "CREW_API_VERSION",
    )

    def __init__(self, **values):
        self.values = values
        self.saved = {}

    def __enter__(self):
        for key in self.KEYS:
            self.saved[key] = os.environ.pop(key, None)
        os.environ.update({key: str(value) for key, value in self.values.items()})
        return self

    def __exit__(self, *exc):
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


MESSAGES = [{"role": "system", "content": "sys"}, {"role": "user", "content": "hi"}]


class PlanningModelTests(unittest.TestCase):
    def test_openai_chat_request(self):
        with _Env(CREW_PROTOCOL="openai", CREW_API_KEY="k", CREW_MODEL_NAME="m"):
            with patch("src.planning_model.requests.post", return_value=_Response(
                {"choices": [{"message": {"content": "ok"}}]}
            )) as post:
                self.assertEqual(pm.chat_completion(MESSAGES), "ok")
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.openai.com/v1/chat/completions")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer k")
        self.assertEqual(kwargs["json"]["model"], "m")

    def test_openai_responses_request(self):
        with _Env(CREW_PROTOCOL="openai-responses", CREW_API_KEY="k", CREW_MODEL_NAME="m"):
            with patch("src.planning_model.requests.post", return_value=_Response({"output_text": "ok"})) as post:
                self.assertEqual(pm.chat_completion(MESSAGES), "ok")
        self.assertEqual(post.call_args.args[0], "https://api.openai.com/v1/responses")
        self.assertEqual(post.call_args.kwargs["json"]["input"], MESSAGES)

    def test_anthropic_request(self):
        payload = {"content": [{"type": "text", "text": "ok"}]}
        with _Env(CREW_PROTOCOL="anthropic", CREW_API_KEY="k", CREW_MODEL_NAME="claude"):
            with patch("src.planning_model.requests.post", return_value=_Response(payload)) as post:
                self.assertEqual(pm.chat_completion(MESSAGES), "ok")
        args, kwargs = post.call_args
        self.assertEqual(args[0], "https://api.anthropic.com/v1/messages")
        self.assertEqual(kwargs["headers"]["x-api-key"], "k")
        self.assertEqual(kwargs["json"]["system"], "sys")

    def test_gemini_request(self):
        payload = {"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}
        with _Env(CREW_PROTOCOL="gemini", CREW_API_KEY="k", CREW_MODEL_NAME="gemini-x"):
            with patch("src.planning_model.requests.post", return_value=_Response(payload)) as post:
                self.assertEqual(pm.chat_completion(MESSAGES, response_format={"type": "json_object"}), "ok")
        args, kwargs = post.call_args
        self.assertIn("/v1beta/models/gemini-x:generateContent", args[0])
        self.assertEqual(kwargs["headers"]["x-goog-api-key"], "k")
        self.assertEqual(kwargs["json"]["generationConfig"]["responseMimeType"], "application/json")

    def test_azure_request(self):
        payload = {"choices": [{"message": {"content": "ok"}}]}
        with _Env(
            CREW_PROTOCOL="azure", CREW_API_KEY="k", CREW_MODEL_NAME="dep",
            CREW_BASE_URL="https://r.openai.azure.com",
        ):
            with patch("src.planning_model.requests.post", return_value=_Response(payload)) as post:
                self.assertEqual(pm.chat_completion(MESSAGES), "ok")
        args, kwargs = post.call_args
        self.assertEqual(
            args[0],
            "https://r.openai.azure.com/openai/deployments/dep/chat/completions?api-version=2024-10-21",
        )
        self.assertEqual(kwargs["headers"]["api-key"], "k")

    def test_ollama_uses_openai_compatible_endpoint(self):
        payload = {"choices": [{"message": {"content": "ok"}}]}
        with _Env(CREW_PROTOCOL="ollama", CREW_MODEL_NAME="llama3.2"):
            with patch("src.planning_model.requests.post", return_value=_Response(payload)) as post:
                self.assertEqual(pm.chat_completion(MESSAGES), "ok")
        self.assertEqual(post.call_args.args[0], "http://localhost:11434/v1/chat/completions")

    def test_planning_configured_requires_key_for_remote_and_allows_local_ollama(self):
        with _Env(CREW_PROTOCOL="openai", CREW_MODEL_NAME="m"):
            self.assertFalse(pm.planning_configured())
        with _Env(CREW_PROTOCOL="ollama", CREW_MODEL_NAME="m"):
            self.assertTrue(pm.planning_configured())


if __name__ == "__main__":
    unittest.main()
