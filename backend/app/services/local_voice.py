"""Bounded local Whisper input and explicitly selected Windows/Inworld speech.

No recording, model downloads, shell interpolation or audio persistence.
Only the Inworld output provider sends reply text to its fixed HTTPS endpoint.
"""

import asyncio
import base64
import binascii
import io
import json
import math
import os
import re
import subprocess
import threading
import time
import wave
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class VoiceStatus(BaseModel):
    enabled: bool
    transcription_ready: bool
    playback_ready: bool
    processing: Literal["local", "hybrid"] = "local"
    output_provider: Literal["windows", "inworld"] = "windows"
    voice_name: str = "Windows installed voice"
    stt_language_mode: Literal["auto", "hi", "en"] = "auto"


class VoiceAudio(BaseModel):
    model_config = ConfigDict(extra="forbid")
    audio_base64: str = Field(min_length=1, max_length=240000)
    content_type: Literal["audio/webm", "audio/wav", "audio/ogg"]


class VoiceText(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=220)


class TranscriptRead(BaseModel):
    text: str
    confidence: float
    duration_seconds: float
    processing: Literal["local"] = "local"
    language: str = Field(default="unknown", max_length=20)
    # Timing contains no audio or transcript content. It is transient response
    # metadata for opt-in developer diagnostics, not a persistent voice log.
    processing_ms: int = Field(default=0, ge=0, le=120000)
    decode_ms: int = Field(default=0, ge=0, le=120000)
    model_load_ms: int = Field(default=0, ge=0, le=120000)


class SpeechRead(BaseModel):
    audio_base64: str
    content_type: Literal["audio/wav"] = "audio/wav"
    processing: Literal["local", "inworld"] = "local"


# Constant executable code; untrusted text enters only through JSON stdin and Speak,
# never through an interpolated command, SSML, a file path or a shell expression.
WINDOWS_WAV = r"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$wavBytes = $null

# Modern Windows 10/11 WinRT SpeechSynthesis (supports OneCore Heera, Ravi, David, Zira, etc.)
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime -ErrorAction Stop
  $asTaskGeneric = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.IsGenericMethod } | Select-Object -First 1
  $asTask = $asTaskGeneric.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media, ContentType = WindowsRuntime] | Out-Null
  $synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
  $allVoices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
  $hasHindi = [regex]::IsMatch([string]$request.text, '[\u0900-\u097F]')
  $pref = if ($hasHindi) { $allVoices | Where-Object { $_.Language -like 'hi-*' } | Select-Object -First 1 } else { $null }
  if (!$pref) { $pref = $allVoices | Where-Object { $_.Language -like 'en-IN*' } | Select-Object -First 1 }
  if (!$pref -and !$hasHindi) { $pref = $allVoices | Where-Object { $_.Language -like 'en-*' } | Select-Object -First 1 }
  if (!$pref) { $pref = $allVoices | Where-Object { $_.DisplayName -like '*Heera*' -or $_.DisplayName -like '*Ravi*' } | Select-Object -First 1 }
  if (!$pref) { $pref = $allVoices | Where-Object { $_.DisplayName -like '*David*' -or $_.DisplayName -like '*Zira*' } | Select-Object -First 1 }
  if ($pref) { $synth.Voice = $pref }
  $textToSpeak = if ($pref -and $pref.Language -like 'hi-*') { [string]$request.text } else { [string]$request.latin_text }
  if (!$textToSpeak) { $textToSpeak = [string]$request.text }
  $asyncOp = $synth.SynthesizeTextToStreamAsync($textToSpeak)
  $task = $asTask.Invoke($null, @($asyncOp))
  $null = $task.Wait(15000)
  $stream = $task.Result
  $mem = New-Object IO.MemoryStream
  $netStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
  $netStream.CopyTo($mem)
  $wavBytes = $mem.ToArray()
  $mem.Dispose()
  $netStream.Dispose()
  $stream.Dispose()
  $synth.Dispose()
} catch {
  $wavBytes = $null
}

