"""Cloud / edge TTS provider adapters for :class:`UniversalTTSTool`.

Each provider exposes a ``synthesize_with_<name>`` helper and shares one
contract with the legacy MiniMax / Doubao paths::

    {"success": True,  "provider": name, "audio_path": ..., "output_path": ...}
    {"success": False, "provider": name, "error": "..."}

Configuration comes from the environment (see docs/channel-protocols.md):

* ``openai``      — ``OPENAI_TTS_API_KEY``, ``OPENAI_TTS_BASE_URL``,
  ``OPENAI_TTS_MODEL``, ``OPENAI_TTS_VOICE``;
* ``elevenlabs``  — ``ELEVENLABS_API_KEY``, ``ELEVENLABS_BASE_URL``,
  ``ELEVENLABS_MODEL``, ``ELEVENLABS_VOICE_ID``;
* ``azure``       — ``AZURE_TTS_API_KEY``, ``AZURE_TTS_REGION``,
  ``AZURE_TTS_VOICE``, optional ``AZURE_TTS_BASE_URL``;
* ``google``      — ``GOOGLE_TTS_API_KEY``, ``GOOGLE_TTS_BASE_URL``,
  ``GOOGLE_TTS_VOICE``, ``GOOGLE_TTS_LANGUAGE_CODE``;
* ``edge``        — ``EDGE_TTS_VOICE`` (uses the ``edge-tts`` package).

``voice_type`` from the planner is only used by Edge (for its gender default);
the cloud providers use the voice configured above because planner voice ids
belong to MiniMax / Doubao.

The functions never raise for provider failures; callers get a clean
``success: False`` payload so the universal tool can decide whether to fall
back.
"""

from __future__ import annotations

import asyncio
import base64
import os
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import quote
from xml.sax.saxutils import escape as _xml_escape

import requests

from src.logger import get_logger

logger = get_logger("cloud_tts_providers")

CLOUD_TTS_PROVIDERS = ("openai", "elevenlabs", "azure", "google", "edge")

DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"
DEFAULT_OPENAI_MODEL = "gpt-4o-mini-tts"
DEFAULT_OPENAI_VOICE = "alloy"

DEFAULT_ELEVENLABS_BASE_URL = "https://api.elevenlabs.io"
DEFAULT_ELEVENLABS_MODEL = "eleven_multilingual_v2"
DEFAULT_ELEVENLABS_VOICE_ID = "JBFqnCBsd6RMkjVDRZzb"

DEFAULT_AZURE_VOICE = "zh-CN-XiaoxiaoNeural"

DEFAULT_GOOGLE_BASE_URL = "https://texttospeech.googleapis.com"
DEFAULT_GOOGLE_VOICE = "cmn-CN-Standard-A"
DEFAULT_GOOGLE_LANGUAGE_CODE = "cmn-CN"

DEFAULT_EDGE_VOICE = "zh-CN-XiaoxiaoNeural"

# Suffix -> canonical short format name. ``.ogg`` is an Ogg container, which is
# what OpenAI's ``opus`` and Google's ``OGG_OPUS`` produce.
_FORMAT_BY_SUFFIX = {
    ".mp3": "mp3",
    ".wav": "wav",
    ".opus": "opus",
    ".ogg": "opus",
    ".aac": "aac",
    ".flac": "flac",
    ".pcm": "pcm",
}
_FORMAT_BY_ENCODING = {
    "mp3": "mp3",
    "wav": "wav",
    "opus": "opus",
    "ogg": "opus",
    "aac": "aac",
    "flac": "flac",
    "pcm": "pcm",
}


def _env(name: str, default: str = "") -> str:
    value = os.getenv(name)
    if value is None or not str(value).strip():
        return default
    return str(value).strip()


def _error(provider: str, message: Any, **extra: Any) -> dict:
    payload = {"success": False, "provider": provider, "error": str(message)}
    payload.update(extra)
    return payload


def _ready(provider: str, text: str, output_path: Optional[str]) -> tuple[Optional[Path], Optional[dict]]:
    if not output_path or not str(output_path).strip():
        return None, _error(provider, f"{provider} TTS requires output_path")
    if not text or not str(text).strip():
        return None, _error(provider, f"{provider} TTS requires non-empty text")
    return Path(str(output_path)).expanduser(), None


def _missing(provider: str, *names: str) -> Optional[dict]:
    missing = [name for name in names if not _env(name)]
    if not missing:
        return None
    return _error(provider, "Missing required env vars: " + ", ".join(missing))


