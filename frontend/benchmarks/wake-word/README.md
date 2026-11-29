# Saarthi wake-word framework audit

Status: compatibility audit complete; resource and detection-quality values are
`NOT_MEASURED`. No candidate package, model, microphone, browser harness, or
hosted AI service was started for this milestone.

The machine-readable assessment is in `compatibility-matrix.json`. The
machine-readable measurement record is `results.not-measured.json`.

## Saarthi architecture facts

- The MV3 service worker is a trusted request/navigation bridge, not a durable
  microphone owner. It may stop between events, so it cannot host an always-on
  detector.
- `extension/orbContent.js` is a visible content script in Chrome's isolated
  world. It owns every `MediaStream`, stops the voice stream before TTS, fences
  stale callbacks by epoch, and releases tracks on End Session, hidden-page,
  minimize, and page-unload paths.
- The only safe integration seam is the optional local adapter:
  `globalThis.SaarthiLocalWakeWord.create({ phrase, stream, onDetected })`.
  A packaged adapter must expose `start()` and `stop()`. Retailer-page code
  cannot provide the adapter because the content script is isolated.
- The current package has strict extension CSP (`script-src 'self'`) and no
  wake-word dependency, model, worker asset, `web_accessible_resources`,
  offscreen document, or background microphone permission. Any candidate must
  be bundled locally and pass an unpacked-extension CSP/worker proof.
- The current wake toggle stays inactive without a packaged local adapter. It
  never routes monitor audio to local Whisper, the backend, Gemini, or Gmail.

## Candidate findings

### Picovoice Porcupine Web — prototype candidate, not approved

Official Web documentation lists Chrome/Chromium, Edge, Firefox and Safari,
uses `@picovoice/porcupine-web` plus `@picovoice/web-voice-processor`, and
explicitly releases the processor/worker resources. It supports a custom
Web-WASM `.ppn` keyword file made in Picovoice Console, so it is the only
reviewed candidate with a documented low-effort custom "Hey Saarthi" path.

It still needs a small isolated-world/MV3 proof: locally packaged JS worker,
WASM, `.pv` parameters, `.ppn` keyword asset, correct `chrome.runtime.getURL`
resolution, and CSP validation. The official quick start requires an AccessKey;
because a web integration must make that key available to browser code, Saarthi
must obtain a vendor-approved browser-key/entitlement strategy before adoption.
Do not place a general server credential in the extension. The repository is
Apache-2.0, but the generated keyword model and service/AccessKey terms still
require a separate legal review.

