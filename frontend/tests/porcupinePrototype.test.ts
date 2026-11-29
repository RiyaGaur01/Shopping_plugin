import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { PorcupinePrototypeSession } from '../wakeword-prototype/porcupine-web/prototypeSession.mjs'

const prototypeRoot = fileURLToPath(new URL('../wakeword-prototype/porcupine-web/', import.meta.url))

function config() {
  return { accessKey: 'private-development-key', keyword: { publicPath: 'assets/hey-saarthi-web.ppn', label: 'hey-saarthi' }, model: { publicPath: 'assets/porcupine_params.pv' } }
}

test('Porcupine prototype starts only from an explicit gesture and releases official runtime resources', async () => {
  const calls: string[] = []
  const engine = { release: () => calls.push('release'), terminate: () => calls.push('terminate') }
  const runtime = { create: async () => { calls.push('create'); return engine }, subscribe: async () => { calls.push('subscribe') }, unsubscribe: async () => { calls.push('unsubscribe') } }
  const session = new PorcupinePrototypeSession({ runtime, config: config() })
  await assert.rejects(session.start(), /explicit local user gesture/)
  assert.equal(await session.start({ explicitUserGesture: true }), true)
  assert.equal(await session.start({ explicitUserGesture: true }), false)
  await session.stop()
  assert.deepEqual(calls, ['create', 'subscribe', 'unsubscribe', 'release', 'terminate'])
  assert.equal(session.state, 'idle')
})

test('Porcupine prototype handles permission denial by cleaning the engine and returning idle', async () => {
  const calls: string[] = []
  const runtime = {
    create: async () => ({ release: () => calls.push('release'), terminate: () => calls.push('terminate') }),
    subscribe: async () => { throw new DOMException('Permission denied', 'NotAllowedError') },
    unsubscribe: async () => { calls.push('unsubscribe') },
  }
  const session = new PorcupinePrototypeSession({ runtime, config: config() })
  await assert.rejects(session.start({ explicitUserGesture: true }), /Permission denied/)
  assert.deepEqual(calls, ['unsubscribe', 'release', 'terminate'])
  assert.equal(session.state, 'idle')
})

test('Porcupine prototype refuses placeholders and missing licensed model paths before runtime capture', async () => {
  let creates = 0
  const runtime = { create: async () => { creates++; return {} }, subscribe: async () => {}, unsubscribe: async () => {} }
  const session = new PorcupinePrototypeSession({ runtime, config: { ...config(), accessKey: 'REPLACE_ME' } })
  await assert.rejects(session.start({ explicitUserGesture: true }), /private Picovoice AccessKey/)
  assert.equal(creates, 0)
})

test('local asset verifier reports blockers without a key or SDK', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'saarthi-porcupine-'))
  try {
    const verifier = join(prototypeRoot, 'verify-local-assets.mjs')
    const result = spawnSync(process.execPath, [verifier, folder], { encoding: 'utf8' })
    assert.equal(result.status, 2)
    const report = JSON.parse(result.stdout)
    assert.equal(report.sdk_packages_present, false)
    assert.equal(report.private_bootstrap_present, false)
    assert.equal(report.static_mv3_csp_declares_wasm, false)
    assert.equal(report.detector_processed_audio, false)
    assert.ok(report.blockers.length >= 2)
  } finally { rmSync(folder, { recursive: true, force: true }) }
})

test('isolated MV3 prototype template permits packaged WebAssembly but no remote script', () => {
  const manifest = JSON.parse(readFileSync(join(prototypeRoot, 'manifest.template.json'), 'utf8'))
  const csp = manifest.content_security_policy.extension_pages
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/)
  assert.doesNotMatch(csp, /https?:/)
  assert.equal(csp.includes("'unsafe-eval'"), false)
})
