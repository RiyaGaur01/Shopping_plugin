import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createLocalVoiceIO, speechSegments, type LocalVoiceApi } from '../src/services/voiceConversation.ts'

const corpus = JSON.parse(readFileSync(new URL('./fixtures/t06-listening-round2.json', import.meta.url), 'utf8')) as {
  cases: { id: string; text: string }[]
}

function playbackFixture(failRequest = 0, invalidAudio = false) {
  const requests: string[] = [], played: number[] = []
  const bytes = new Uint8Array(524), view = new DataView(bytes.buffer)
  for (const [offset, text] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']] as const) {
    for (let index = 0; index < text.length; index++) bytes[offset + index] = text.charCodeAt(index)
  }
  view.setUint32(4, 516, true); view.setUint32(16, 16, true)
  view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 24000, true); view.setUint32(28, 48000, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); view.setUint32(40, 480, true)
  const wav = Buffer.from(bytes).toString('base64')
  let decoded = 0
  class Engine {
    state = 'running'; destination = {}
    resume() { return Promise.resolve() }
    close() { this.state = 'closed'; return Promise.resolve() }
    decodeAudioData(buffer: ArrayBuffer) { assert.equal(buffer.byteLength, 524); return Promise.resolve({ index: ++decoded }) }
    createBufferSource() {
      const source = { buffer: null as { index: number } | null, onended: null as (() => void) | null,
        connect() {}, disconnect() {}, stop() { source.onended?.() },
        start() { played.push(source.buffer!.index); queueMicrotask(() => source.onended?.()) } }
      return source
    }
  }
  const api: LocalVoiceApi = {
    getLocalVoiceStatus: async () => ({ enabled: true, transcription_ready: true, playback_ready: true, output_provider: 'inworld' }),
    transcribeLocalAudio: async () => assert.fail('T06 playback must not invoke STT'),
    synthesizeLocalSpeech: async (text) => {
      requests.push(text)
      if (requests.length === failRequest) throw new Error('INWORLD_RATE_LIMITED')
      return { audio_base64: invalidAudio ? btoa('invalid audio') : wav, content_type: 'audio/wav' }
    },
  }
  return { io: createLocalVoiceIO(api, { AudioContext: Engine } as unknown as Window), requests, played }
}

test('T06 listening corpus uses one synthesis per segment and plays every segment once in order', { timeout: 5000 }, async () => {
  for (const item of corpus.cases) {
    const parts = speechSegments(item.text), fixture = playbackFixture()
    assert.ok(parts.every(part => Array.from(part).length <= 200))
    assert.equal(parts.join(' ').replace(/\s+/g, ''), item.text.replace(/\s+/g, ''), item.id)
    await new Promise<void>((resolve, reject) => fixture.io.speak(item.text, resolve, reject))
    assert.deepEqual(fixture.requests, parts, item.id)
    assert.deepEqual(fixture.played, parts.map((_, index) => index + 1), item.id)
    fixture.io.dispose?.()
  }
})

test('T06 prefetch failure reports the provider error without repeating earlier clips or silently falling back', { timeout: 5000 }, async () => {
  const fixture = playbackFixture(2)
  const message = await new Promise<string>(resolve => fixture.io.speak(
    corpus.cases.find(item => item.id === 'long_response')!.text,
    () => assert.fail('Failed synthesis must not report completion'), resolve,
  ))
  assert.equal(message, 'INWORLD_RATE_LIMITED')
  assert.equal(fixture.requests.length, 2)
  assert.deepEqual(fixture.played, [1])
  fixture.io.dispose?.()
})

test('T06 invalid audio never reaches the speaker and is not retried', { timeout: 5000 }, async () => {
  const fixture = playbackFixture(0, true)
  const message = await new Promise<string>(resolve => fixture.io.speak('Test reply.', () => assert.fail('Invalid audio completed'), resolve))
  assert.match(message, /not a valid WAV/)
  assert.equal(fixture.requests.length, 1)
  assert.deepEqual(fixture.played, [])
  fixture.io.dispose?.()
})
