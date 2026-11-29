import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function vad() {
  const sandbox: { globalThis?: unknown; SaarthiAudioVad?: any } = {}
  sandbox.globalThis = sandbox
  vm.runInNewContext(readFileSync(new URL('../extension/audioVad.js', import.meta.url), 'utf8'), sandbox)
  return sandbox.SaarthiAudioVad.create()
}

test('noise-floor VAD detects quiet normal speech after local pre-roll without a fixed 0.010 gate', () => {
  const detector = vad()
  for (let index = 0; index < 4; index++) assert.equal(detector.observe(0.001).kind, 'initializing')
  assert.equal(detector.observe(0.0058).kind, 'silence')
  const speech = detector.observe(0.0057)
  assert.equal(speech.kind, 'speech')
  assert.ok(speech.threshold < 0.0057)
})

test('noise-floor VAD rejects stable background noise and requires consecutive speech windows', () => {
  const detector = vad()
  for (let index = 0; index < 4; index++) detector.observe(0.0035)
  const background = detector.observe(0.0036)
  assert.equal(background.kind, 'silence')
  assert.ok(background.threshold > 0.0036)
  assert.equal(detector.observe(0.008).kind, 'silence')
  assert.equal(detector.observe(0.008).kind, 'speech')
})

test('noise-floor VAD reports invalid analyser values without activating speech', () => {
  const detector = vad()
  const result = detector.observe(Number.NaN)
  assert.equal(result.kind, 'invalid')
  assert.equal(result.samples, 0)
})
