"""T06: mocked, non-streaming Inworld synthesis; no hosted requests."""

import base64
import io
import json
import os
import wave
from types import SimpleNamespace

import httpx
import pytest

from app.config import Settings
from app.services.local_voice import LocalVoice, VoiceText


def wav_clip() -> bytes:
    output = io.BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(24000)
        audio.writeframes(b"\0\0" * 240)
    return output.getvalue()


def inworld_engine(key="test-basic-credential") -> LocalVoice:
    return LocalVoice(
        True, "", "inworld", key, voice_id="Manoj", voice_name="",
        model_id="inworld-tts-2-flash", speaking_rate=0.88,
    )


def install_transport(monkeypatch, responder):
    original = httpx.Client
    calls = []

    def record(request):
        calls.append(request)
        return responder(request)

    monkeypatch.setattr(httpx, "Client", lambda **kwargs: original(transport=httpx.MockTransport(record), **kwargs))
    return calls


def test_configured_inworld_request_is_one_bounded_wav_post(monkeypatch):
    clip = wav_clip()

    def respond(request):
        assert request.method == "POST"
        assert str(request.url) == "https://api.inworld.ai/tts/v1/voice"
        assert request.headers["authorization"] == "Basic test-basic-credential"
        assert request.headers["content-type"].startswith("application/json")
        payload = json.loads(request.content)
        assert payload["text"] == "Hello, I'm Saarthi. How may I help you?"
        assert payload["modelId"] == "inworld-tts-2-flash"
        assert payload["voiceId"] == "Manoj"
        assert payload["audioConfig"] == {
            "audioEncoding": "LINEAR16", "sampleRateHertz": 24000,
            "speakingRate": 0.88,
        }
        return httpx.Response(200, json={"audioContent": base64.b64encode(clip).decode()})

    calls = install_transport(monkeypatch, respond)
    result = inworld_engine().synthesize(VoiceText(text="Hello, I'm Saarthi. How may I help you?"))
    assert result.content_type == "audio/wav" and result.processing == "inworld"
    decoded = base64.b64decode(result.audio_base64, validate=True)
    with wave.open(io.BytesIO(decoded), "rb") as audio:
        assert audio.getframerate() == 24000 and audio.getnframes() == 240
    assert len(calls) == 1  # Explicit voice ID needs no extra catalogue request.


def test_new_settings_remain_explicit_and_do_not_select_cloud_tts():
    config = Settings(
        _env_file=None, AI_VOICE_OUTPUT_PROVIDER="windows", INWORLD_VOICE_ID="Manoj",
        INWORLD_TTS_MODEL="inworld-tts-2-flash", INWORLD_SPEED=0.88,
    )
    assert config.AI_VOICE_OUTPUT_PROVIDER == "windows"
    assert config.INWORLD_TTS_MODEL == "inworld-tts-2-flash"
    assert config.INWORLD_SPEED == 0.88
    assert config.AI_LOCAL_STT_LANGUAGE == "en"
    with pytest.raises(ValueError):
        Settings(_env_file=None, INWORLD_SPEED=1.6)


def test_voice_endpoint_wires_selected_tts_without_changing_stt(monkeypatch):
    import app.routers.runtime as runtime_router

    config = SimpleNamespace(
        AI_LOCAL_VOICE_ENABLED=True, AI_LOCAL_STT_MODEL_PATH="local-model",
        AI_VOICE_OUTPUT_PROVIDER="inworld", INWORLD_API_KEY=None,
        INWORLD_VOICE_ID="Manoj", INWORLD_VOICE_NAME="",
        INWORLD_TTS_MODEL="inworld-tts-2-flash", INWORLD_MODEL_ID="legacy-model",
        AI_LOCAL_STT_LANGUAGE="en", AI_LOCAL_STT_BEAM_SIZE=3,
        AI_LOCAL_STT_INITIAL_PROMPT="", INWORLD_SPEED=0.88,
    )
    monkeypatch.setattr(runtime_router, "get_settings", lambda: config)
    monkeypatch.setattr(runtime_router, "local_voice", lambda *args: args)
    args = runtime_router.voice_service()
    assert args[2:7] == ("inworld", "", "Manoj", "", "inworld-tts-2-flash")
    assert args[7:10] == ("en", 3, "")
    assert args[10] == 0.88


