# Saarthi Porcupine Web feasibility prototype

This is an **isolated, non-production extension-page harness**. It does not
modify `extension/orbContent.js`, is not copied to `dist-extension`, and does
not start microphone capture by itself. It is deliberately not a ready-to-ship
integration.

## Current result

**BLOCKED BEFORE LIVE EXECUTION.** This checkout contains neither the official
Picovoice Web packages nor a licensed `Hey Saarthi` Web (`.ppn`) model, and it
contains no AccessKey. Therefore no detector, WebAssembly module, worker,
audio capture, network observation, or detection result has run.

The official API starts capture when `WebVoiceProcessor.subscribe()` is called;
it does not accept Saarthi's existing `MediaStream`. For that reason this
prototype runs only as an extension page and must never operate together with
the production orb recorder. Replacing the production adapter would require a
separate, reviewed custom AudioWorklet/frame bridge and is out of scope.

## Prerequisites before a live test

1. Obtain a Picovoice account, an AccessKey approved for browser distribution,
   and written confirmation of its exposure/rotation policy. Do not put it in
   source, extension storage, HTML, the manifest, or logs.
2. Obtain a custom `Hey Saarthi` model for **Web (WASM)** and verify its
   commercial model-weight distribution terms. The model must be `.ppn`; use a
   matching licensed `.pv` model.
3. Obtain the official packages through the approved dependency process:
   `@picovoice/porcupine-web` and `@picovoice/web-voice-processor`. Review
   their resolved version, integrity, worker/WASM assets, and licenses.
4. Write a local, ignored `porcupine.local.bootstrap.mjs` that exposes only:

   ```js
   // Do not commit this file or an AccessKey.
   import { PorcupineWorker } from '@picovoice/porcupine-web'
   import { WebVoiceProcessor } from '@picovoice/web-voice-processor'

   globalThis.SaarthiPorcupinePrototype = {
     runtime: {
       create: ({ accessKey, keyword, model, onDetection, onError }) =>
         PorcupineWorker.create(accessKey, [keyword], onDetection, model, { processErrorCallback: onError }),
       subscribe: (engine) => WebVoiceProcessor.subscribe(engine),
       unsubscribe: (engine) => WebVoiceProcessor.unsubscribe(engine),
     },
     config: {
       accessKey: /* retrieve only from an approved local development secret source */,
       keyword: { publicPath: 'assets/hey-saarthi-web.ppn', label: 'hey-saarthi' },
       model: { publicPath: 'assets/porcupine_params.pv' },
     },
   }
   ```

   A browser extension cannot truly keep a static client-side AccessKey secret.
   Proceed only with a vendor-approved browser-key strategy; otherwise stop.

5. Add that bootstrap and **only local packaged** SDK/model assets to a copied
   prototype extension, add the bootstrap before `prototype-ui.js`, then load
   it unpacked. Do not add a CDN, remote script, backend audio upload, or host
   permission. Keep the template CSP unchanged: `script-src 'self'
   'wasm-unsafe-eval'`; Chrome MV3 requires this explicit directive for WASM.

## Safe run and checks

Run the non-live prerequisite checker from `frontend`:

```powershell
node wakeword-prototype/porcupine-web/verify-local-assets.mjs .
```

It exits `2` while prerequisites are incomplete. It never requests microphone
permission and does not read or print a key.

After all prerequisites and explicit operator permission, load the copied
prototype and click **Start local prototype**. Permission denial must return to
`idle`; click **Stop and release**, then inspect `chrome://webrtc-internals` or
DevTools to confirm that capture ended. Navigate away to exercise page-unload
cleanup. Do not claim cleanup until this has been observed.

## Measurement protocol

Only after the detector has successfully processed consented audio:

- Run `tools/collect-wake-word-benchmark.ps1` against the prototype Chrome PID
  for 300 seconds of baseline and 300 seconds of monitoring. Monitoring
  requires its explicit consent phrase.
- Capture DevTools Network for startup and a 300-second steady-state window;
  repeat offline. Record upload/download bytes and whether any microphone
  request body exists. SDK/model download is not microphone upload.
- Timestamp user utterance onset and detection callback for at least 30
  consented attempts; test normal/quiet volume, noise, false positives, and
  Saarthi TTS separately. Synthetic fixtures do not establish accent accuracy.
- Use Windows Energy Estimation Engine or external power telemetry with the
  same capture condition for battery; otherwise retain `BATTERY NOT MEASURED`.

## Compatibility status

The template has the minimum local-script CSP plus the explicit
`wasm-unsafe-eval` directive required for MV3 WebAssembly. This is a **static
configuration check only**. **Actual MV3 worker/WASM asset loading, IndexedDB
behavior, microphone cleanup, network locality, CPU/RAM, latency, and detection
quality are NOT VERIFIED.** The current production CSP is intentionally not
changed by this prototype.

Sources: [Porcupine Web quick start](https://picovoice.ai/docs/quick-start/porcupine-web/),
[Web Voice Processor documentation](https://github.com/Picovoice/web-voice-processor),
and [Porcupine Web binding restrictions](https://github.com/Picovoice/porcupine/blob/master/binding/web/README.md).
For MV3 CSP requirements, see [Chrome's content-security-policy documentation](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy).
