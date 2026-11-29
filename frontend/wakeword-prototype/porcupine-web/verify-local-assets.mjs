#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(process.argv[2] || process.cwd())
const paths = {
  porcupinePackage: resolve(root, 'node_modules/@picovoice/porcupine-web/package.json'),
  voiceProcessorPackage: resolve(root, 'node_modules/@picovoice/web-voice-processor/package.json'),
  localBootstrap: resolve(root, 'wakeword-prototype/porcupine-web/porcupine.local.bootstrap.mjs'),
  manifestTemplate: resolve(root, 'wakeword-prototype/porcupine-web/manifest.template.json'),
}
const report = {
  checked_at: new Date().toISOString(),
  prototype: 'porcupine-web',
  sdk_packages_present: existsSync(paths.porcupinePackage) && existsSync(paths.voiceProcessorPackage),
  private_bootstrap_present: existsSync(paths.localBootstrap),
  model_provenance_verified: false,
  static_mv3_csp_declares_wasm: false,
  mv3_csp_runtime_verified: false,
  detector_processed_audio: false,
  blockers: [],
}
if (existsSync(paths.manifestTemplate)) {
  const manifest = JSON.parse(readFileSync(paths.manifestTemplate, 'utf8'))
  report.static_mv3_csp_declares_wasm = /(?:^|\s)'wasm-unsafe-eval'(?:\s|;|$)/.test(manifest?.content_security_policy?.extension_pages || '')
}
if (!report.static_mv3_csp_declares_wasm) report.blockers.push('Prototype manifest does not explicitly permit WebAssembly with wasm-unsafe-eval.')
if (!report.sdk_packages_present) report.blockers.push('Official @picovoice/porcupine-web and @picovoice/web-voice-processor packages are not installed locally.')
if (!report.private_bootstrap_present) report.blockers.push('Private bootstrap is absent; no AccessKey or model path has been provided to this repository.')
if (report.private_bootstrap_present) {
  const bootstrap = readFileSync(paths.localBootstrap, 'utf8')
  if (/accessKey\s*[:=]\s*['"](?:replace|example|your)/i.test(bootstrap)) report.blockers.push('Private bootstrap still contains a placeholder AccessKey.')
  if (!/\.ppn/.test(bootstrap)) report.blockers.push('Private bootstrap does not reference a Web (.ppn) custom keyword model.')
  if (!/\.pv/.test(bootstrap)) report.blockers.push('Private bootstrap does not reference a Porcupine (.pv) model.')
}
console.log(JSON.stringify(report, null, 2))
process.exitCode = report.blockers.length ? 2 : 0