def _coerce_speed(speed: Any, default: float = 1.0) -> float:
    try:
        value = float(speed)
    except (TypeError, ValueError):
        return default
    if value <= 0:
        return default
    return value


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _requested_format(output_path: Path, encoding: str) -> str:
    suffix = output_path.suffix.lower()
    if suffix in _FORMAT_BY_SUFFIX:
        return _FORMAT_BY_SUFFIX[suffix]
    requested = str(encoding or "").strip().lower().lstrip(".")
    return _FORMAT_BY_ENCODING.get(requested, "mp3")


def _format_note(out: Path, actual_format: str) -> Optional[str]:
    suffix = out.suffix.lower()
    expected = _FORMAT_BY_SUFFIX.get(suffix)
    if expected is None:
        return (
            f"wrote {actual_format} audio bytes to {suffix or 'extensionless'} path; "
            "no format conversion was performed"
        )
    if expected != actual_format:
        return (
            f"requested {suffix} ({expected}) but received {actual_format} audio bytes; "
            "no format conversion was performed"
        )
    return None


def _http_error(provider: str, response: Any, label: str = "") -> dict:
    detail = ""
    try:
        payload = response.json()
        if isinstance(payload, dict):
            for key in ("error", "detail", "message"):
                value = payload.get(key)
                if isinstance(value, dict):
                    value = value.get("message") or value.get("code") or value
                if value:
                    detail = str(value)
                    break
    except Exception:  # noqa: BLE001 - error bodies are not always JSON
        detail = ""
    if not detail:
        detail = (getattr(response, "text", "") or "").strip()[:400]
    status = getattr(response, "status_code", "?")
    prefix = f"{label or provider} HTTP {status}"
    return _error(provider, f"{prefix}: {detail}" if detail else prefix)


def _write_audio(
    provider: str,
    out: Path,
    content: bytes,
    actual_format: str,
    **extra: Any,
) -> dict:
    if not content:
        return _error(provider, f"{provider} TTS returned no audio")
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(content)
    except OSError as exc:
        return _error(provider, f"failed to write {out}: {exc}")

    payload: dict = {
        "success": True,
        "provider": provider,
        "audio_path": str(out),
        "output_path": str(out),
        "format": actual_format,
        "bytes": len(content),
    }
    note = _format_note(out, actual_format)
    if note:
        payload["format_note"] = note
    payload.update(extra)
    logger.info(
        f"🎙️ {provider} TTS 成功: {out} ({len(content) / 1024:.1f}KB, format={actual_format})"
    )
    return payload


# --------------------------------------------------------------------------- #
# OpenAI                                                                       #
# --------------------------------------------------------------------------- #


def _openai_speech_url(base_url: str) -> str:
    base = base_url.rstrip("/")
    if base.endswith("/audio/speech"):
        return base
    return f"{base}/audio/speech"