# Fallback to legacy System.Speech if WinRT is unavailable
if (!$wavBytes -or $wavBytes.Length -lt 44) {
  Add-Type -AssemblyName System.Speech
  $synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
  $stream = [IO.MemoryStream]::new()
  try {
    $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })
    if ($voices.Length -gt 0) {
      $hasHindi = [regex]::IsMatch([string]$request.text, '[\u0900-\u097F]')
      $preferred = if ($hasHindi) { $voices | Where-Object { $_.VoiceInfo.Culture.Name -like 'hi-*' } | Select-Object -First 1 } else { $null }
      if (!$preferred) { $preferred = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like 'en-IN*' } | Select-Object -First 1 }
      if (!$preferred -and !$hasHindi) { $preferred = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like 'en-*' } | Select-Object -First 1 }
      if (!$preferred) { $preferred = $voices | Where-Object { $_.VoiceInfo.Name -like '*David*' } | Select-Object -First 1 }
      if (!$preferred) { $preferred = $voices | Select-Object -First 1 }
      if ($preferred) { $synth.SelectVoice($preferred.VoiceInfo.Name) }
      $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
      $synth.SetOutputToAudioStream($stream, $format)
      $synth.Rate = 1
      $synth.Volume = 100
      $textToSpeak = if ($preferred -and $preferred.VoiceInfo.Culture.Name -like 'hi-*') { [string]$request.text } else { [string]$request.latin_text }
      if (!$textToSpeak) { $textToSpeak = [string]$request.text }
      $synth.Speak($textToSpeak)
      $synth.SetOutputToNull()
      $pcm = $stream.ToArray()
      $wav = [IO.MemoryStream]::new()
      $writer = [IO.BinaryWriter]::new($wav)
      $writer.Write([Text.Encoding]::ASCII.GetBytes('RIFF')); $writer.Write([int](36 + $pcm.Length))
      $writer.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt ')); $writer.Write([int]16)
      $writer.Write([int16]1); $writer.Write([int16]1); $writer.Write([int]16000); $writer.Write([int]32000)
      $writer.Write([int16]2); $writer.Write([int16]16); $writer.Write([Text.Encoding]::ASCII.GetBytes('data')); $writer.Write([int]$pcm.Length); $writer.Write($pcm)
      $wavBytes = $wav.ToArray()
      $writer.Dispose(); $wav.Dispose()
    }
  } finally { $synth.Dispose(); $stream.Dispose() }
}

