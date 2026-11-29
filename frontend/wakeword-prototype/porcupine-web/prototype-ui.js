import { PorcupinePrototypeSession } from './prototypeSession.mjs'

const status = document.querySelector('#status')
const start = document.querySelector('#start')
const stop = document.querySelector('#stop')
let session = null

const show = (message) => { status.textContent = message }
const privateBootstrap = () => globalThis.SaarthiPorcupinePrototype

start.addEventListener('click', async () => {
  // This page never reads a key from its HTML, URL, storage, or a retailer page.
  const bootstrap = privateBootstrap()
  if (!bootstrap?.runtime || !bootstrap?.config) {
    show('Blocked: package the official SDK and provide a private local bootstrap first. Microphone remains off.')
    return
  }
  session ??= new PorcupinePrototypeSession({
    runtime: bootstrap.runtime,
    config: bootstrap.config,
    onWake: ({ label }) => show(`Detected local keyword: ${label}. Stop monitoring before using the production orb.`),
    onState: ({ state, detail }) => show(detail?.error ? `${state}: ${detail.error}` : `Prototype state: ${state}`),
  })
  start.disabled = true
  try { await session.start({ explicitUserGesture: true }) } catch (error) { show(`Not started: ${String(error?.message || error)}`) } finally { start.disabled = false }
})

stop.addEventListener('click', async () => {
  await session?.stop('explicit user stop')
  show('Stopped. The official WebVoiceProcessor unsubscribe path was requested; verify tracks in Chrome during a live test.')
})

addEventListener('pagehide', () => { void session?.stop('page unload') }, { once: true })
