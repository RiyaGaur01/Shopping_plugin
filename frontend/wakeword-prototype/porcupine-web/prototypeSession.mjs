/**
 * Standalone lifecycle wrapper for the official Porcupine Web packages.
 *
 * This intentionally does not import an SDK or start microphone capture. A
 * local-only bootstrap supplies the official runtime after its assets and a
 * licensed Web `.ppn` model have been obtained. WebVoiceProcessor owns the
 * media capture used by the official API, so this wrapper must never run at
 * the same time as Saarthi's production orb recorder.
 */
export class PorcupinePrototypeSession {
  #runtime
  #config
  #onWake
  #onState
  #engine = null
  #state = 'idle'
  #startPromise = null

  constructor({ runtime, config, onWake = () => {}, onState = () => {} }) {
    this.#runtime = runtime
    this.#config = config
    this.#onWake = onWake
    this.#onState = onState
  }

  get state() { return this.#state }

  #setState(next, detail = undefined) {
    this.#state = next
    this.#onState({ state: next, detail })
  }

  #validate() {
    if (!this.#runtime || typeof this.#runtime.create !== 'function' || typeof this.#runtime.subscribe !== 'function' || typeof this.#runtime.unsubscribe !== 'function') {
      throw new Error('Official Porcupine Web runtime is not locally packaged.')
    }
    if (!this.#config || typeof this.#config.accessKey !== 'string' || !this.#config.accessKey.trim() || /replace|example|undefined/i.test(this.#config.accessKey)) {
      throw new Error('A private Picovoice AccessKey must be supplied at local runtime; it is not bundled.')
    }
    if (!this.#config.keyword || typeof this.#config.keyword.publicPath !== 'string' || !this.#config.keyword.publicPath.endsWith('.ppn')) {
      throw new Error('A licensed Web (.ppn) custom keyword model is required.')
    }
    if (!this.#config.model || typeof this.#config.model.publicPath !== 'string' || !this.#config.model.publicPath.endsWith('.pv')) {
      throw new Error('A packaged Porcupine (.pv) model is required.')
    }
  }

  async start({ explicitUserGesture = false } = {}) {
    if (!explicitUserGesture) throw new Error('Wake-word monitoring requires an explicit local user gesture.')
    if (this.#state === 'running') return false
    if (this.#startPromise) return this.#startPromise
    this.#startPromise = this.#start()
    try { return await this.#startPromise } finally { this.#startPromise = null }
  }

  async #start() {
    this.#validate()
    this.#setState('loading')
    let engine = null
    try {
      engine = await this.#runtime.create({
        accessKey: this.#config.accessKey,
        keyword: this.#config.keyword,
        model: this.#config.model,
        onDetection: (detection) => {
          if (this.#state === 'running') this.#onWake({ label: detection?.label || this.#config.keyword.label })
        },
        onError: (error) => this.#onState({ state: this.#state, detail: { error: String(error?.message || error) } }),
      })
      await this.#runtime.subscribe(engine)
      this.#engine = engine
      this.#setState('running')
      return true
    } catch (error) {
      await this.#dispose(engine)
      this.#setState('idle', { error: String(error?.message || error) })
      throw error
    }
  }

  async #dispose(engine) {
    if (!engine) return
    try { await this.#runtime.unsubscribe(engine) } catch {}
    try { engine.release?.() } catch {}
    try { engine.terminate?.() } catch {}
  }

  async stop(reason = 'stopped') {
    const engine = this.#engine
    this.#engine = null
    await this.#dispose(engine)
    this.#setState('idle', { reason })
  }
}
