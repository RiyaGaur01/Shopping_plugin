import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

const compatibility = JSON.parse(readFileSync(new URL('../benchmarks/wake-word/compatibility-matrix.json', import.meta.url), 'utf8'))
const results = JSON.parse(readFileSync(new URL('../benchmarks/wake-word/results.not-measured.json', import.meta.url), 'utf8'))
const harness = readFileSync(new URL('../tools/collect-wake-word-benchmark.ps1', import.meta.url), 'utf8')
const report = readFileSync(new URL('../benchmarks/wake-word/README.md', import.meta.url), 'utf8')

test('wake-word framework audit keeps every unrun performance claim explicitly not measured', () => {
  assert.equal(results.measurement_state, 'NOT_MEASURED')
  assert.equal(results.machine_observed_without_microphone.installed_chrome_version, '137.0.7151.103')
  assert.ok(results.candidate_results.every((candidate: { sample_count: number }) => candidate.sample_count === 0))
  assert.match(JSON.stringify(results), /BATTERY NOT MEASURED/)
})

test('wake-word candidate matrix excludes noncommercial or non-browser paths from production selection', () => {
  const byId = new Map(compatibility.candidates.map((candidate: { id: string }) => [candidate.id, candidate]))
  assert.equal(byId.get('picovoice-porcupine-web').decision, 'TOP_PROTOTYPE_CANDIDATE, NOT_APPROVED_FOR_PRODUCTION')
  assert.equal(byId.get('openwakeword-python').decision, 'EXCLUDED_FROM_DISTRIBUTABLE_CHROME_EXTENSION')
  assert.equal(byId.get('mycroft-precise').decision, 'EXCLUDED_FROM_DISTRIBUTABLE_CHROME_EXTENSION')
  assert.match(byId.get('sherpa-onnx-wasm-kws').model_license, /BLOCKED/)
  assert.equal(compatibility.extension_constraints.continuous_network_audio, 'prohibited')
})

test('benchmark sampler cannot start a detector or monitor without an explicit local microphone consent phrase', () => {
  assert.match(harness, /I_CONSENT_TO_LOCAL_MIC_BENCHMARK/)
  assert.match(harness, /if \(\$Phase -eq 'monitoring' -and \$MicConsent -ne \$consentPhrase\)/)
  assert.match(harness, /does not start Chrome, install a detector, or request microphone permission/)
  assert.doesNotMatch(harness, /getUserMedia|npm install|Start-Process/)
  assert.match(report, /No engine is selected for production/)
})