Sources: [Porcupine Web quick start](https://picovoice.ai/docs/quick-start/porcupine-web/),
[Porcupine product documentation](https://picovoice.ai/docs/porcupine/), and
[repository license](https://github.com/Picovoice/porcupine/blob/master/LICENSE).

### sherpa-onnx WebAssembly KWS — technical investigation only

sherpa-onnx documents JavaScript, WebAssembly and keyword-spotting support and
its repository is Apache-2.0. That makes a locally packaged WASM path plausible,
but it is not yet an MV3 content-script proof: the project would need an
AudioWorklet/resampler, local ONNX/WASM/worker assets, and extension CSP/SIMD
tests. No self-service Web custom-keyword model route was established here.

Most importantly, source-code licensing is not enough. This audit did not
establish explicit commercial redistribution terms for a specific KWS model
artifact. No model may enter Saarthi until its provenance and license are
recorded and approved.

Sources: [sherpa-onnx repository](https://github.com/k2-fsa/sherpa-onnx) and
[Apache-2.0 license](https://github.com/k2-fsa/sherpa-onnx/blob/master/LICENSE).

### openWakeWord Python — excluded

openWakeWord is a Python runtime (onnxruntime/tflite-runtime), not an official
browser/WASM package. Its code is Apache-2.0, but its README states that bundled
pretrained models are CC-BY-NC-SA-4.0. Those models are therefore unsuitable for
a commercially distributable Saarthi extension. A native bridge would also
violate the lightweight MV3 design.

Source: [openWakeWord README and license](https://github.com/dscripka/openWakeWord).

### Mycroft Precise — excluded

Precise is Apache-2.0 code, but its own README describes a Linux/native binary
and Python-wrapper deployment path. Community model licenses vary and can include
non-commercial terms. It has no official browser/WASM integration, so it is not
a viable MV3 candidate.

Source: [Mycroft Precise repository](https://github.com/MycroftAI/mycroft-precise).

### Vosk browser grammar gate — not recommended

`vosk-browser` demonstrates browser WASM ASR, but it is continuous speech
recognition rather than a dedicated KWS engine. A reference browser model is
about 40 MB, so its model/load/CPU cost conflicts with Saarthi's lightweight
always-listening requirement. It is retained only as a comparison baseline, not
an integration candidate.

Source: [vosk-browser](https://github.com/lichess-org/vosk-browser).

### Sensory TrulyHandsfree — vendor-confirmation alternative

Sensory documents on-device wake words and a custom VoiceHub workflow. It is a
proprietary commercial SDK. Its public material mentions WASM browser demos, but
this audit did not find a distributable browser SDK or MV3 extension guide.
Obtain written license, browser-asset, telemetry, model-distribution and CSP
answers before a proof of concept.

Sources: [Sensory SDK documentation](https://doc.sensory.com/) and
[VoiceHub documentation](https://doc.sensory.com/tnl/7.9/reference/voicehub/).

## Privacy and resource conclusions

No CPU, memory, network, battery, startup, detection-latency, model-size, or
quality value is inferred from vendor claims. `results.not-measured.json` records
the observed machine metadata only. Battery is explicitly `BATTERY NOT MEASURED`.

For any future candidate proof, package every runtime/model asset inside the
extension, block Internet access after initial installation, export DevTools
Network data, and repeat the run offline. Only that combination can demonstrate
that microphone audio did not leave the device. Do not use a hosted wake-word
service. A detector must stop before Saarthi TTS and must not restart itself when
the tab hides, the orb minimizes, a session starts, or the user ends monitoring.

## Reproducible measurement protocol

`../../tools/collect-wake-word-benchmark.ps1` only samples an already-running
`chrome.exe` process. It never starts Chrome, installs a package, requests the
microphone, or sends audio. It requires this exact phrase for a monitoring run:

```powershell
I_CONSENT_TO_LOCAL_MIC_BENCHMARK
```

After legal approval, a user can run matching baseline and monitor samples:

```powershell
./tools/collect-wake-word-benchmark.ps1 -Phase baseline -Candidate picovoice-porcupine-web -ChromeProcessId <pid>
./tools/collect-wake-word-benchmark.ps1 -Phase monitoring -Candidate picovoice-porcupine-web -ChromeProcessId <pid> -MicConsent I_CONSENT_TO_LOCAL_MIC_BENCHMARK
```

Use the same Chrome build, input device, capture constraints, 300-second
duration, and one-second sample period for each candidate. Record model load and
wake callback timestamps in the detector harness. Test consented recordings for
normal/low volume, Hindi/Hinglish accents, background noise, non-wake speech,
and Saarthi TTS. Synthetic fixtures may test functional regression only; they
cannot establish human-accent accuracy. Capture battery only with OS telemetry or
an external power meter using an identical capture baseline.

## Recommendation and blockers

No engine is selected for production. The smallest safe next experiment is an
**unshipped Picovoice Porcupine Web proof** in a separate harness, only after:

1. Written approval for its browser AccessKey and generated `.ppn` distribution.
2. A valid custom Web-WASM “Hey Saarthi” model.
3. Explicit user approval for a local microphone benchmark.
4. A dependency/model security review and an MV3 CSP/isolated-worker prototype.

Estimated effort after those inputs is three to five engineering days for the
isolated proof and its tests; this is an estimate, not a measured delivery date.
A production decision additionally requires the resource, privacy, false-accept,
false-reject, Hindi/Hinglish, TTS-echo and browser-portability results above.