def synthesize_with_openai(
    text: str,
    output_path: Optional[str],
    voice_type: str = "",
    speed: float = 1.0,
    encoding: str = "mp3",
    **_: Any,
) -> dict:
    """OpenAI ``POST {base}/audio/speech`` (gpt-4o-mini-tts by default)."""
    provider = "openai"
    out, error = _ready(provider, text, output_path)
    if error:
        return error
    assert out is not None
    error = _missing(provider, "OPENAI_TTS_API_KEY")
    if error:
        return error

    api_key = _env("OPENAI_TTS_API_KEY")
    base_url = _env("OPENAI_TTS_BASE_URL", DEFAULT_OPENAI_BASE_URL)
    model = _env("OPENAI_TTS_MODEL", DEFAULT_OPENAI_MODEL)
    voice = _env("OPENAI_TTS_VOICE", DEFAULT_OPENAI_VOICE)
    requested = _requested_format(out, encoding)
    response_format = requested if requested in {"mp3", "opus", "aac", "flac", "wav", "pcm"} else "mp3"
    clamped_speed = round(_clamp(_coerce_speed(speed), 0.25, 4.0), 3)

    payload = {
        "model": model,
        "input": str(text),
        "voice": voice,
        "response_format": response_format,
        "speed": clamped_speed,
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    try:
        response = requests.post(
            _openai_speech_url(base_url),
            headers=headers,
            json=payload,
            timeout=180,
        )
    except requests.RequestException as exc:
        return _error(provider, f"OpenAI TTS request failed: {exc}")
    if response.status_code != 200:
        return _http_error(provider, response)
    return _write_audio(
        provider, out, response.content, response_format,
        model=model, voice=voice,
    )


# --------------------------------------------------------------------------- #
# ElevenLabs                                                                   #
# --------------------------------------------------------------------------- #


def _elevenlabs_tts_url(base_url: str, voice_id: str) -> str:
    base = base_url.rstrip("/")
    if base.endswith("/v1"):
        base = base[:-3]
    return f"{base}/v1/text-to-speech/{quote(voice_id, safe='')}"


def synthesize_with_elevenlabs(
    text: str,
    output_path: Optional[str],
    voice_type: str = "",
    speed: float = 1.0,
    encoding: str = "mp3",
    **_: Any,
) -> dict:
    """ElevenLabs ``POST /v1/text-to-speech/{voice_id}``."""
    provider = "elevenlabs"
    out, error = _ready(provider, text, output_path)
    if error:
        return error
    assert out is not None
    error = _missing(provider, "ELEVENLABS_API_KEY")
    if error:
        return error

    api_key = _env("ELEVENLABS_API_KEY")
    base_url = _env("ELEVENLABS_BASE_URL", DEFAULT_ELEVENLABS_BASE_URL)
    model = _env("ELEVENLABS_MODEL", DEFAULT_ELEVENLABS_MODEL)
    voice_id = _env("ELEVENLABS_VOICE_ID", DEFAULT_ELEVENLABS_VOICE_ID)

    requested = _requested_format(out, encoding)
    elevenlabs_formats = {
        "mp3": "mp3_44100_128",
        "wav": "wav_44100",
        "opus": "opus_48000_128",
        "pcm": "pcm_24000",
    }
    output_format = elevenlabs_formats.get(requested, "mp3_44100_128")
    actual_format = {
        "mp3_44100_128": "mp3",
        "wav_44100": "wav",
        "opus_48000_128": "opus",
        "pcm_24000": "pcm",
    }[output_format]

    clamped_speed = _clamp(_coerce_speed(speed), 0.7, 1.2)
    payload = {
        "text": str(text),
        "model_id": model,
        "voice_settings": {
            "stability": 0.5,
            "similarity_boost": 0.75,
            "speed": round(clamped_speed, 3),
        },
    }
    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
        "Accept": "audio/mpeg",
    }
    try:
        response = requests.post(
            _elevenlabs_tts_url(base_url, voice_id),
            headers=headers,
            params={"output_format": output_format},
            json=payload,
            timeout=180,
        )
    except requests.RequestException as exc:
        return _error(provider, f"ElevenLabs TTS request failed: {exc}")
    if response.status_code != 200:
        return _http_error(provider, response)
    return _write_audio(
        provider, out, response.content, actual_format,
        model=model, voice_id=voice_id, output_format=output_format,
    )


# --------------------------------------------------------------------------- #
# Azure Speech                                                                 #
# --------------------------------------------------------------------------- #


def _azure_tts_url(base_url: str) -> str:
    base = base_url.rstrip("/")
    if base.endswith("/cognitiveservices/v1"):
        return base
    if base.endswith("/cognitiveservices"):
        return f"{base}/v1"
    return f"{base}/cognitiveservices/v1"


def _xml_attr(value: str) -> str:
    return _xml_escape(str(value), {'"': "&quot;", "'": "&apos;"})


def _azure_language(voice: str) -> str:
    parts = str(voice or "").split("-")
    if len(parts) >= 2:
        return f"{parts[0]}-{parts[1]}"
    return "zh-CN"


