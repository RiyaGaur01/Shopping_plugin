"""English demo mode configuration and local ASR transport regression."""

import base64
import io
import wave
from types import SimpleNamespace

import pytest

from app.config import Settings
from app.services.local_voice import LocalVoice, VoiceAudio


def test_english_is_default_and_short_command_uses_english_whisper_decoding(monkeypatch, tmp_path):
    pytest.importorskip("numpy")
    faster_whisper = pytest.importorskip("faster_whisper")
    assert Settings(_env_file=None).AI_LOCAL_STT_LANGUAGE == "en"
    calls = []

    class Recognizer:
        def __init__(self, *_args, **_kwargs):
            pass

        def transcribe(self, _audio, **options):
            calls.append(options)
            return [SimpleNamespace(text="Show the description.", no_speech_prob=0.01,
                                    avg_logprob=-0.2, compression_ratio=1)], SimpleNamespace(language="en")

    monkeypatch.setattr(faster_whisper, "WhisperModel", Recognizer)
    (tmp_path / "model.bin").write_bytes(b"synthetic-test-model")
    pcm = b"\x88\x13\x78\xec" * 4000
    audio = io.BytesIO()
    with wave.open(audio, "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16000)
        output.writeframes(pcm)
    engine = LocalVoice(True, str(tmp_path), stt_language=Settings(_env_file=None).AI_LOCAL_STT_LANGUAGE)
    result = engine.transcribe(VoiceAudio(audio_base64=base64.b64encode(audio.getvalue()).decode(), content_type="audio/wav"))
    assert calls[0]["language"] == "en"
    assert len(calls) == 1
    assert result.text == "Show the description." and result.language == "en"


def test_multilingual_mode_remains_explicitly_selectable():
    assert Settings(_env_file=None, AI_LOCAL_STT_LANGUAGE="auto").AI_LOCAL_STT_LANGUAGE == "auto"
    assert Settings(_env_file=None, AI_LOCAL_STT_LANGUAGE="hi").AI_LOCAL_STT_LANGUAGE == "hi"