def test_missing_or_malformed_key_never_sends_request(monkeypatch):
    calls = install_transport(monkeypatch, lambda request: pytest.fail("No request expected"))
    with pytest.raises(RuntimeError, match="LOCAL_PLAYBACK_UNAVAILABLE"):
        inworld_engine("").synthesize(VoiceText(text="Hello"))
    with pytest.raises(RuntimeError, match="INWORLD_AUTH_UNAVAILABLE"):
        inworld_engine("bad key").synthesize(VoiceText(text="Hello"))
    assert not LocalVoice(True, "", "inworld", "test-key", voice_id="", voice_name="").status().playback_ready
    assert calls == []


@pytest.mark.parametrize(
    ("status", "category"),
    [(400, "INWORLD_INVALID_VOICE_OR_REQUEST"), (401, "INWORLD_AUTH_FAILED"),
     (429, "INWORLD_RATE_LIMITED"), (503, "INWORLD_SERVER_ERROR")],
)
def test_provider_http_failure_is_sanitized_and_not_retried(monkeypatch, status, category):
    calls = install_transport(monkeypatch, lambda request: httpx.Response(status, json={"secret": "do not expose"}))
    with pytest.raises(RuntimeError, match=f"^{category}$"):
        inworld_engine().synthesize(VoiceText(text="Hello"))
    assert len(calls) == 1


def test_provider_timeout_is_sanitized_and_not_retried(monkeypatch):
    def timeout(request):
        raise httpx.ReadTimeout("private request details", request=request)

    calls = install_transport(monkeypatch, timeout)
    with pytest.raises(RuntimeError, match="^INWORLD_TIMEOUT$"):
        inworld_engine().synthesize(VoiceText(text="Hello"))
    assert len(calls) == 1


@pytest.mark.parametrize(("category", "status"), [("INWORLD_RATE_LIMITED", 429), ("INWORLD_AUTH_FAILED", 503)])
def test_authenticated_voice_route_reports_safe_provider_category(monkeypatch, category, status):
    from fastapi import HTTPException

    import app.routers.runtime as runtime_router

    class FailedEngine:
        def status(self):
            return SimpleNamespace(playback_ready=True, output_provider="inworld")

        def synthesize(self, *_):
            raise AssertionError("run must own synthesis")

        async def run(self, *_):
            raise RuntimeError(category)

    monkeypatch.setattr(runtime_router, "admit_local_speech", lambda *_: None)
    with pytest.raises(HTTPException) as failure:
        # This coroutine raises before suspension; no event loop or database is needed.
        runtime_router.voice_synthesize(VoiceText(text="Hello"), SimpleNamespace(id=1), object(), FailedEngine()).send(None)
    assert failure.value.status_code == status
    assert category in str(failure.value.detail)


@pytest.mark.parametrize(
    "response",
    [httpx.Response(200, content=b"not JSON", headers={"content-type": "application/json"}),
     httpx.Response(200, json={}),
     httpx.Response(200, json={"audioContent": ""}),
     httpx.Response(200, json={"audioContent": base64.b64encode(b"RIFF0000WAVEbad").decode()})],
)
def test_invalid_or_empty_response_is_rejected(monkeypatch, response):
    calls = install_transport(monkeypatch, lambda request: response)
    with pytest.raises(RuntimeError, match="INWORLD_INVALID_RESPONSE|INVALID_INWORLD_SPEECH"):
        inworld_engine().synthesize(VoiceText(text="Hello"))
    assert len(calls) == 1


@pytest.mark.parametrize("missing_bytes", [1, 2, 200])
def test_truncated_pcm_payload_is_rejected_without_retry(monkeypatch, missing_bytes):
    # Header still advertises the original frame count even though data is lost.
    damaged = wav_clip()[:-missing_bytes]
    calls = install_transport(monkeypatch, lambda request: httpx.Response(
        200, json={"audioContent": base64.b64encode(damaged).decode()},
    ))
    with pytest.raises(RuntimeError, match="^INVALID_INWORLD_SPEECH$"):
        inworld_engine().synthesize(VoiceText(text="A complete ending matters."))
    assert len(calls) == 1


@pytest.mark.skipif(os.name != "nt", reason="Windows voice fallback uses installed Windows speech")
def test_windows_provider_remains_available_without_inworld(monkeypatch):
    import app.services.local_voice as voice_module

    clip = wav_clip()
    monkeypatch.setattr(
        voice_module.subprocess, "run",
        lambda *args, **kwargs: SimpleNamespace(stdout=base64.b64encode(clip)),
    )
    result = LocalVoice(True, "", "windows").synthesize(VoiceText(text="Hello"))
    assert result.processing == "local"
    assert base64.b64decode(result.audio_base64) == clip