def synthesize_with_azure(
    text: str,
    output_path: Optional[str],
    voice_type: str = "",
    speed: float = 1.0,
    encoding: str = "mp3",
    **_: Any,
) -> dict:
    """Azure AI Speech REST TTS with a region-scoped endpoint."""
    provider = "azure"
    out, error = _ready(provider, text, output_path)
    if error:
        return error
    assert out is not None
    error = _missing(provider, "AZURE_TTS_API_KEY")
    if error:
        return error

    api_key = _env("AZURE_TTS_API_KEY")
    region = _env("AZURE_TTS_REGION")
    base_url = _env("AZURE_TTS_BASE_URL")
    if not base_url:
        if not region:
            return _error(
                provider,
                "Missing required env vars: AZURE_TTS_REGION (or AZURE_TTS_BASE_URL)",
            )
        base_url = f"https://{region}.tts.speech.microsoft.com"

    voice = _env("AZURE_TTS_VOICE", DEFAULT_AZURE_VOICE)
    language = _azure_language(voice)
    requested = _requested_format(out, encoding)
    azure_formats = {
        "mp3": ("audio-24khz-48kbitrate-mono-mp3", "mp3"),
        "wav": ("riff-24khz-16bit-mono-pcm", "wav"),
        "opus": ("ogg-24khz-16bit-mono-opus", "opus"),
        "pcm": ("raw-24khz-16bit-mono-pcm", "pcm"),
    }
    if requested in azure_formats:
        output_format, actual_format = azure_formats[requested]
    else:
        output_format, actual_format = azure_formats["mp3"]
        requested = "mp3"

    rate_percent = int(round((_clamp(_coerce_speed(speed), 0.5, 2.0) - 1.0) * 100))
    rate_percent = max(-50, min(100, rate_percent))
    rate = f"{rate_percent:+d}%"
    ssml = (
        '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" '
        f'xml:lang="{_xml_attr(language)}">'
        f'<voice name="{_xml_attr(voice)}">'
        f'<prosody rate="{rate}">{_xml_escape(str(text))}</prosody>'
        "</voice></speak>"
    )
    headers = {
        "Ocp-Apim-Subscription-Key": api_key,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": output_format,
        "User-Agent": "capsule-cinema",
    }
    try:
        response = requests.post(
            _azure_tts_url(base_url),
            headers=headers,
            data=ssml.encode("utf-8"),
            timeout=180,
        )
    except requests.RequestException as exc:
        return _error(provider, f"Azure TTS request failed: {exc}")
    if response.status_code != 200:
        return _http_error(provider, response)
    return _write_audio(
        provider, out, response.content, actual_format,
        voice=voice, language=language, region=region or None,
    )


# --------------------------------------------------------------------------- #
# Google Cloud TTS                                                             #
# --------------------------------------------------------------------------- #


def _google_synthesize_url(base_url: str) -> str:
    base = base_url.rstrip("/")
    if base.endswith("/v1/text:synthesize"):
        return base
    if base.endswith("/v1"):
        return f"{base}/text:synthesize"
    return f"{base}/v1/text:synthesize"


def synthesize_with_google(
    text: str,
    output_path: Optional[str],
    voice_type: str = "",
    speed: float = 1.0,
    encoding: str = "mp3",
    **_: Any,
) -> dict:
    """Google Cloud Text-to-Speech ``POST /v1/text:synthesize``."""
    provider = "google"
    out, error = _ready(provider, text, output_path)
    if error:
        return error
    assert out is not None
    error = _missing(provider, "GOOGLE_TTS_API_KEY")
    if error:
        return error

    api_key = _env("GOOGLE_TTS_API_KEY")
    base_url = _env("GOOGLE_TTS_BASE_URL", DEFAULT_GOOGLE_BASE_URL)
    voice = _env("GOOGLE_TTS_VOICE", DEFAULT_GOOGLE_VOICE)
    language_code = _env("GOOGLE_TTS_LANGUAGE_CODE", DEFAULT_GOOGLE_LANGUAGE_CODE)

    requested = _requested_format(out, encoding)
    google_encodings = {
        "mp3": ("MP3", "mp3"),
        "wav": ("LINEAR16", "wav"),
        "opus": ("OGG_OPUS", "opus"),
    }
    if requested in google_encodings:
        audio_encoding, actual_format = google_encodings[requested]
    else:
        audio_encoding, actual_format = google_encodings["mp3"]
        requested = "mp3"

    payload = {
        "input": {"text": str(text)},
        "voice": {"languageCode": language_code, "name": voice},
        "audioConfig": {
            "audioEncoding": audio_encoding,
            "speakingRate": round(_clamp(_coerce_speed(speed), 0.25, 4.0), 3),
        },
    }
    try:
        response = requests.post(
            _google_synthesize_url(base_url),
            params={"key": api_key},
            headers={"Content-Type": "application/json"},
            json=payload,
            timeout=180,
        )
    except requests.RequestException as exc:
        return _error(provider, f"Google TTS request failed: {exc}")
    if response.status_code != 200:
        return _http_error(provider, response)
    try:
        body = response.json()
    except Exception as exc:  # noqa: BLE001 - malformed gateway response
        return _error(provider, f"Google TTS returned invalid JSON: {exc}")
    audio_b64 = body.get("audioContent") if isinstance(body, dict) else None
    if not audio_b64:
        return _error(provider, f"Google TTS returned no audioContent: {str(body)[:300]}")
    try:
        audio_bytes = base64.b64decode(audio_b64)
    except Exception as exc:  # noqa: BLE001
        return _error(provider, f"Google TTS returned invalid audioContent: {exc}")
    return _write_audio(
        provider, out, audio_bytes, actual_format,
        voice=voice, language_code=language_code, audio_encoding=audio_encoding,
    )