if (!$wavBytes -or $wavBytes.Length -lt 44) { throw 'Speech synthesis failed' }
[Console]::Write([Convert]::ToBase64String($wavBytes))
"""


DEVA_TO_LATIN = {
    "नमस्ते! मैं सार्थी हूँ, आपका AI shopping साथी। आप कैसे हैं?": "Namaste! Main Saarthi hoon, aapka AI shopping saathi. Aap kaise hain?",
    "माफ़ कीजिए, आपकी बात साफ़ नहीं सुनाई दी। एक बार फिर बोलेंगे?": "Maaf kijiye, aapki baat saaf nahi sunai di. Ek baar phir bolenge?",
    "आवाज़ साफ़ नहीं समझ आ रही, इसलिए अभी रुक रहा हूँ। Microphone पास करके Start talking दबाइए।": "Aawaaz saaf nahi samajh aa rahi, isliye abhi ruk raha hoon. Microphone paas karke Start talking dabaiye.",
    "काम दो बार पूरा नहीं हो पाया, इसलिए अभी रुक रहा हूँ। Screen पर error देखिए; ठीक होने पर Start talking से शुरू करें।": "Kaam do baar poora nahi ho paaya, isliye abhi ruk raha hoon. Screen par error dekhiye, theek hone par Start talking se shuru karein.",
    "आपकी बात अभी साफ़ नहीं समझ पा रहा, इसलिए बार-बार वही सवाल नहीं दोहराऊँगा। Voice रोक रहा हूँ। Start talking से फिर शुरू कर सकते हैं।": "Aapki baat abhi saaf nahi samajh pa raha, isliye voice rok raha hoon. Start talking se phir shuru kar sakte hain.",
    "काम पूरा नहीं हो पा रहा, इसलिए Voice रोक रहा हूँ। Screen पर error देखकर फिर शुरू करें।": "Kaam poora nahi ho pa raha, isliye voice rok raha hoon. Screen par error dekhkar phir shuru karein.",
    "इस बार बात पूरी नहीं हो पाई। एक बार फिर बताइए, मैं कोशिश करता हूँ।": "Is baar baat poori nahi ho paayi. Ek baar phir bataiye, main koshish karta hoon."
}


def devanagari_to_hinglish(text: str) -> str:
    clean = text.strip()
    if clean in DEVA_TO_LATIN:
        return DEVA_TO_LATIN[clean]
    if not re.search(r"[\u0900-\u097f]", text):
        return text

    consonants = {
        'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
        'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'ny',
        'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
        'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
        'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
        'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh',
        'ष': 'sh', 'स': 's', 'ह': 'h', 'क़': 'q', 'ख़': 'kh',
        'ग़': 'gh', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f'
    }
    vowels = {
        'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u',
        'ऊ': 'oo', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o',
        'औ': 'au', 'ा': 'a', 'ि': 'i', 'ी': 'ee', 'ु': 'u',
        'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o',
        'ौ': 'au', '्': '', 'ं': 'n', 'ँ': 'n', 'ः': 'h'
    }

    res = []
    i = 0
    chars = list(text)
    while i < len(chars):
        c = chars[i]
        if c in consonants:
            res.append(consonants[c])
            if i + 1 < len(chars) and chars[i + 1] in vowels:
                res.append(vowels[chars[i + 1]])
                i += 1
            elif i + 1 < len(chars) and chars[i + 1] == '्':
                i += 1
            else:
                if i + 1 < len(chars) and (chars[i + 1] in consonants or chars[i + 1] in 'अआइईउऊऋएऐओऔ'):
                    res.append('a')
        elif c in vowels:
            res.append(vowels[c])
        else:
            res.append(c)
        i += 1
    return "".join(res)


class LocalVoice:
    def __init__(
        self,
        enabled: bool,
        model_path: str,
        output_provider="windows",
        api_key="",
        voice_id="",
        voice_name="Aarav",
        model_id="inworld-tts-2",
        stt_language="auto",
        stt_beam_size=3,
        stt_initial_prompt="",
        speaking_rate=0.95,
    ):
        self.enabled, self.model_path = enabled, model_path
        self.output_provider, self.api_key = output_provider, api_key
        self.voice_id, self.voice_name, self.model_id = voice_id, voice_name, model_id
        self.speaking_rate = speaking_rate
        self.stt_language = stt_language
        self.stt_beam_size = stt_beam_size
        self.stt_initial_prompt = stt_initial_prompt
        self.voice_verified = False
        self.model = None
        self.model_lock = threading.Lock()
        self.capacity = asyncio.Semaphore(1)

    def _resolve_model_path(self) -> Path | None:
        if not self.model_path:
            return None
        candidate = Path(self.model_path)
        if (candidate / "model.bin").is_file():
            return candidate
        base = Path(__file__).resolve().parent.parent.parent
        if (base / self.model_path / "model.bin").is_file():
            return base / self.model_path
        return None

    def status(self):
        resolved = self._resolve_model_path()
        return VoiceStatus(
            enabled=self.enabled,
            transcription_ready=self.enabled
            and resolved is not None,
            playback_ready=self.enabled
            and (
                bool(self.api_key.strip()) and bool(self.voice_id or self.voice_name)
                if self.output_provider == "inworld"
                else os.name == "nt"
            ),
            processing="hybrid" if self.output_provider == "inworld" else "local",
            output_provider=self.output_provider,
            voice_name=(self.voice_name or self.voice_id or "Configured Inworld voice")
            if self.output_provider == "inworld"
            else "Windows installed voice",
            stt_language_mode=self.stt_language,
        )

    async def run(self, function, *args):
        await asyncio.wait_for(self.capacity.acquire(), timeout=0.5)
        task = asyncio.create_task(asyncio.to_thread(function, *args))

        def release(done):
            self.capacity.release()
            if not done.cancelled():
                done.exception()  # Consume late exceptions after a disconnected client.

        task.add_done_callback(release)
        return await asyncio.wait_for(asyncio.shield(task), timeout=60)

    def transcribe(self, data: VoiceAudio):
        started_at = time.perf_counter()
        model_load_ms = 0
        if not self.status().transcription_ready:
            raise RuntimeError("LOCAL_TRANSCRIPTION_UNAVAILABLE")
        raw = base64.b64decode(data.audio_base64, validate=True)
        if not 44 <= len(raw) <= 180000:
            raise ValueError("INVALID_AUDIO_SIZE")
        signatures = {
            "audio/webm": b"\x1aE\xdf\xa3",
            "audio/wav": b"RIFF",
            "audio/ogg": b"OggS",
        }
        if not raw.startswith(signatures[data.content_type]):
            raise ValueError("INVALID_AUDIO_CONTAINER")
        import av
        import numpy as np
        from faster_whisper import WhisperModel

        chunks, samples = [], 0
        with av.open(io.BytesIO(raw), mode="r") as container:
            if len(container.streams.audio) != 1:
                raise ValueError("ONE_AUDIO_STREAM_REQUIRED")
            resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
            for frame in container.decode(audio=0):
                for converted in resampler.resample(frame):
                    samples += converted.samples
                    if samples > 320000:
                        raise ValueError("AUDIO_TOO_LONG")
                    chunks.append(converted.to_ndarray().reshape(-1))
        decode_ms = int((time.perf_counter() - started_at) * 1000)
        if samples < 4000:
            raise ValueError("AUDIO_TOO_SHORT")
        audio = np.concatenate(chunks)
        duration = samples / 16000
        frame_size = 320  # 20 ms; whole-clip RMS loses quiet words after silence.
        frames = audio[:len(audio) // frame_size * frame_size].reshape(-1, frame_size)
        levels = np.sqrt(np.mean(frames.astype(np.float64) ** 2, axis=1))
        voiced = np.flatnonzero(levels >= 0.003)
        if len(voiced) < 3:
            return TranscriptRead(text="", confidence=0, duration_seconds=duration,
                                  processing_ms=int((time.perf_counter() - started_at) * 1000), decode_ms=decode_ms)
        # Preserve the beginning/end of speech, while avoiding language detection
        # over an entire idle recording. Duration limits above still use raw audio.
        first = max(0, int(voiced[0]) * frame_size - 4000)
        last = min(len(audio), (int(voiced[-1]) + 1) * frame_size + 8000)
        audio = audio[first:last]
        with self.model_lock:
            if self.model is None:
                model_dir = self._resolve_model_path() or Path(self.model_path)
                loading_started_at = time.perf_counter()
                self.model = WhisperModel(
                    str(model_dir),
                    device="cpu",
                    compute_type="int8",
                    cpu_threads=max(1, min(4, os.cpu_count() or 2)),
                    num_workers=1,
                    local_files_only=True,
                )
                model_load_ms = int((time.perf_counter() - loading_started_at) * 1000)
            options = {
                "beam_size": self.stt_beam_size,
                "temperature": 0,
                "condition_on_previous_text": False,
                "vad_filter": False,
            }
            if self.stt_initial_prompt:
                options["initial_prompt"] = self.stt_initial_prompt
            if self.stt_language != "auto":
                options["language"] = self.stt_language
            segments, info = self.model.transcribe(audio, **options)
            # Short Hindi/Hinglish clips can be identified as Urdu. The supported
            # Hindi dialogue needs its original script, never an English translation
            # (which can change amounts/quantities). Bound recovery to one local pass.
            detected_language = getattr(info, "language", "unknown")
            if self.stt_language == "auto" and detected_language == "ur":
                segments, _ = self.model.transcribe(audio, language="hi", **options)
                detected_language = "hi"
            accepted = [
                part
                for part in segments
                if part.no_speech_prob < 0.6
                and part.avg_logprob > -1.5
                and getattr(part, "compression_ratio", 0) <= 2.4
            ]
        text = " ".join(part.text.strip() for part in accepted).strip()
        # Normalize common Hindi/Hinglish ASR misrecognitions for brand navigation
        text = re.sub(r"\b(amazon|flipkart|google)\s+(?:kolo|colo|cholo|polo)\b", r"\1 kholo", text, flags=re.I)
        text = re.sub(r"\b(amazon|flipkart|google)\s+(?:khol\s+do|khol|kholna)\b", r"\1 kholo", text, flags=re.I)
        if len(text) > 2000:
            raise ValueError("TRANSCRIPT_TOO_LONG")
        tokens = text.casefold().split()
        # Repetitive ASR hallucinations can carry a high log probability. Do not
        # send a noise-generated stream of repeated amounts into conversation.
        if len(tokens) > 12 and max(tokens.count(token) for token in set(tokens)) > len(tokens) / 2:
            return TranscriptRead(text="", confidence=0, duration_seconds=duration, language=detected_language,
                                  processing_ms=int((time.perf_counter() - started_at) * 1000), decode_ms=decode_ms,
                                  model_load_ms=model_load_ms)
        confidence = min((math.exp(part.avg_logprob) for part in accepted), default=0)
        return TranscriptRead(
            text=text, confidence=min(1, confidence), duration_seconds=duration,
            language=detected_language if detected_language in {"hi", "en"} else "unknown",
            processing_ms=int((time.perf_counter() - started_at) * 1000), decode_ms=decode_ms,
            model_load_ms=model_load_ms,
        )

    def synthesize(self, data: VoiceText):
        if not self.status().playback_ready:
            raise RuntimeError("LOCAL_PLAYBACK_UNAVAILABLE")
        if self.output_provider == "inworld":
            return self.synthesize_inworld(data)
        encoded = base64.b64encode(WINDOWS_WAV.encode("utf-16-le")).decode("ascii")
        payload = {
            "text": data.text,
            "latin_text": devanagari_to_hinglish(data.text),
        }
        result = subprocess.run(
            [
                "powershell.exe",
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-EncodedCommand",
                encoded,
            ],
            input=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            capture_output=True,
            timeout=30,
            check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        raw = base64.b64decode(result.stdout.strip(), validate=True)
        if not 44 < len(raw) <= 700000 or raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
            raise RuntimeError("INVALID_LOCAL_SPEECH")
        return SpeechRead(audio_base64=base64.b64encode(raw).decode("ascii"))

    def inworld_json(self, client, method, path, *, deadline, **kwargs):
        import httpx

        # Fixed origin, no redirects, proxies, retries, user-controlled URL or logs.
        if not self.api_key.strip() or any(char.isspace() for char in self.api_key):
            raise RuntimeError("INWORLD_AUTH_UNAVAILABLE")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RuntimeError("INWORLD_TIMEOUT")
        try:
            with client.stream(
                method,
                "https://api.inworld.ai" + path,
                headers={
                    "Authorization": "Basic " + self.api_key,
                    "Accept": "application/json",
                },
                timeout=min(20, remaining),
                **kwargs,
            ) as response:
                if response.status_code != 200:
                    category = (
                        "INWORLD_AUTH_FAILED" if response.status_code in (401, 403)
                        else "INWORLD_RATE_LIMITED" if response.status_code == 429
                        else "INWORLD_INVALID_VOICE_OR_REQUEST" if response.status_code == 400
                        else "INWORLD_SERVER_ERROR" if response.status_code >= 500
                        else "INWORLD_REQUEST_FAILED"
                    )
                    raise RuntimeError(category)
                if response.headers.get("content-type", "").split(";")[0] != "application/json":
                    raise RuntimeError("INWORLD_INVALID_RESPONSE")
                chunks, size = [], 0
                for chunk in response.iter_bytes():
                    if time.monotonic() >= deadline:
                        raise RuntimeError("INWORLD_TIMEOUT")
                    size += len(chunk)
                    if size > 1400000:
                        raise RuntimeError("INWORLD_RESPONSE_TOO_LARGE")
                    chunks.append(chunk)
        except httpx.TimeoutException:
            raise RuntimeError("INWORLD_TIMEOUT") from None
        except httpx.RequestError:
            raise RuntimeError("INWORLD_CONNECTION_FAILED") from None
        try:
            result = json.loads(b"".join(chunks))
        except (ValueError, UnicodeDecodeError):
            raise RuntimeError("INWORLD_INVALID_RESPONSE") from None
        if not isinstance(result, dict):
            raise RuntimeError("INWORLD_INVALID_RESPONSE")
        return result

    def synthesize_inworld(self, data: VoiceText):
        import httpx

        # Inworld interprets square brackets/markup as performance instructions.
        # Only our constant direction may control delivery; product/user text is
        # spoken as plain data. Do not translate identifiers, sizes or prices.
        spoken = re.sub(r"<[^>]{0,220}>", " ", data.text)
        spoken = " ".join(spoken.replace("[", " ").replace("]", " ").split())
        if not spoken:
            raise ValueError("EMPTY_SPEECH")
        hindi = bool(re.search(r"[\u0900-\u097f]|\b(?:namaste|aap|aapki|bataiye|batao|chahiye|boliye|karun|karo|hoon|hain|nahi|mein|kaunsa|kaise)\b", spoken, re.I))
        language = "Hindi" if hindi else "English"
        direction = (
            f"[Speak clearly in {language}, warmly and conversationally. "
            "Articulate names and numbers carefully.] "
        ) if self.model_id == "inworld-tts-2" else ""
        deadline = time.monotonic() + 25
        with httpx.Client(
            timeout=20, follow_redirects=False, trust_env=False
        ) as client:
            if not self.voice_verified and self.voice_name:
                matches, token = set(), ""
                for _ in range(10):
                    page = self.inworld_json(
                        client,
                        "GET",
                        "/voices/v1/voices",
                        deadline=deadline,
                        params={"pageSize": 100, "pageToken": token},
                    )
                    for voice in page.get("voices", []):
                        if (
                            str(voice.get("displayName", "")).casefold()
                            == self.voice_name.casefold()
                        ):
                            identifier = voice.get("voiceId")
                            if (
                                isinstance(identifier, str)
                                and 0 < len(identifier) <= 200
                            ):
                                matches.add(identifier)
                    token = page.get("nextPageToken", "")
                    if not token:
                        break
                if token or len(matches) != 1:
                    raise RuntimeError("INWORLD_VOICE_NOT_UNIQUE_OR_UNAVAILABLE")
                resolved = matches.pop()
                if self.voice_id and self.voice_id != resolved:
                    raise RuntimeError("INWORLD_VOICE_ID_NAME_MISMATCH")
                # A configured ID must still match the voice advertised to the user.
                self.voice_id = resolved
                self.voice_verified = True
            elif not self.voice_id:
                raise RuntimeError("INWORLD_VOICE_NOT_CONFIGURED")
            result = self.inworld_json(
                client,
                "POST",
                "/tts/v1/voice",
                deadline=deadline,
                json={
                    "text": direction + spoken,
                    "voiceId": self.voice_id,
                    "modelId": self.model_id,
                    **({"language": "hi-IN"} if hindi else {}),
                    **({"deliveryMode": "STABLE"} if self.model_id == "inworld-tts-2" else {}),
                    "enhanceGeneration": True,
                    "audioConfig": {
                        "audioEncoding": "LINEAR16",
                        "sampleRateHertz": 24000,
                        "speakingRate": self.speaking_rate,
                    },
                },
            )
        try:
            encoded = result.get("audioContent")
            if not isinstance(encoded, str):
                raise ValueError("missing audio")
            raw = base64.b64decode(encoded, validate=True)
            if not 44 < len(raw) <= 1000000 or raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
                raise ValueError("invalid WAV")
            with wave.open(io.BytesIO(raw), "rb") as audio:
                if audio.getnframes() < 1 or audio.getnchannels() not in (1, 2) or audio.getsampwidth() != 2 or not 8000 <= audio.getframerate() <= 48000:
                    raise ValueError("invalid PCM format")
                expected_bytes = audio.getnframes() * audio.getnchannels() * audio.getsampwidth()
                # wave.open validates the header, but does not require all PCM
                # frames to exist. Reject incomplete audio before browser playback.
                if expected_bytes > len(raw) or len(audio.readframes(audio.getnframes())) != expected_bytes:
                    raise ValueError("truncated PCM audio")
        except (ValueError, KeyError, TypeError, binascii.Error, EOFError, wave.Error):
            raise RuntimeError("INVALID_INWORLD_SPEECH")
        self.voice_verified = True
        return SpeechRead(
            audio_base64=base64.b64encode(raw).decode("ascii"), processing="inworld"
        )


@lru_cache(maxsize=2)
def local_voice(
    enabled: bool,
    model_path: str,
    output_provider="windows",
    api_key="",
    voice_id="",
    voice_name="Aarav",
    model_id="inworld-tts-2",
    stt_language="auto",
    stt_beam_size=3,
    stt_initial_prompt="",
    speaking_rate=0.95,
):
    return LocalVoice(
        enabled,
        model_path,
        output_provider,
        api_key,
        voice_id,
        voice_name,
        model_id,
        stt_language,
        stt_beam_size,
        stt_initial_prompt,
        speaking_rate,
    )