# --------------------------------------------------------------------------- #
# Edge TTS (no API key)                                                        #
# --------------------------------------------------------------------------- #


def _voice_type_prefers_male(voice_type: str) -> bool:
    lower = str(voice_type or "").lower()
    if "female" in lower or "女" in lower:
        return False
    return "male" in lower or "男" in lower


def _edge_voice_for(voice_type: str) -> str:
    if _voice_type_prefers_male(voice_type):
        return "zh-CN-YunxiNeural"
    return DEFAULT_EDGE_VOICE


def synthesize_with_edge(
    text: str,
    output_path: Optional[str],
    voice_type: str = "",
    speed: float = 1.0,
    encoding: str = "mp3",
    **_: Any,
) -> dict:
    """Microsoft Edge online voices through the ``edge-tts`` package."""
    provider = "edge"
    out, error = _ready(provider, text, output_path)
    if error:
        return error
    assert out is not None
    if str(encoding or "").strip().lower() not in {"", "mp3"}:
        requested_encoding = str(encoding).strip().lower()
        logger.info(f"Edge TTS always produces mp3; ignoring encoding={requested_encoding}")

    try:
        import edge_tts  # type: ignore[import-not-found]
    except (ImportError, ModuleNotFoundError):
        return _error(provider, "edge TTS needs the edge-tts package: pip install edge-tts")

    voice = _env("EDGE_TTS_VOICE") or _edge_voice_for(voice_type)
    rate_percent = int(round((_clamp(_coerce_speed(speed), 0.5, 2.0) - 1.0) * 100))
    rate = f"{max(-50, min(100, rate_percent)):+d}%"

    async def _save() -> None:
        communicate = edge_tts.Communicate(str(text), voice, rate=rate)
        await communicate.save(str(out))

    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        asyncio.run(asyncio.wait_for(_save(), timeout=180))
    except Exception as exc:  # noqa: BLE001 - edge-tts errors vary by version
        return _error(provider, f"Edge TTS failed: {exc}")

    if not out.exists() or out.stat().st_size == 0:
        return _error(provider, f"{provider} TTS returned no audio")
    payload: dict = {
        "success": True,
        "provider": provider,
        "audio_path": str(out),
        "output_path": str(out),
        "format": "mp3",
        "bytes": out.stat().st_size,
        "voice": voice,
    }
    note = _format_note(out, "mp3")
    if note:
        payload["format_note"] = note
    logger.info(f"🎙️ edge TTS 成功: voice={voice} -> {out}")
    return payload


# --------------------------------------------------------------------------- #
# Dispatcher                                                                   #
# --------------------------------------------------------------------------- #

_SYNTHESIZERS: dict[str, Callable[..., dict]] = {
    "openai": synthesize_with_openai,
    "elevenlabs": synthesize_with_elevenlabs,
    "azure": synthesize_with_azure,
    "google": synthesize_with_google,
    "edge": synthesize_with_edge,
}


def synthesize_with_cloud_provider(
    provider: str,
    text: str,
    output_path: Optional[str],
    voice_type: str = "",
    speed: float = 1.0,
    encoding: str = "mp3",
    **kwargs: Any,
) -> dict:
    """Dispatch to one of the cloud/edge adapters; never raises."""
    name = str(provider or "").strip().lower()
    synthesizer = _SYNTHESIZERS.get(name)
    if synthesizer is None:
        return _error(name or "cloud", f"Unsupported cloud TTS provider: {provider!r}")
    try:
        return synthesizer(
            text=text,
            output_path=output_path,
            voice_type=voice_type,
            speed=speed,
            encoding=encoding,
            **kwargs,
        )
    except Exception as exc:  # noqa: BLE001 - provider payloads must stay clean
        logger.error(f"❌ {name} TTS 异常: {exc}")
        return _error(name, f"{name} TTS failed: {exc}")


__all__ = [
    "CLOUD_TTS_PROVIDERS",
    "synthesize_with_cloud_provider",
    "synthesize_with_openai",
    "synthesize_with_elevenlabs",
    "synthesize_with_azure",
    "synthesize_with_google",
    "synthesize_with_edge",
]
