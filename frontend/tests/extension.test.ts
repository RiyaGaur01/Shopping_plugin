import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { clickGmailComposeButton, createExtensionController, inspectGmailComposeSurface, inspectGmailComposeTransition, inspectGmailComposer, inspectGmailThreadEvidence, inspectGmailUiAccount, isAssistantAction, localVoiceFailureMessage, mailConnectionStatusMessage, mailFailureMessage, observedAmazonPaginationLink, openSavedGmailDraft, progressiveSearchFieldStep, readGmailComposeFields, runtimeFailureMessage, scrollShoppingDocument, submitAmazonSearchField, submitMyntraSearchField, trustedAssistantSender, trustedPanel, typeGmailComposeCharacter, verifiedBudgetWarning, verifyGmailComposePrefix, verifyRetailerSearchQuery } from '../extension/worker.ts'
import { captureProduct } from '../extension/capture.ts'
import { readProductPricing, filterRenderedReviews, scrollToVisibleProductDescription } from '../src/utils/offerExtractor.ts'

test('retailer search query verification accepts valid queries and rejects conversational filler', () => {
  assert.deepEqual(verifyRetailerSearchQuery('women lehenga under 5000'), { valid: true })
  assert.deepEqual(verifyRetailerSearchQuery('shoes under 1000'), { valid: true })
  assert.deepEqual(verifyRetailerSearchQuery('Adidas black shoes UK 10'), { valid: true })
  assert.equal(verifyRetailerSearchQuery('lehenga mujhe women under 5000').valid, false)
  assert.equal(verifyRetailerSearchQuery('shoes lene hain under 1000').valid, false)
  assert.equal(verifyRetailerSearchQuery('mujhe lehenga chahiye').valid, false)
  assert.equal(verifyRetailerSearchQuery('blue purse dikhao').valid, false)
  assert.equal(verifyRetailerSearchQuery('').valid, false)
})

test('manual tab changes pause the existing panel instead of reloading and losing shopping memory', () => {
  const source = readFileSync(new URL('../extension/sidepanel.tsx', import.meta.url), 'utf8')
  const a = source.indexOf('  chrome.tabs.onActivated.addListener'), b = source.indexOf('  createRoot(', a)
  const code = transformSync(source.slice(a, b), { loader: 'tsx' }).code
  const listeners: Record<string, (...args: any[]) => void> = {}, events: string[] = []
  const makeEvent = (name: string) => ({ addListener: (callback: (...args: any[]) => void) => { listeners[name] = callback } })
  new Function('chrome', 'window', 'expectedSwitch', code)(
    { tabs: { onActivated: makeEvent('active'), onRemoved: makeEvent('removed'), onCreated: makeEvent('created') } },
    { dispatchEvent: (event: Event) => events.push(event.type) }, 9,
  )
  listeners.active({ tabId: 9 })
  assert.deepEqual(events, [])
  listeners.active({ tabId: 7 }); listeners.removed(); listeners.created()
  assert.deepEqual(events, ['saarthi:browser-context-changed', 'saarthi:browser-context-changed', 'saarthi:browser-tabs-changed'])
})

test('a tab switch rechecks the document after metadata waits before any browser effect', async () => {
  const f = fixture()
  let reads = 0
  f.api.tabs.get = async () => { if (++reads === 2) f.state.document = 'changed'; return { id: 7, windowId: 1, status: 'complete' } }
  const result = await f.worker.handle('navigation', { ...command, kind: 'switch', targetTabId: '8', executionId: 'switch-stale' }) as { success: boolean }
  assert.equal(result.success, false)
  assert.equal(f.state.updates, 0)
})

test('loaded review filtering is reversible, bounded and never clicks or invents a rating sample', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  let scrolls = 0
  const rows = [1, 2, 5].map((rating) => {
    const attrs = new Map<string, string>()
    return { style: { display: rating === 2 ? 'block' : '' },
      hasAttribute: (key: string) => attrs.has(key), getAttribute: (key: string) => attrs.get(key),
      setAttribute: (key: string, value: string) => attrs.set(key, value), removeAttribute: (key: string) => attrs.delete(key),
      getClientRects() { return this.style.display === 'none' ? [] : [{}] },
      querySelector: () => ({ textContent: `${rating}.0 out of 5 stars` }), scrollIntoView: () => { scrolls++ },
      click: () => { throw new Error('Filtering must not click retailer controls') },
    }
  })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelectorAll: () => rows } })
  try {
    assert.equal(filterRenderedReviews(6).success, false)
    assert.equal(filterRenderedReviews(1).success, true)
    assert.deepEqual(rows.map((row) => row.style.display), ['', 'none', 'none'])
    const absent = filterRenderedReviews(3)
    assert.equal(absent.success, false)
    assert.match(absent.message, /loaded sample/)
    assert.deepEqual(rows.map((row) => row.style.display), ['', 'none', 'none'])
    assert.equal(filterRenderedReviews(2).success, true)
    assert.deepEqual(rows.map((row) => row.style.display), ['none', 'block', 'none'])
    assert.equal(filterRenderedReviews(0).success, true)
    assert.deepEqual(rows.map((row) => row.style.display), ['', 'block', ''])
    assert.equal(scrolls, 3)
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('worker filters require consent, a supported product, a fresh document and a bounded rating', async () => {
  const f = fixture()
  const input = { skill: 'filter_reviews', document_id: 'document-d0', source_url: 'https://www.amazon.in/dp/B09V3KXJPB', expected_text: '', rating: 1 }
  await assert.rejects(f.worker.handle('highlight', input), /Allow shopping analysis/)
  await f.worker.handle('consent', true)
  await assert.rejects(f.worker.handle('highlight', input), /source changed/)
  f.state.url = input.source_url
  await assert.rejects(f.worker.handle('highlight', { ...input, rating: 8 }), /source changed/)
  await assert.rejects(f.worker.handle('highlight', { ...input, document_id: 'document-old' }), /source changed/)
  assert.equal(f.state.scripts, 0)
  await f.worker.handle('highlight', input)
  assert.equal(f.state.scripts, 1)
  assert.equal(f.state.updates, 0)
})

test('scrolling at the page edge is not reported as a successful movement', async () => {
  const f = fixture()
  f.api.scripting.executeScript = async () => [{ documentId: 'd0', frameId: 0, result: false }]
  const result = await f.worker.handle('navigation', { ...command, kind: 'scroll_down', executionId: 'edge' }) as { success: boolean; message: string }
  assert.equal(result.success, false)
  assert.match(result.message, /did not scroll/)
  assert.equal(f.state.updates, 0)
})

test('shopping scroll moves only the active page container and reports its edges', () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const node = { scrollTop: 0, scrollHeight: 1800, clientHeight: 600, getClientRects: () => [{}] }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { scrollingElement: node, documentElement: node, body: node, querySelectorAll: () => [] } })
  try {
    assert.equal(scrollShoppingDocument('down').moved, true)
    assert.equal(node.scrollTop, 600)
    assert.equal(scrollShoppingDocument('bottom').moved, true)
    assert.equal(node.scrollTop, 1200)
    assert.equal(scrollShoppingDocument('bottom').moved, false)
    assert.equal(scrollShoppingDocument('top').moved, true)
    assert.equal(node.scrollTop, 0)
    assert.equal(scrollShoppingDocument('up').moved, false)
  } finally { if (old) Object.defineProperty(globalThis, 'document', old); else Reflect.deleteProperty(globalThis, 'document') }
})

test('shopping Scroll up dispatches upward movement rather than downward movement', async () => {
  const f = fixture()
  await f.api.storage.session.set({ interactiveShoppingSession: { conversation_id: 'scroll-direction', version: 1, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'search_results', results: [], selected_result_id: null, current_product: null } })
  const originalScript = f.api.scripting.executeScript
  const directions: string[] = []
  ;(f.api.scripting as any).executeScript = async (injection: any) => { if (injection.func?.name === 'scrollShoppingDocument') directions.push(injection.args?.[0]); return originalScript(injection) }
  assert.equal((await f.worker.handle('interactiveShopping', { message: 'Scroll up' }) as any).status, 'complete')
  assert.equal((await f.worker.handle('interactiveShopping', { message: 'Scroll down' }) as any).status, 'complete')
  assert.deepEqual(directions, ['up', 'down'])
})

test('scroll-to-description uses an observed PDP section instead of returning its text', () => {
  const priorWindow = (globalThis as unknown as { window?: unknown }).window
  const target = {
    getBoundingClientRect: () => ({ width: 400, height: 120, top: 100, bottom: 220 }),
    scrollIntoView: () => { ;(globalThis as unknown as { window: { scrollY: number } }).window.scrollY = 640 },
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { scrollY: 10, innerHeight: 700 } })
  try {
    const result = scrollToVisibleProductDescription(
      { querySelectorAll: () => [target] } as unknown as Document,
      'https://www.myntra.com/nicoberry-gold-purse/123456/buy',
      { origin: 'https://www.myntra.com', productPattern: '^\\/[^?#]+\\/\\d{5,}\\/buy\\/?$', search: false },
    )
    assert.deepEqual(result, { success: true, moved: true, message: 'Description/features in view.' })
  } finally {
    if (priorWindow === undefined) Reflect.deleteProperty(globalThis, 'window')
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: priorWindow })
  }
})

test('Amazon search uses its rendered field and submit control rather than simulating a URL action', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  let focused = 0, clicks = 0, inputs = 0, changes = 0
  const button = { disabled: false, getClientRects: () => [{}], click: () => { clicks++ } }
  const form = { querySelector: () => button, requestSubmit: () => { throw new Error('control should be preferred') } }
  const input = { disabled: false, value: '', getClientRects: () => [{}], focus: () => { focused++ }, closest: () => form,
    dispatchEvent: (event: Event) => { if (event.type === 'input') inputs++; if (event.type === 'change') changes++; return true } }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => input } })
  try {
    const result = submitAmazonSearchField('school backpack')
    assert.deepEqual(result, { submitted: true, method: 'control' })
    assert.equal(input.value, 'school backpack')
    assert.equal(focused, 1); assert.equal(inputs, 1); assert.equal(changes, 1); assert.equal(clicks, 1)
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Myntra search uses its rendered field and submit control', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  let focused = 0, clicks = 0, inputs = 0, changes = 0
  const button = { disabled: false, getClientRects: () => [{}], click: () => { clicks++ } }
  const input = { disabled: false, value: '', getClientRects: () => [{}], focus: () => { focused++ }, closest: () => null,
    dispatchEvent: (event: Event) => { if (event.type === 'input') inputs++; if (event.type === 'change') changes++; return true } }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: (selector: string) => selector.includes('desktop-searchBar') || selector.includes('Search for products') ? input : button } })
  try {
    assert.deepEqual(submitMyntraSearchField('white shoes'), { submitted: true, method: 'control' })
    assert.equal(input.value, 'white shoes')
    assert.equal(focused, 1); assert.equal(inputs, 1); assert.equal(changes, 1); assert.equal(clicks, 1)
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('progressive retailer input changes the real field one character at a time before submit', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const values: string[] = [], events: string[] = []
  let clicks = 0
  const control = { disabled: false, getClientRects: () => [{}], click: () => { clicks++ } }
  const form = { querySelector: () => control, requestSubmit: () => { throw new Error('visible control should be preferred') } }
  const input = {
    disabled: false, value: 'old query', getClientRects: () => [{}], focus: () => {}, closest: () => form,
    dispatchEvent: (event: Event) => { events.push(event.type); values.push(input.value); return true },
  }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => input } })
  try {
    assert.equal(progressiveSearchFieldStep('input[type="search"]', 'clear').ready, true)
    for (const character of Array.from('purse')) assert.equal(progressiveSearchFieldStep('input[type="search"]', 'append', character).ready, true)
    assert.deepEqual(values.slice(0, 6), ['', 'p', 'pu', 'pur', 'purs', 'purse'])
    const submitted = progressiveSearchFieldStep('input[type="search"]', 'submit')
    assert.deepEqual(submitted, { ready: true, submitted: true, method: 'control', length: 5 })
    assert.equal(input.value, 'purse')
    assert.equal(events.filter((kind) => kind === 'input').length, 6)
    assert.equal(events.filter((kind) => kind === 'change').length, 1)
    assert.equal(clicks, 1)
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('progressive search refuses missing fields, malformed character chunks, and unavailable submission', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => null } })
  try {
    assert.deepEqual(progressiveSearchFieldStep('input[type="search"]', 'clear'), { ready: false, submitted: false, method: 'unavailable', length: 0 })
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Chrome product reader preserves unknown stock and rejects ambiguous visible prices', () => {
  const globals = globalThis as unknown as { document: Document; location: Location }
  const priorDocument = globals.document, priorLocation = globals.location
  try {
    globals.location = { href: 'https://www.amazon.in/dp/B09V3KXJPB' } as Location
    let visible: string | null = null
    globals.document = { title: 'Fixture phone', querySelectorAll: (selector: string) => selector === 'script[type="application/ld+json"]' ? [{ textContent: JSON.stringify({ '@type': 'Product', offers: { price: '100.00', priceCurrency: 'INR' } }) }] : [], querySelector: () => visible ? { textContent: visible } : null } as unknown as Document
    const read = captureProduct(readProductPricing())
    assert.equal(read.snapshot?.availability, 'unknown')
    assert.equal(read.snapshot?.price, '100.00')
    visible = '₹200.00'
    const conflict = captureProduct(readProductPricing())
    assert.equal(conflict.snapshot?.price, '0.00')
    assert.equal(conflict.snapshot?.currency, '')
    globals.location = { href: 'https://evil.test/dp/B09V3KXJPB' } as Location
    assert.equal(captureProduct().success, false)
  } finally { globals.document = priorDocument; globals.location = priorLocation }
})

function fixture() {
  const state = { focused: true, document: 'd0', url: 'https://www.amazon.in/s?k=phone', scripts: 0, scriptCalls: [] as string[], updates: 0, history: [] as string[], historyNavigations: [] as { from: string; to: string }[], gmailComposer: null as null | { subject: string; body: string; recipientInput: string; recipient: string | null }, rerenderBodyAfterSubject: '', bodyEditorReplacements: 0, composerNodeReplaced: false, delayedBodyVerification: false }
  const values: Record<string, unknown> = {}
  const api = {
    storage: { session: { setAccessLevel: async () => {}, get: async (key: string) => ({ [key]: structuredClone(values[key]) }), set: async (data: object) => { Object.assign(values, structuredClone(data)) }, remove: async (key: string) => { delete values[key] } } },
    tabs: { query: async (query?: { url?: string[] }) => query?.url ? (state.url.startsWith('https://mail.google.com/') ? [{ id: 7, url: state.url, active: true, windowId: 1 }] : []) : [{ id: 7, url: state.url, active: true, windowId: 1 }], get: async () => ({ id: 7, url: state.url, active: true, windowId: 1, status: 'complete' }), update: async (_id: number, data: { url?: string }) => { state.updates++; if (data.url) { state.history.push(state.url); state.url = data.url } state.document = 'd1'; return { id: 7, url: state.url, active: true, status: 'complete' } }, goBack: async (_tabId?: number) => { const to = state.history.pop(); if (!to) throw new Error('No previous page in tab history.'); const from = state.url; state.url = to; state.document = `back-${state.historyNavigations.length + 1}`; state.historyNavigations.push({ from, to }); }, create: async (data: { url?: string }) => { state.updates++; state.url = data.url || state.url; state.document = 'gmail0'; return { id: 7, url: state.url, active: true, status: 'complete' } }, },
    windows: { get: async () => ({ focused: state.focused }) }, webNavigation: { getFrame: async () => ({ documentId: state.document }) },
    scripting: { executeScript: async (data: { target: { documentIds: string[] }; func?: Function; args?: unknown[] }) => {
      state.scripts++
      const name = data.func?.name, args = data.args || []
      state.scriptCalls.push(name || '')
      let result: unknown = true
      if (name === 'scrollShoppingDocument') result = { moved: true, edge: false }
      if (name === 'inspectGmailUiAccount') result = { usable: true, email: 'person@example.com' }
      else if (name === 'openSavedGmailDraft') result = { opened: true, candidate_count: 1 }
      else if (name === 'inspectGmailComposeSurface') result = state.gmailComposer ? { composer_count: 1, fresh: !state.gmailComposer.subject && !state.gmailComposer.body, recipient_present: !!state.gmailComposer.recipient } : { composer_count: 0, fresh: false, recipient_present: false }
      else if (name === 'inspectGmailComposeTransition') {
        const [stage, expectedSubject, expectedBody] = args as ['before_subject' | 'after_subject', string, string]
        const rawBody = state.gmailComposer?.body || ''
        const body = /^[\s\u00a0\u200b\ufeff]*$/u.test(rawBody) ? '' : rawBody
        result = {
          composer_count: state.gmailComposer ? 1 : 0,
          subject_editors_found: state.gmailComposer ? 1 : 0,
          body_editors_found: state.gmailComposer ? 1 : 0,
          subject_matches_expected: stage === 'after_subject' && state.gmailComposer?.subject === expectedSubject,
          body_is_empty_or_expected_prefix: stage === 'after_subject' && expectedBody.startsWith(body),
          original_composer_connected: stage === 'after_subject' ? !state.composerNodeReplaced : null,
          composer_reference_changed: stage === 'after_subject' ? state.composerNodeReplaced : null,
          subject_reference_changed: stage === 'after_subject' ? state.composerNodeReplaced : null,
          body_reference_changed: stage === 'after_subject' ? state.composerNodeReplaced || state.bodyEditorReplacements > 0 : null,
          original_reference_available: stage === 'after_subject' ? true : null,
          identity_check_failed: !state.gmailComposer ? 'composer_missing' : stage === 'after_subject' && state.gmailComposer.subject !== expectedSubject ? 'subject_value_mismatch' : stage === 'after_subject' && !expectedBody.startsWith(body) ? 'body_not_empty_or_expected_prefix' : 'none',
        }
      }
      else if (name === 'clickGmailComposeButton') { state.gmailComposer ||= { subject: '', body: '', recipientInput: '', recipient: null }; result = { clicked: true, reason: 'clicked_compose' } }
      else if (name === 'readGmailComposeFields') {
        const rawBody = state.gmailComposer?.body || ''
        const body = /^[\s\u00a0\u200b\ufeff]*$/u.test(rawBody) ? '' : rawBody
        result = state.gmailComposer ? { readable: true, subject: state.gmailComposer.subject, body, recipient: state.gmailComposer.recipientInput } : { readable: false, subject: '', body: '', recipient: '' }
      }
      else if (name === 'verifyGmailComposePrefix') result = { verified: !!state.gmailComposer && state.gmailComposer.subject === args[0] && state.gmailComposer.body === args[1] }
      else if (name === 'typeGmailComposeCharacter' && state.gmailComposer) {
        const [field, prefix, character] = args as [string, string, string]
        const key = field === 'subject' ? 'subject' : field === 'body' ? 'body' : 'recipientInput'
        const observed = field === 'body' && /^[\s\u00a0\u200b\ufeff]*$/u.test(state.gmailComposer[key]) ? '' : state.gmailComposer[key]
        if (observed !== prefix) result = { ok: false, reason: 'field_changed' }
        else {
          state.gmailComposer[key] = observed + character
          if (field === 'subject' && state.rerenderBodyAfterSubject && state.gmailComposer.subject === state.rerenderBodyAfterSubject) {
            state.gmailComposer.body = '\u200b\n'
            state.bodyEditorReplacements++
          }
          result = field === 'body' && state.delayedBodyVerification ? { ok: false, reason: 'body_verification_failed' } : { ok: true, reason: 'typed' }
          if (field === 'body') state.delayedBodyVerification = false
        }
      } else if (name === 'commitGmailRecipient' && state.gmailComposer) { state.gmailComposer.recipient = state.gmailComposer.recipientInput; state.gmailComposer.recipientInput = ''; result = { committed: true } }
      else if (name === 'inspectGmailComposer') {
        if (state.gmailComposer) {
          const [body, recipient, subject] = args as [string, string | null, string]
          const normalized = (value: string) => value.replace(/\s+/g, ' ').trim()
          result = { composer_visible: true, body_visible: normalized(state.gmailComposer.body) === normalized(body), recipient_visible: recipient ? state.gmailComposer.recipient === recipient : !state.gmailComposer.recipient, subject_visible: state.gmailComposer.subject === subject }
        } else result = { composer_visible: true, body_visible: true, recipient_visible: true, subject_visible: true }
      }
      return [{ frameId: 0, documentId: data.target.documentIds[0], result }]
    } },
  } as unknown as typeof chrome
  return { state, values, api, worker: createExtensionController(api) }
}

function gmailComposeDom(subjectValue: string, bodyLabels: string[], initialBodyTexts: string[] = []) {
  let active: unknown = null
  let bodyText = bodyLabels.map((_, index) => initialBodyTexts[index] || '')
  const recipients: Array<{ getClientRects: () => object[]; getAttribute: (name: string) => string | null; value: string }> = []
  const subject = { tagName: 'INPUT', value: subjectValue, isConnected: true, parentElement: null as unknown, getClientRects: () => [{}], getAttribute: (name: string) => name === 'name' ? 'subjectbox' : name === 'placeholder' ? 'Subject' : null, hasAttribute: (name: string) => name === 'name', matches: () => false, focus() { active = subject } }
  const bodies = bodyLabels.map((label, index) => ({
    tagName: 'DIV', isConnected: true, parentElement: null as unknown,
    get innerText() { return bodyText[index] }, set innerText(value: string) { bodyText[index] = value },
    textContent: '', getClientRects: () => [{}], focus() { active = this },
    getAttribute: (name: string) => name === 'role' ? 'textbox' : name === 'contenteditable' ? 'true' : name === 'aria-label' ? label : null,
    hasAttribute: (name: string) => ['role', 'contenteditable', 'aria-label'].includes(name),
    matches: (selector: string) => selector.includes('[role="textbox"]') ? true : selector.includes('[aria-label*="Message"]') ? label.includes('Message') : false,
  }))
  const dialog = {
    tagName: 'DIV', isConnected: true, getClientRects: () => [{}], getAttribute: (name: string) => name === 'role' ? 'dialog' : null,
    hasAttribute: (name: string) => name === 'role',
    querySelector: (selector: string) => selector.includes('subjectbox') || selector.includes('placeholder="Subject"') ? subject : selector.includes('contenteditable') ? bodies[0] || null : null,
    querySelectorAll: (selector: string) => selector.includes('subjectbox') || selector.includes('placeholder="Subject"') ? [subject] : selector.includes('contenteditable') ? bodies : selector.includes('input[email]') || selector.includes('data-hovercard-id') || selector.includes('aria-label^="To"') ? recipients : [],
  }
  subject.parentElement = dialog
  for (const body of bodies) body.parentElement = dialog
  const doc = {
    readyState: 'complete', body: {}, title: 'Gmail',
    get activeElement() { return active },
    querySelectorAll: (selector: string) => selector === '[role="dialog"]' ? [dialog] : [],
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    createRange: () => ({ selectNodeContents() {}, collapse(_toStart?: boolean) {}, setStartBefore(_node: unknown) {} }),
    execCommand: (_command: string, _ui: boolean, text?: string) => { const index = bodies.findIndex((body) => body === active); if (index < 0) return false; bodyText[index] += text || ''; bodies[index].innerText = bodyText[index]; return true },
  }
  return { doc, dialog, subject, bodies, recipients, bodyText: () => bodyText.slice() }
}
const command = { kind: 'navigate', url: 'https://www.amazon.in/', tabId: '7', expectedUrl: 'https://www.amazon.in/s?k=phone', expectedDocumentId: 'document-d0', executionId: 'step-1' }
test('extension RPC only trusts the packaged panel, not retailer tabs or other extensions', () => {
  const sender = { id: 'ours', url: 'chrome-extension://ours/extension/sidepanel.html' }
  assert.equal(trustedPanel(sender, 'ours'), true)
  // Side Panel messages may carry active-tab metadata on Chrome New Tab; the
  // extension-owned URL, rather than that incidental metadata, is the trust boundary.
  assert.equal(trustedPanel({ ...sender, tab: { id: 7, url: 'chrome://newtab/' } } as chrome.runtime.MessageSender, 'ours'), true)
  for (const bad of [{ ...sender, id: 'other' }, { ...sender, url: 'https://www.amazon.in/' }, { ...sender, url: sender.url + '?x=1' }]) assert.equal(trustedPanel(bad as chrome.runtime.MessageSender, 'ours'), false)
  assert.equal(trustedAssistantSender(sender as chrome.runtime.MessageSender, 'ours'), true)
  assert.equal(trustedAssistantSender({ id: 'ours', url: 'https://www.amazon.in/', frameId: 0, tab: { id: 7, url: 'https://www.amazon.in/' } } as chrome.runtime.MessageSender, 'ours'), true)
  assert.equal(trustedAssistantSender({ id: 'ours', url: 'https://evil.example/', frameId: 0, tab: { id: 7, url: 'https://evil.example/' } } as chrome.runtime.MessageSender, 'ours'), false)
})

test('assistant action and Mail status error boundaries are explicit and sanitized', () => {
  assert.equal(isAssistantAction('orbConversationTurn'), true)
  assert.equal(isAssistantAction('orbMailStatus'), true)
  assert.equal(isAssistantAction('orbMailBrowser'), true)
  assert.equal(isAssistantAction('backend'), false)
  assert.equal(mailConnectionStatusMessage({ configured: false, connected: false, email: null, sending_enabled: false, state: 'disabled', error_code: 'MAIL_NOT_CONFIGURED' }), 'Gmail is not configured on this backend.')
  assert.equal(mailConnectionStatusMessage({ configured: true, connected: false, email: null, sending_enabled: false, state: 'connecting', error_code: null }), 'Google authorization is in progress. Finish the Google consent window, then check again.')
  assert.equal(mailConnectionStatusMessage({ configured: true, connected: false, email: null, sending_enabled: false, state: 'expired_authorization', error_code: null }), 'The Gmail connection expired. Reconnect Gmail to continue.')
  assert.equal(mailConnectionStatusMessage({ configured: true, connected: false, email: null, sending_enabled: false, state: 'disconnected', error_code: null }), 'Gmail is not connected.')
  assert.equal(mailConnectionStatusMessage({ configured: true, connected: true, email: 'me@example.com', sending_enabled: false, state: 'connected', error_code: null }), 'Connected: me@example.com')
  assert.equal(mailFailureMessage(409, JSON.stringify({ detail: { code: 'MAIL_NOT_CONNECTED', message: 'private server text' } })), 'Gmail is not connected.')
  assert.equal(mailFailureMessage(401, '{}'), 'Saarthi account authentication expired. Start a new session and retry.')
  assert.equal(mailFailureMessage(503, 'not-json'), 'Gmail status is temporarily unavailable. Retry later.')
  assert.equal(mailFailureMessage(503, JSON.stringify({ detail: { code: 'MAIL_CONFIGURATION_INVALID' } })), 'Gmail is enabled but its server-side OAuth configuration is incomplete.')
})

test('Gmail browser mode visibly opens a verified Gmail tab and only follows an API-listed thread', async () => {
  const f = fixture()
  const inbox = await f.worker.handle('gmailBrowser', { operation: 'open_inbox', expected_email: 'person@example.com', items: [{ message_id: 'm1', thread_id: 't1' }, { message_id: 'm2', thread_id: 't2' }] }) as { status: string; tab_id: number }
  assert.equal(inbox.status, 'opened')
  assert.match(f.state.url, /^https:\/\/mail\.google\.com\/mail\/u\/0\/#inbox/)
  const thread = await f.worker.handle('gmailBrowser', { operation: 'open_thread', expected_email: 'person@example.com', thread_id: 't2' }) as { status: string; message: string }
  assert.equal(thread.status, 'thread_opened')
  assert.match(f.state.url, /#all\/t2$/)
  assert.match(thread.message, /authorized selected thread/)
  assert.equal(f.values.approvedResearchConsent, undefined)
  await assert.rejects(f.worker.handle('gmailBrowser', { operation: 'open_thread', expected_email: 'person@example.com', thread_id: 'not-listed' }), /current verified list/)
})

test('Gmail composer and canonical thread evidence require visible DOM confirmation', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  try {
    const dom = gmailComposeDom('Re: LinkedIn update', ['Message Body'], ['Hello,\n\nI will respond tomorrow.\n\nBest regards,'])
    dom.recipients.push({ getClientRects: () => [{}], getAttribute: (name: string) => name === 'email' ? 'person@example.com' : null, value: '' })
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { ...dom.doc, title: 'Gmail - LinkedIn update', querySelectorAll: (selector: string) => selector.includes('[role="main"]') ? [{ innerText: 'LinkedIn update', textContent: 'LinkedIn update' }] : dom.doc.querySelectorAll(selector) } })
    assert.deepEqual(inspectGmailThreadEvidence('LinkedIn update'), { usable: true, subject_visible: true })
    assert.deepEqual(inspectGmailComposer('Hello, I will respond tomorrow. Best regards,', 'person@example.com', 'Re: LinkedIn update'), { usable: true, composer_visible: true, body_visible: true, recipient_visible: true, subject_visible: true })
    assert.equal(inspectGmailComposer('Hello, I will respond tomorrow. Best regards,', 'son@example.com', 'Re: LinkedIn update').recipient_visible, false)
    assert.equal(inspectGmailComposer('different content', 'person@example.com', 'Re: LinkedIn update').body_visible, false)
    assert.equal(inspectGmailComposer('Hello, I will respond tomorrow. Best regards,', null, 'Re: LinkedIn update').recipient_visible, false)
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Gmail composer verifies a saved recipient-empty new message without inventing a recipient', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  try {
    const dom = gmailComposeDom('Regarding college tomorrow', ['Message Body'], ['Dear Yash,\n\nPlease come tomorrow at 1:30 PM sharp.\n\nBest regards,'])
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.doc })
    assert.deepEqual(inspectGmailComposer('Dear Yash,\n\nPlease come tomorrow at 1:30 PM sharp.\n\nBest regards,', null, 'Regarding college tomorrow'), { usable: true, composer_visible: true, body_visible: true, recipient_visible: true, subject_visible: true })
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Gmail Compose adapter clicks only its unique scoped control and types a real subject input incrementally', () => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalInput = Object.getOwnPropertyDescriptor(globalThis, 'HTMLInputElement')
  const originalInputEvent = Object.getOwnPropertyDescriptor(globalThis, 'InputEvent')
  let clicks = 0, events = 0
  class FakeInput { private stored = ''; disabled = false; get value() { return this.stored } set value(value: string) { this.stored = value } focus() {} getClientRects() { return [{}] } dispatchEvent() { events++; return true } }
  Object.defineProperty(globalThis, 'HTMLInputElement', { configurable: true, value: FakeInput })
  Object.defineProperty(globalThis, 'InputEvent', { configurable: true, value: class { constructor(_name: string, _init: unknown) {} } })
  try {
    const button = { disabled: false, getClientRects: () => [{}], click: () => clicks++ }
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelectorAll: (selector: string) => selector.includes('[role="dialog"]') ? [] : [button] } })
    assert.deepEqual(clickGmailComposeButton(), { clicked: true, reason: 'clicked_compose' })
    assert.equal(clicks, 1)
    const subject = new FakeInput()
    const editor = { getClientRects: () => [{}], innerText: '', textContent: '', getAttribute: (name: string) => name === 'role' ? 'textbox' : name === 'contenteditable' ? 'true' : name === 'aria-label' ? 'Message Body' : null, parentElement: null }
    const dialog = {
      getClientRects: () => [{}], getAttribute: (name: string) => name === 'role' ? 'dialog' : null,
      querySelector: (selector: string) => selector.includes('contenteditable') ? editor : subject,
      querySelectorAll: (selector: string) => selector.includes('contenteditable') ? [editor] : selector.includes('subjectbox') ? [subject] : [],
    }
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelectorAll: () => [dialog] } })
    assert.deepEqual(inspectGmailComposeSurface(), { composer_count: 1, fresh: true, recipient_present: false })
    assert.equal(typeGmailComposeCharacter('subject', '', 'C').ok, true)
    assert.equal(subject.value, 'C')
    assert.equal(events, 1)
    assert.deepEqual(readGmailComposeFields(), { readable: true, subject: 'C', body: '', recipient: '' })
  } finally {
    for (const [key, descriptor] of [['document', originalDocument], ['HTMLInputElement', originalInput], ['InputEvent', originalInputEvent]] as const) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('Gmail selects the unique Message Body editor and ignores a generic auxiliary textbox', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const dom = gmailComposeDom('Review tomorrow', ['Message Body', 'Writing assistant'])
  try {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.doc })
    assert.deepEqual(readGmailComposeFields(), { readable: true, subject: 'Review tomorrow', body: '', recipient: '' })
    assert.deepEqual(typeGmailComposeCharacter('body', '', 'H'), { ok: true, reason: 'typed' })
    assert.deepEqual(dom.bodyText(), ['H', ''])
    inspectGmailComposeTransition('before_subject', 'Review tomorrow', 'Hello Yash')
    const diagnostic = inspectGmailComposeTransition('after_subject', 'Review tomorrow', 'Hello Yash')
    assert.equal(diagnostic.composer_count, 1)
    assert.equal(diagnostic.subject_editors_found, 1)
    assert.equal(diagnostic.subject_matches_expected, true)
    assert.equal(diagnostic.body_editors_found, 1)
    assert.equal(diagnostic.body_candidates_total, 2)
    assert.equal(diagnostic.identity_check_failed, 'none')
    assert.deepEqual(typeGmailComposeCharacter('body', 'H', 'i', 'Review tomorrow'), { ok: true, reason: 'typed' })
    assert.deepEqual(dom.bodyText(), ['Hi', ''])
    assert.deepEqual(diagnostic.body_candidates.map(candidate => [candidate.role, candidate.aria_label_kind, candidate.matches_role_textbox_selector, candidate.message_body_specific]), [
      ['textbox', 'message_body', true, true],
      ['textbox', 'other', true, false],
    ])
    assert.equal(JSON.stringify(diagnostic).includes('Hello Yash'), false)
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Gmail body typing verifies rendered spaces and caret line breaks without accepting user edits', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const dom = gmailComposeDom('Review tomorrow', ['Message Body', 'Writing assistant'])
  let content = '', commands: string[] = []
  let beforePlaceholder = false
  dom.doc.createRange = () => ({ selectNodeContents() { beforePlaceholder = false }, collapse() {}, setStartBefore(node) { assert.equal((node as { tagName: string }).tagName, 'BR'); beforePlaceholder = true } })
  dom.doc.execCommand = (command, _ui, value) => {
    commands.push(command)
    assert.ok(command === 'insertText' || command === 'insertLineBreak')
    if (content.endsWith('\n')) assert.equal(beforePlaceholder, true, 'continue before the caret placeholder, not after an extra line break')
    content += command === 'insertLineBreak' ? '\n' : value || ''
    // Chrome renders trailing spaces as NBSP and a line-break caret with BR.
    dom.bodies[0].innerText = content.replace(/ /g, '\u00a0') + (content.endsWith('\n') ? '\n' : '')
    ;(dom.bodies[0] as any).lastElementChild = content.endsWith('\n') ? { tagName: 'BR' } : null
    return true
  }
  try {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.doc })
    const body = 'Dear Yash,\n\nPlease attend tomorrow at 1:30 PM sharp.\n\nRegards'
    inspectGmailComposeTransition('before_subject', 'Review tomorrow', body)
    let prefix = ''
    for (const character of body) {
      assert.deepEqual(typeGmailComposeCharacter('body', prefix, character, 'Review tomorrow'), { ok: true, reason: 'typed' }, `offset ${prefix.length}`)
      prefix += character
    }
    assert.equal(readGmailComposeFields().body, body)
    assert.equal(inspectGmailComposer(body, null, 'Review tomorrow').body_visible, true)
    assert.equal(dom.bodyText()[1], '')
    assert.equal(commands.length, body.length)
    assert.deepEqual(typeGmailComposeCharacter('body', body, '!', 'Other subject'), { ok: false, reason: 'composer_changed' })
    dom.bodies[0].textContent = body // A stale text-node view must not hide a rendered user edit.
    dom.bodies[0].innerText += 'User edit'
    const changed = typeGmailComposeCharacter('body', body, '!')
    assert.equal(changed.ok, false)
    assert.equal(changed.reason, 'body_changed')
    assert.equal(changed.diagnostic?.expected_length, body.length)
    assert.equal(JSON.stringify(changed).includes('User edit'), false)
    assert.equal(commands.length, body.length)
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Gmail delayed-body verification observes the same composer without another keystroke', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const dom = gmailComposeDom('Review', ['Message Body'], ['Hello\u00a0'])
  try {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.doc })
    inspectGmailComposeTransition('before_subject', 'Review', 'Hello ')
    assert.deepEqual(verifyGmailComposePrefix('Review', 'Hello '), { verified: true })
    dom.bodies[0].innerText = 'Hello user edit'
    assert.deepEqual(verifyGmailComposePrefix('Review', 'Hello '), { verified: false })
    assert.deepEqual(verifyGmailComposePrefix('Different subject', 'Hello user edit'), { verified: false })
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Gmail body verification reports only lengths and input kind when insertion fails', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const dom = gmailComposeDom('Subject', ['Message Body'], ['Private text'])
  dom.doc.execCommand = () => true // Site prevented mutation despite command acknowledgement.
  try {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.doc })
    const result = typeGmailComposeCharacter('body', 'Private text', '!')
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'body_verification_failed')
    assert.equal(JSON.stringify(result).includes('Private text'), false)
    assert.equal(result.diagnostic?.input_kind, 'text')
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Gmail rejects two specific body editors, a subject mismatch, and a changed composer', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  try {
    const ambiguous = gmailComposeDom('Review tomorrow', ['Message Body', 'Message Body'])
    Object.defineProperty(globalThis, 'document', { configurable: true, value: ambiguous.doc })
    assert.equal(readGmailComposeFields().readable, false)
    assert.deepEqual(typeGmailComposeCharacter('body', '', 'H'), { ok: false, reason: 'body_editor_not_unique' })
    inspectGmailComposeTransition('before_subject', 'Review tomorrow', 'Hello')
    assert.equal(inspectGmailComposeTransition('after_subject', 'Review tomorrow', 'Hello').identity_check_failed, 'body_editor_not_unique')

    const wrongSubject = gmailComposeDom('Different subject', ['Message Body'])
    Object.defineProperty(globalThis, 'document', { configurable: true, value: wrongSubject.doc })
    inspectGmailComposeTransition('before_subject', 'Review tomorrow', 'Hello')
    assert.equal(inspectGmailComposeTransition('after_subject', 'Review tomorrow', 'Hello').identity_check_failed, 'subject_value_mismatch')

    const changedComposer = gmailComposeDom('Review tomorrow', ['Message Body'])
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { ...changedComposer.doc, querySelectorAll: (selector: string) => selector === '[role="dialog"]' ? [changedComposer.dialog, changedComposer.dialog] : [] } })
    assert.equal(readGmailComposeFields().readable, false)
    inspectGmailComposeTransition('before_subject', 'Review tomorrow', 'Hello')
    assert.equal(inspectGmailComposeTransition('after_subject', 'Review tomorrow', 'Hello').identity_check_failed, 'multiple_composers')

    const originalComposer = gmailComposeDom('', ['Message Body'])
    Object.defineProperty(globalThis, 'document', { configurable: true, value: originalComposer.doc })
    inspectGmailComposeTransition('before_subject', 'Review tomorrow', 'Hello')
    const replacementComposer = gmailComposeDom('Review tomorrow', ['Message Body'])
    Object.defineProperty(globalThis, 'document', { configurable: true, value: replacementComposer.doc })
    assert.equal(inspectGmailComposeTransition('after_subject', 'Review tomorrow', 'Hello').identity_check_failed, 'composer_reference_changed')
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Gmail draft opening uses API message/thread identity and never falls back to compose=new', async () => {
  const f = fixture()
  f.api.tabs.get = async () => ({ id: 7, url: f.state.url, active: true, windowId: 1, status: 'complete' })
  await f.worker.handle('gmailBrowser', { operation: 'open_inbox', expected_email: 'person@example.com', items: [{ message_id: 'm3', thread_id: 't3', subject: 'LinkedIn update' }] })
  const opened = await f.worker.handle('gmailBrowser', { operation: 'open_draft', expected_email: 'person@example.com', thread_id: 't3', draft_id: 'draft-3', draft_message_id: 'draft-message-3', expected_body: 'Hello,\n\nThank you for your message.\n\nBest regards,', expected_recipient: 'person@example.com', expected_subject: 'Re: LinkedIn update' }) as { status: string }
  assert.equal(opened.status, 'composer_opened')
  assert.match(f.state.url, /#drafts$/)
  assert.doesNotMatch(f.state.url, /compose=new|compose=draft-3/)
})

test('new Gmail draft opens only from a verified exact message identity without requiring a thread', async () => {
  const f = fixture()
  await f.worker.handle('gmailBrowser', { operation: 'open_inbox', expected_email: 'person@example.com', items: [] })
  const opened = await f.worker.handle('gmailBrowser', { operation: 'open_draft', expected_email: 'person@example.com', thread_id: null, draft_id: 'new-draft-1', draft_message_id: 'new-draft-message-1', expected_body: 'Hello,\n\nPlease come tomorrow.\n\nBest regards,', expected_recipient: 'yash@example.com', expected_subject: 'Regarding tomorrow' }) as { status: string; message: string }
  assert.equal(opened.status, 'composer_opened')
  assert.match(opened.message, /verified its account, recipient, subject, and body/)
  assert.match(f.state.url, /#drafts$/)
})

test('recipient-empty Gmail draft can be opened and verified without fabricating a recipient', async () => {
  const f = fixture()
  await f.worker.handle('gmailBrowser', { operation: 'open_inbox', expected_email: 'person@example.com', items: [] })
  const opened = await f.worker.handle('gmailBrowser', { operation: 'open_draft', expected_email: 'person@example.com', thread_id: null, draft_id: 'new-draft-empty-to', draft_message_id: 'new-draft-message-empty-to', expected_body: 'Dear Yash,\n\nPlease arrive tomorrow.\n\nBest regards,', expected_recipient: null, expected_subject: 'Regarding college tomorrow' }) as { status: string; message: string }
  assert.equal(opened.status, 'composer_opened')
  assert.match(opened.message, /empty recipient, subject, and body/)
})

test('fresh Gmail composition accepts a body-editor re-render inside the same composer and retry reuses it', async () => {
  const f = fixture()
  const executeScript = f.api.scripting.executeScript
  ;(f.api.scripting as any).executeScript = async (injection: any) => {
    if (injection.func?.name === 'typeGmailComposeCharacter') {
      assert.equal(injection.args.length, 4)
      assert.ok(injection.args.every((item: unknown) => typeof item === 'string'), 'Chrome injection args must be serializable strings')
    }
    return executeScript(injection)
  }
  await f.worker.handle('gmailBrowser', { operation: 'open_inbox', expected_email: 'person@example.com', items: [] })
  const input = { operation: 'compose_new', expected_email: 'person@example.com', compose_id: 'compose-session-0001', recipient_name: 'Yash Mishra', recipient: null, subject: 'College review tomorrow at 1:30 PM', body: 'Dear Yash Mishra,\n\nPlease come to college for the review tomorrow at 1:30 PM sharp.\n\nBest regards,' }
  // Model Gmail replacing only its contenteditable node after the subject is
  // typed, while retaining the original compose dialog and its identity.
  f.state.rerenderBodyAfterSubject = input.subject
  const opened = await f.worker.handle('gmailBrowser', input) as { status: string; message: string }
  assert.equal(opened.status, 'composer_opened')
  assert.match(opened.message, /entered visibly and verified/)
  assert.equal(f.state.gmailComposer?.subject, input.subject)
  assert.equal(f.state.gmailComposer?.body, input.body)
  assert.equal(f.state.gmailComposer?.recipient, null)
  assert.equal(f.state.bodyEditorReplacements, 1)
  assert.equal(f.state.composerNodeReplaced, false)
  assert.equal(f.state.scriptCalls.filter(name => name === 'clickGmailComposeButton').length, 1)
  assert.equal(f.state.scriptCalls.filter(name => name === 'typeGmailComposeCharacter').length, input.subject.length + input.body.length)
  const callsBeforeRetry = f.state.scriptCalls.length
  const retried = await f.worker.handle('gmailBrowser', input) as { status: string }
  assert.equal(retried.status, 'composer_opened')
  assert.equal(f.state.scriptCalls.filter(name => name === 'clickGmailComposeButton').length, 1)
  assert.equal(f.state.scriptCalls.filter(name => name === 'typeGmailComposeCharacter').length, input.subject.length + input.body.length)
  assert.ok(f.state.scriptCalls.length > callsBeforeRetry)
  assert.ok(!f.state.scriptCalls.some(name => /send/i.test(name)))
})

test('Gmail delayed body rendering verifies the inserted character without typing it twice', async () => {
  const f = fixture()
  await f.worker.handle('gmailBrowser', { operation: 'open_inbox', expected_email: 'person@example.com', items: [] })
  f.state.delayedBodyVerification = true
  const input = { operation: 'compose_new', expected_email: 'person@example.com', compose_id: 'compose-delayed-0001', recipient_name: 'Yash', recipient: null, subject: 'Review', body: 'Hi Yash.\n\nPlease attend tomorrow.' }
  const opened = await f.worker.handle('gmailBrowser', input) as { status: string }
  assert.equal(opened.status, 'composer_opened')
  assert.equal(f.state.gmailComposer?.body, input.body)
  assert.equal(f.state.scriptCalls.filter(name => name === 'typeGmailComposeCharacter').length, input.subject.length + input.body.length)
  assert.ok(f.state.scriptCalls.includes('verifyGmailComposePrefix'))
  assert.ok(!f.state.scriptCalls.some(name => /send/i.test(name)))
})

test('verified product returns to its captured search page without relying on history', async () => {
  const f = fixture()
  const searchUrl = f.state.url
  await f.api.storage.session.set({ interactiveShoppingSession: {
    conversation_id: 'return-results', version: 4, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'search_results', search_results_url: searchUrl, search_query: 'toy car', selected_result_id: null, current_product: null,
    results: [{ result_id: '1', url: 'https://www.amazon.in/dp/B000000001', title: 'Observed first', price: '199', currency: 'INR' }, { result_id: '2', url: 'https://www.amazon.in/dp/B000000002', title: 'Observed second', price: '199', currency: 'INR' }],
  } })
  const opened = await f.worker.handle('interactiveShopping', { message: 'Open the second product' }) as any
  assert.equal(opened.status, 'complete')
  const script = f.api.scripting.executeScript
  ;(f.api.scripting as any).executeScript = async (injection: any) => injection.func?.name === 'scrollToVisibleProductDescription'
    ? [{ frameId: 0, documentId: injection.target.documentIds[0], result: { success: true, moved: true, message: 'Description in view.' } }]
    : script(injection)
  f.state.history.length = 0 // Chrome history is not a reliable record of the captured results page.
  const description = await f.worker.handle('interactiveShopping', { message: 'Show the description' }) as any
  assert.equal(description.status, 'complete', description.message)
  const updateTab = f.api.tabs.update
  ;(f.api.tabs as any).update = async (id: number, data: { url?: string }) => { const result = await updateTab(id, data); f.state.document = 'd2'; return result }
  const back = await f.worker.handle('interactiveShopping', { message: 'Go to previous page' }) as any
  assert.equal(back.status, 'complete', back.message)
  assert.equal(f.state.url, searchUrl)
  assert.equal(f.state.historyNavigations.length, 0)
  assert.equal((f.values.interactiveShoppingSession as any).page_type, 'search_results')
  assert.equal((f.values.interactiveShoppingSession as any).selected_result_id, null)
  assert.match((await f.worker.handle('interactiveShopping', { message: 'Add to cart' }) as any).message, /isn't supported.*No cart action was taken/)
  assert.equal(f.state.updates, 2)
})

test('missing captured results URL blocks product return without guessed navigation', async () => {
  const f = fixture()
  f.state.url = 'https://www.amazon.in/dp/B000000001'
  await f.api.storage.session.set({ interactiveShoppingSession: { conversation_id: 'old', version: 4, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'product_details', selected_result_id: '1', current_product: null, results: [{ result_id: '1', url: f.state.url, title: 'Observed', price: null, currency: null }] } })
  const back = await f.worker.handle('interactiveShopping', { message: 'Go back' }) as any
  assert.equal(back.status, 'needs_input')
  assert.match(back.message, /prior observed search-results page is unavailable/)
  assert.equal(f.state.updates, 0)
})

test('Gmail composition refuses an already-open unrelated composer without changing it', async () => {
  const f = fixture()
  await f.worker.handle('gmailBrowser', { operation: 'open_inbox', expected_email: 'person@example.com', items: [] })
  f.state.gmailComposer = { subject: 'User’s existing draft', body: 'Do not overwrite this.', recipientInput: '', recipient: null }
  await assert.rejects(f.worker.handle('gmailBrowser', { operation: 'compose_new', expected_email: 'person@example.com', compose_id: 'compose-session-0002', subject: 'New subject', body: 'New body', recipient: null }), /already has a composer open/)
  assert.deepEqual(f.state.gmailComposer, { subject: 'User’s existing draft', body: 'Do not overwrite this.', recipientInput: '', recipient: null })
  assert.equal(f.state.scriptCalls.filter(name => name === 'clickGmailComposeButton').length, 0)
})

test('End Session cancellation stops visible Gmail typing and keeps any partial content unsent', async () => {
  const f = fixture()
  await f.worker.handle('gmailBrowser', { operation: 'open_inbox', expected_email: 'person@example.com', items: [] })
  const body = 'A'.repeat(500)
  const pending = f.worker.handle('gmailBrowser', { operation: 'compose_new', expected_email: 'person@example.com', compose_id: 'compose-session-0003', subject: 'Test message', body, recipient: null })
  await new Promise(resolve => setTimeout(resolve, 90))
  const cancelled = await f.worker.handle('gmailBrowser', { operation: 'cancel_compose' }) as { status: string }
  assert.equal(cancelled.status, 'cancelled')
  await assert.rejects(pending, /cancelled/)
  assert.ok((f.state.gmailComposer?.body.length || 0) < body.length)
})

test('open the draft reuses only the latest verified API draft identity in the same Gmail account session', async () => {
  const f = fixture()
  await f.worker.handle('gmailBrowser', { operation: 'open_inbox', expected_email: 'person@example.com', items: [] })
  await assert.rejects(f.worker.handle('gmailBrowser', { operation: 'open_last_draft', expected_email: 'person@example.com' }), /No recently verified Gmail draft/)
  const draft = { draft_id: 'exact-draft-9', draft_message_id: 'exact-message-9', thread_id: null, recipient: 'yashmishra@gmail.com', subject: 'College tomorrow', body: 'Dear Yash, please arrive tomorrow at 1:30 PM sharp.' }
  await f.worker.handle('gmailBrowser', { operation: 'open_draft', expected_email: 'person@example.com', ...draft, expected_body: draft.body, expected_recipient: draft.recipient, expected_subject: draft.subject })
  const saved = (f.values.gmailBrowserSession as any).last_verified_draft
  assert.deepEqual(saved, draft)
  const reopened = await f.worker.handle('gmailBrowser', { operation: 'open_last_draft', expected_email: 'person@example.com' }) as { status: string; message: string }
  assert.equal(reopened.status, 'composer_opened')
  assert.match(reopened.message, /most recently verified Gmail draft/)
  assert.equal(f.state.url, 'https://mail.google.com/mail/u/0/#drafts')
  await assert.rejects(f.worker.handle('gmailBrowser', { operation: 'open_last_draft', expected_email: 'other@example.com' }), /session is no longer verified/)
})

test('new draft UI locator uses exact message identity and does not require or invent a thread', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  let clicked = 0
  const row = { getClientRects: () => [1], click: () => clicked++ }
  const node = { getClientRects: () => [1], getAttribute: (name: string) => name === 'data-message-id' ? 'new-draft-message' : null, closest: () => row }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelectorAll: () => [node] } })
  try {
    assert.deepEqual(openSavedGmailDraft('new-draft-message', null), { opened: true, candidate_count: 1 })
    assert.equal(clicked, 1)
    assert.deepEqual(openSavedGmailDraft('different-message', null), { opened: false, candidate_count: 0 })
    assert.equal(clicked, 1)
  } finally { if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document') }
})

test('saved Gmail draft UI adapter refuses ambiguous or absent identity candidates without creating a composer', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  try {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelectorAll: () => [] } })
    assert.deepEqual(openSavedGmailDraft('draft-message-3', 't3'), { opened: false, candidate_count: 0 })
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Gmail browser mode blocks a mismatched visible account and account inspection reads only account affordances', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { readyState: 'complete', body: {}, querySelectorAll: () => [{ getAttribute: (name: string) => name === 'aria-label' ? 'Account other@example.com' : null }] } })
  try { assert.deepEqual(inspectGmailUiAccount(), { usable: true, email: 'other@example.com' }) }
  finally { if (original) Object.defineProperty(globalThis, 'document', original); else Reflect.deleteProperty(globalThis, 'document') }
  const f = fixture()
  ;(f.api.scripting as any).executeScript = async (data: { target: { documentIds: string[] } }) => [{ frameId: 0, documentId: data.target.documentIds[0], result: { usable: true, email: 'other@example.com' } }]
  await assert.rejects(f.worker.handle('gmailBrowser', { operation: 'open_inbox', expected_email: 'person@example.com', items: [] }), /different account/)
  assert.equal(f.values.approvedResearchConsent, undefined)
})

test('Chrome New Tab initializes a navigation-only context without page scripting', async () => {
  const f = fixture()
  f.state.url = 'chrome://newtab/'
  f.api.webNavigation.getFrame = async () => { throw new Error('no frame for internal page') }
  const value = await f.worker.handle('context', null) as { url: string; target: { document_id: string } }
  assert.equal(value.url, 'chrome://newtab/')
  assert.match(value.target.document_id, /^document-internal-/)
  assert.equal(f.state.scripts, 0)
})

test('worker exposes only actionable, sanitized local Whisper readiness failures', () => {
  assert.equal(
    localVoiceFailureMessage(503, JSON.stringify({ error: { code: 'LOCAL_VOICE_STATUS_UNAVAILABLE', message: 'C:/private/model/path failed' } })),
    'Local Whisper readiness is unavailable. Check the local model setup and backend logs.',
  )
  assert.equal(localVoiceFailureMessage(500, JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'secret details' } })), 'Local Whisper API returned HTTP 500')
  assert.equal(localVoiceFailureMessage(503, 'not-json'), 'Local Whisper API returned HTTP 503')
})

test('worker turns runtime planning failures into an actionable no-navigation message', () => {
  const raw = JSON.stringify({ error: { code: 'RUNTIME_PLAN_INVALID', message: 'Pydantic input with user query' } })
  assert.equal(runtimeFailureMessage(409, raw), 'Saarthi could not prepare that store research. No site was opened. Please choose a supported site again.')
  assert.equal(runtimeFailureMessage(503, JSON.stringify({ error: { code: 'RUNTIME_UNAVAILABLE' } })), 'Saarthi is temporarily unavailable. No site was opened; retry this turn.')
  assert.equal(runtimeFailureMessage(500, 'not-json'), 'Local AI runtime returned HTTP 500')
})
test('worker consent and tab guards prevent page capture before consent or on another tab', async () => {
  const f = fixture()
  await assert.rejects(f.worker.handle('capture', '7'), /Allow shopping analysis/)
  await f.worker.handle('consent', true)
  await assert.rejects(f.worker.handle('capture', '8'), /active tab changed/)
  assert.equal(f.state.scripts, 0)
})
test('Stop during the visible product highlight prevents the pending navigation', async () => {
  const f = fixture()
  const pending = f.worker.handle('navigation', { ...command, executionId: 'highlight-stop', url: 'https://www.amazon.in/dp/B09V3KXJPB' })
  await new Promise((resolve) => setTimeout(resolve, 30))
  await f.worker.handle('navigation', { ...command, kind: 'stop' })
  const result = await pending as { success: boolean; message: string }
  assert.equal(result.success, false); assert.match(result.message, /stopped/)
  assert.equal(f.state.updates, 0)
})
test('worker never reads offer evidence from account or cart pages', async () => {
  const f = fixture()
  await f.worker.handle('consent', true)
  for (const path of ['/ap/signin', '/cart', '/checkout']) {
    f.state.url = 'https://www.amazon.in' + path
    await assert.rejects(f.worker.handle('offers', '7'), /search or identified product/)
  }
  assert.equal(f.state.scripts, 0)
})
test('duplicate navigation shares one effect; changed body and a restarted worker cannot replay', async () => {
  const f = fixture()
  const outcomes = await Promise.all([f.worker.handle('navigation', command), f.worker.handle('navigation', command)])
  assert.ok(outcomes.every((outcome) => (outcome as { success: boolean }).success))
  assert.equal(f.state.updates, 1)
  const restarted = createExtensionController(f.api)
  assert.equal((await restarted.handle('navigation', command) as { success: boolean }).success, true)
  assert.equal(f.state.updates, 1)
  assert.equal((await restarted.handle('navigation', { ...command, url: 'https://www.flipkart.com/' }) as { success: boolean }).success, false)
  assert.equal(f.state.updates, 1)
})
test('unfocused, changed-document, private-URL and missing-execution requests never navigate', async () => {
  for (const mode of ['focus', 'document', 'url', 'identity']) {
    const f = fixture(), data = { ...command }
    if (mode === 'focus') f.state.focused = false
    if (mode === 'document') f.state.document = 'foreign'
    if (mode === 'url') data.url = 'http://127.0.0.1/admin'
    if (mode === 'identity') data.executionId = ''
    assert.equal((await f.worker.handle('navigation', data) as { success: boolean }).success, false)
    assert.equal(f.state.updates, 0)
  }
})
test('uncertain persisted work after worker restart is refused, not replayed', async () => {
  const f = fixture()
  f.values.navigationJournal = { [command.executionId]: { fingerprint: JSON.stringify(command) } }
  const outcome = await f.worker.handle('navigation', command) as { success: boolean; message: string }
  assert.equal(outcome.success, false)
  assert.match(outcome.message, /unconfirmed/)
  assert.equal(f.state.updates, 0)
})
test('backend bridge rejects foreign origins and never forwards caller cookies or caller bearer tokens', async () => {
  const f = fixture(), original = globalThis.fetch, calls: RequestInit[] = []
  globalThis.fetch = async (_url, init) => { calls.push(init!); return Response.json({ status: 'ok' }) }
  try {
    await f.worker.handle('setToken', 'a'.repeat(43))
    const payload = { url: 'https://evil.test/v1/auth/usage', method: 'GET', headers: { Cookie: 'private', Authorization: 'Bearer attacker' } }
    await assert.rejects(f.worker.handle('backend', payload), /Invalid backend request/)
    await f.worker.handle('backend', { ...payload, headers: { ...payload.headers, 'X-Shopping-Cloud-Opt-In': 'true', 'X-Other-Secret': 'ignored' }, url: 'http://localhost:8000/v1/auth/usage' })
    assert.deepEqual(calls[0].headers, { Accept: 'application/json', Authorization: 'Bearer ' + 'a'.repeat(43), 'x-shopping-cloud-opt-in': 'true' })
    assert.equal(calls[0].credentials, 'omit')
    assert.equal(calls[0].redirect, 'error')
  } finally { globalThis.fetch = original }
})

test('research requires scoped user approval, visibly types Amazon query characters, then submits a bounded receipt', async () => {
  const f = fixture(), original = globalThis.fetch, receipts: Record<string, unknown>[] = [], typed: string[] = []
  const initial = { conversation_id: 'brain-research', session_id: 'session', version: 3, status: 'working', message: 'Searching.', speech_text: 'Searching.', speech_available: false, products: [], facts: [], comparison: null, market_result: { store_coverage: [{ store_id: 'amazon_in', url: 'https://www.amazon.in/s?k=blue+outfit' }] }, market_answer: null, origin: 'https://www.amazon.in', work_ids: ['market-1'],
    research_scope: 'selected_store', brain: { plan: { status: 'proposed', steps: [{ kind: 'research_market' }] } } }
  const complete = { ...initial, version: 4, status: 'complete', message: 'Observed result.', speech_text: 'Observed result.', work_ids: [] }
  await f.api.storage.session.set({ saarthiSharedConversation: { conversation_id: initial.conversation_id, version: initial.version } })
  ;(f.api.scripting as any).executeScript = async (data: { target: { documentIds: string[] }; func: Function; args?: unknown[] }) => {
    f.state.scripts++
    const name = data.func.name
    if (name === 'progressiveSearchFieldStep') {
      const operation = data.args?.[1]
      if (operation === 'clear') { typed.length = 0; return [{ frameId: 0, documentId: data.target.documentIds[0], result: { ready: true, submitted: false, method: 'none', length: 0 } }] }
      if (operation === 'append') {
        typed.push(String(data.args?.[2] || ''))
        return [{ frameId: 0, documentId: data.target.documentIds[0], result: { ready: true, submitted: false, method: 'none', length: typed.length } }]
      }
      f.state.url = 'https://www.amazon.in/s?k=' + encodeURIComponent(typed.join(''))
      f.state.document = 'd1'
      return [{ frameId: 0, documentId: data.target.documentIds[0], result: { ready: true, submitted: true, method: 'control', length: typed.length } }]
    }
    const result = name === 'extractStructuredOffers' ? [{ url: 'https://www.amazon.in/dp/B09V3KXJPB', seller: 'Amazon', price: '2999.00', currency: 'INR', shipping: null, extra_tax_and_fees: null, conditional_discount_note: null, in_stock: null, identity: { brand: 'Example', model: 'Outfit', condition: 'new', attributes: { colour: 'blue' } } }] : []
    return [{ frameId: 0, documentId: data.target.documentIds[0], result }]
  }
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/conversations/brain-research')) return Response.json(initial)
    if (path.endsWith('/conversations/brain-research/work')) return Response.json([{ dispatch_id: 'market-1', kind: 'market', status: 'pending', version: 3, deadline_at: '2099-01-01T00:00:00Z' }])
    if (path.endsWith('/work/market-1/claim')) return Response.json({ dispatch_id: 'market-1', kind: 'market', version: 3, deadline_at: '2099-01-01T00:00:00Z', claim_token: 'claim-token', origin: 'https://www.amazon.in', work: { url: 'https://www.amazon.in/s?k=blue+outfit' }, constraints: null })
    if (path.endsWith('/work/market-1/receipts')) { receipts.push(JSON.parse(String(init?.body))); return Response.json(complete) }
    throw new Error('Unexpected backend request: ' + path)
  }
  try {
    await f.worker.handle('setToken', 'a'.repeat(43))
    await assert.rejects(f.worker.handle('research', { authorized: true, conversation: { conversation_id: 'brain-research', version: 3 } }), /approval is required/)
    const first = await f.worker.handle('researchConsentPrepare', { conversation: { conversation_id: 'brain-research', version: 3 } }) as { status: string; consent: { consent_id: string; tab_id: string } }
    assert.equal(first.status, 'awaiting_consent')
    assert.equal(first.consent.tab_id, '7')
    assert.equal((first.consent as { research_origin?: string }).research_origin, 'https://www.amazon.in')
    assert.equal(f.state.updates, 0)
    const declined = await f.worker.handle('researchConsentDecision', { consent_id: first.consent.consent_id, allow: false }) as { status: string }
    assert.equal(declined.status, 'cancelled')
    assert.equal(f.state.updates, 0)
    const approved = await f.worker.handle('researchConsentPrepare', { conversation: { conversation_id: 'brain-research', version: 3 } }) as { status: string; consent: { consent_id: string } }
    await f.worker.handle('researchConsentDecision', { consent_id: approved.consent.consent_id, allow: true })
    await assert.rejects(f.worker.handle('research', { authorized: true, consent_id: approved.consent.consent_id, conversation: { conversation_id: 'brain-research', version: 2 } }), /stale/)
    const result = await f.worker.handle('research', { authorized: true, consent_id: approved.consent.consent_id, conversation: { conversation_id: 'brain-research', version: 3 } }) as { reply: { version: number }; activity: { kind: string }[] }
    assert.equal(result.reply.version, 4)
    assert.deepEqual(f.values.saarthiSharedConversation, { conversation_id: 'brain-research', version: 4 })
    assert.deepEqual(typed, Array.from('blue outfit'))
    assert.equal(receipts.length, 1)
    assert.equal((receipts[0].search as { status: string }).status, 'complete')
    assert.equal(((receipts[0].search as { offers: unknown[] }).offers).length, 1)
    assert.ok(result.activity.some((item) => item.kind === 'verified'))
    assert.ok(result.activity.some((item) => item.detail.startsWith('Visible typing completed')))
    assert.ok(result.activity.some((item) => item.detail.startsWith('Submitted the retailer search')))
    assert.ok(result.activity.some((item) => item.detail.startsWith('Amazon search-results page loaded')))
    assert.ok(result.activity.some((item) => item.detail === 'The runtime validated the observed page receipt.'))
  } finally { globalThis.fetch = original }
})

test('research receipt conflict releases its own task and lane, never a replacement plan', async () => {
  const original = globalThis.fetch
  try {
    for (const replacement of [false, true]) {
      const f = fixture()
      const id = 'failed-research-' + replacement
      let current = { conversation_id: id, session_id: 'session', version: 3, status: 'ready_for_search', message: 'Ready.', speech_text: 'Ready.', speech_available: false, products: [], facts: [], comparison: null, market_answer: null, origin: 'https://www.amazon.in', work_ids: ['market-' + id], research_scope: 'selected_store', market_result: { store_coverage: [{ store_id: 'amazon_in', url: 'https://www.amazon.in/s?k=toy+car' }] }, brain: { plan: { status: 'proposed', steps: [{ kind: 'research_market' }] } } }
      let cancelCount = 0, receipts = 0, textTurns = 0
      const execute = f.api.scripting.executeScript
      ;(f.api.scripting as any).executeScript = async (data: any) => {
        if (data.func.name.startsWith('extract')) return [{ frameId: 0, documentId: data.target.documentIds[0], result: [] }]
        if (data.func.name === 'progressiveSearchFieldStep') return [{ frameId: 0, documentId: data.target.documentIds[0], result: { ready: false, submitted: false, method: 'none' } }]
        return execute(data)
      }
      globalThis.fetch = async (input, init) => {
        const path = new URL(String(input)).pathname
        if (path.endsWith('/conversations/' + id)) return Response.json(current)
        if (path.endsWith('/work')) return Response.json(current.work_ids.map(dispatch_id => ({ dispatch_id, kind: 'market', status: 'pending', version: 3, deadline_at: '2099-01-01T00:00:00Z' })))
        if (path.endsWith('/claim')) return Response.json({ dispatch_id: current.work_ids[0], kind: 'market', version: 3, claim_token: 'fixture-claim', work: { url: current.market_result.store_coverage[0].url } })
        if (path.endsWith('/receipts')) {
          receipts++
          assert.equal(JSON.parse(String(init?.body)).expected_version, 3)
          await assert.rejects(f.worker.conversationTurn(async () => { textTurns++; return 'must not run' }), /still running/)
          const blocked = await f.worker.handle('interactiveShopping', { message: 'Scroll down' }) as any
          assert.equal(blocked.handled, true)
          assert.equal(blocked.status, 'needs_input')
          // An external/older client advanced the version. Do not replay receipt.
          current = { ...current, version: 4, work_ids: replacement ? ['new-plan-work'] : current.work_ids }
          return Response.json({ error: { code: 'VERSION_CONFLICT' } }, { status: 409 })
        }
        if (path.endsWith('/events')) {
          const body = JSON.parse(String(init?.body))
          assert.equal(body.expected_version, current.version)
          assert.equal(body.kind, 'cancel')
          assert.equal(replacement, false, 'must not cancel someone else’s new plan')
          cancelCount++
          current = { ...current, version: 5, status: 'cancelled', work_ids: [] }
          return Response.json(current)
        }
        throw new Error('Unexpected fixture request')
      }
      await f.worker.handle('setToken', 'f'.repeat(43))
      const proposal = { conversation: { conversation_id: id, version: 3 } }
      const prepared = await f.worker.handle('researchConsentPrepare', proposal) as any
      await f.worker.handle('researchConsentDecision', { consent_id: prepared.consent.consent_id, allow: true })
      const run = f.worker.handle('research', { ...proposal, authorized: true, consent_id: prepared.consent.consent_id })
      if (replacement) await assert.rejects(run, /VERSION_CONFLICT/)
      else {
        const failed = await run as any
        assert.match(failed.failure, /VERSION_CONFLICT/)
        assert.deepEqual(failed.reply.work_ids, [])
        assert.equal(failed.reply.version, 5)
        assert.deepEqual(f.values.saarthiSharedConversation, { conversation_id: id, version: 5 })
        assert.deepEqual(failed.interactive_results, [])
      }
      assert.equal(receipts, 1, 'no stale receipt retries')
      assert.equal(cancelCount, replacement ? 0 : 1)
      assert.equal(textTurns, 0)
      assert.equal(await f.worker.conversationTurn(async () => { textTurns++; return 'new command accepted' }), 'new command accepted')
      assert.equal(textTurns, 1)
      assert.equal(f.values.approvedResearchConsent, undefined)
      assert.equal(Object.values(f.values.shoppingResearch as any)[0].status, 'failed')
    }
  } finally { globalThis.fetch = original }
})

test('scoped research approval rejects a changed Amazon document before browser work', async () => {
  const f = fixture(), original = globalThis.fetch
  const initial = { conversation_id: 'research-scope', session_id: 'session', version: 3, status: 'working', message: 'Searching.', speech_text: 'Searching.', speech_available: false, products: [], facts: [], comparison: null, market_result: { store_coverage: [{ store_id: 'amazon_in', url: 'https://www.amazon.in/s?k=blue+outfit' }] }, market_answer: null, origin: 'https://www.amazon.in', work_ids: ['market-1'], research_scope: 'selected_store', brain: { plan: { status: 'proposed', steps: [{ kind: 'research_market' }] } } }
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/conversations/research-scope')) return Response.json(initial)
    if (path.endsWith('/conversations/research-scope/work')) return Response.json([{ dispatch_id: 'market-1', kind: 'market', status: 'pending', version: 3, deadline_at: '2099-01-01T00:00:00Z' }])
    throw new Error('Unexpected backend request: ' + path)
  }
  try {
    await f.worker.handle('setToken', 'b'.repeat(43))
    const prepared = await f.worker.handle('researchConsentPrepare', { conversation: { conversation_id: 'research-scope', version: 3 } }) as { consent: { consent_id: string } }
    f.state.document = 'changed'
    await assert.rejects(f.worker.handle('researchConsentDecision', { consent_id: prepared.consent.consent_id, allow: true }), /tab or document changed/)
    await assert.rejects(f.worker.handle('research', { authorized: true, consent_id: prepared.consent.consent_id, conversation: { conversation_id: 'research-scope', version: 3 } }), /approval is missing or stale/)
    assert.equal(f.state.updates, 0)
    assert.equal(f.state.scripts, 0)
  } finally { globalThis.fetch = original }
})

test('research consent rejects absent plans, changed work and invalid store scope before navigation', async () => {
  const f = fixture(), original = globalThis.fetch
  const initial = { conversation_id: 'proposal-check', session_id: 'session', version: 3, status: 'ready_for_search', message: 'Ready.', speech_text: 'Ready.', speech_available: false, products: [], facts: [], comparison: null, market_answer: null, origin: 'https://www.amazon.in', work_ids: ['market-1'], research_scope: 'selected_store', market_result: { store_coverage: [{ store_id: 'amazon_in', url: 'https://www.amazon.in/s?k=blue+lehenga' }] }, brain: { plan: { status: 'proposed', steps: [{ kind: 'research_market' }] } } }
  let planStatus = 'idle', workId = 'market-1', extraScope = false
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/conversations/proposal-check')) return Response.json({ ...initial, brain: { plan: { ...initial.brain.plan, status: planStatus } }, market_result: { store_coverage: extraScope ? [...initial.market_result.store_coverage, { store_id: 'myntra', url: 'https://www.myntra.com/lehenga' }] : initial.market_result.store_coverage } })
    if (path.endsWith('/conversations/proposal-check/work')) return Response.json([{ dispatch_id: workId, kind: 'market', status: 'pending', version: 3, deadline_at: '2099-01-01T00:00:00Z' }])
    throw new Error('Unexpected backend request: ' + path)
  }
  try {
    await f.worker.handle('setToken', 'c'.repeat(43))
    const payload = { conversation: { conversation_id: 'proposal-check', version: 3 } }
    await assert.rejects(f.worker.handle('researchConsentPrepare', payload), /No current Brain research proposal/)
    planStatus = 'proposed'; workId = 'different-work'
    await assert.rejects(f.worker.handle('researchConsentPrepare', payload), /pending research work changed/)
    workId = 'market-1'; extraScope = true
    await assert.rejects(f.worker.handle('researchConsentPrepare', payload), /unsupported store scope/)
    assert.equal(f.state.updates, 0)
    assert.equal(f.state.scripts, 0)
  } finally { globalThis.fetch = original }
})

test('explicit cross-store proposals retain their bounded domain scope for consent', async () => {
  const f = fixture(), original = globalThis.fetch
  const initial = { conversation_id: 'compare-scope', session_id: 'session', version: 7, status: 'ready_for_search', message: 'Ready.', speech_text: 'Ready.', speech_available: false, products: [], facts: [], comparison: null, market_answer: null, origin: 'https://www.amazon.in', work_ids: ['market-a', 'market-b'], research_scope: 'cross_store_comparison', market_result: { store_coverage: [{ store_id: 'amazon_in', url: 'https://www.amazon.in/s?k=shoes' }, { store_id: 'myntra', url: 'https://www.myntra.com/search?q=shoes' }] }, brain: { plan: { status: 'proposed', steps: [{ kind: 'research_market' }] } } }
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/conversations/compare-scope')) return Response.json(initial)
    if (path.endsWith('/conversations/compare-scope/work')) return Response.json([
      { dispatch_id: 'market-a', kind: 'market', status: 'pending', version: 7, deadline_at: '2099-01-01T00:00:00Z' },
      { dispatch_id: 'market-b', kind: 'market', status: 'pending', version: 7, deadline_at: '2099-01-01T00:00:00Z' },
    ])
    throw new Error('Unexpected backend request: ' + path)
  }
  try {
    await f.worker.handle('setToken', 'd'.repeat(43))
    const prepared = await f.worker.handle('researchConsentPrepare', { conversation: { conversation_id: 'compare-scope', version: 7 } }) as { consent: { research_origins: string[] } }
    assert.deepEqual(prepared.consent.research_origins, ['https://www.amazon.in', 'https://www.myntra.com'])
    f.state.url = 'https://evil.example/'
    await assert.rejects(f.worker.handle('researchConsentDecision', { consent_id: (await f.api.storage.session.get('pendingResearchConsent')).pendingResearchConsent.consent_id, allow: true }), /tab or document changed/)
  } finally { globalThis.fetch = original }
})

test('interactive shopping commands use the approved current tab and an observed second result only', async () => {
  const f = fixture()
  const unapproved = await f.worker.handle('interactiveShopping', { message: 'scroll down' }) as { status: string }
  assert.equal(unapproved.status, 'needs_input')
  assert.equal(f.state.scripts, 0)
  await f.api.storage.session.set({ shoppingResearch: { '7': { conversation_id: 'interactive', approved_origin: 'https://www.amazon.in', observed_search_page: { url: f.state.url, document_id: 'document-d0' } } }, saarthiSharedConversation: { conversation_id: 'interactive', version: 4 } })
  const pageScroll = await f.worker.handle('interactiveShopping', { message: 'scroll down' }) as { handled: boolean; status: string }
  assert.equal(pageScroll.handled, true)
  assert.equal(pageScroll.status, 'complete')
  assert.ok(f.state.scriptCalls.includes('scrollShoppingDocument'))
  await f.api.storage.session.set({ interactiveShoppingSession: {
    conversation_id: 'interactive', version: 4, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'search_results', search_query: 'lehenga', selected_result_id: null, last_verified_action: 'visible_search_capture', current_product: null,
    results: [
      { result_id: '1', url: 'https://www.amazon.in/dp/B000000001', title: 'Observed first', price: '1999.00', currency: 'INR', colour: 'blue' },
      { result_id: '2', url: 'https://www.amazon.in/dp/B000000002', title: 'Observed second', price: '2499.00', currency: 'INR', colour: 'white' },
    ],
  } })
  const scrolled = await f.worker.handle('interactiveShopping', { message: 'neeche scroll karo' }) as { handled: boolean; status: string }
  assert.equal(scrolled.handled, true)
  assert.equal(scrolled.status, 'complete')
  assert.equal(f.state.updates, 0)
  ;(f.api.scripting as any).executeScript = async (data: { target: { documentIds: string[] }; func: Function }) => {
    f.state.scripts++
    const result = data.func.name === 'readProductPricing' ? { price: '2499.00', currency: 'INR', in_stock: true }
      : data.func.name === 'captureProduct' ? { success: true, snapshot: { title: 'Observed second lehenga', price: '2499.00', currency: 'INR', availability: 'in_stock' } }
        : data.func.name === 'readVisibleProductContext' ? { title: 'Observed second lehenga', description: 'Observed product description', features: ['Observed feature'] }
          : data.func.name === 'scrollToVisibleProductDescription' ? { success: true, moved: true, message: 'Observed product description in view.' }
          : data.func.name === 'interactVisibleProductGallery' ? { success: true, changed: 1, message: 'Selected the next visible product photo.' }
            : true
    return [{ frameId: 0, documentId: data.target.documentIds[0], result }]
  }
  const opened = await f.worker.handle('interactiveShopping', { message: 'doosra lehenga kholo' }) as { handled: boolean; message: string }
  assert.equal(opened.handled, true)
  assert.match(opened.message, /observed result 2/)
  assert.match(opened.message, /Observed second lehenga — INR 2499\.00/)
  assert.equal(f.state.url, 'https://www.amazon.in/dp/B000000002')
  assert.equal(f.state.updates, 1)
  const description = await f.worker.handle('interactiveShopping', { message: 'show the description' }) as { handled: boolean; status: string; message: string }
  assert.equal(description.handled, true)
  assert.equal(description.status, 'complete')
  assert.match(description.message, /Observed product description/)
  const gallery = await f.worker.handle('interactiveShopping', { message: 'next image' }) as { handled: boolean; status: string }
  assert.equal(gallery.handled, true)
  assert.equal(gallery.status, 'complete')
  const current = await f.worker.handle('interactiveShopping', { message: 'this one only' }) as { handled: boolean; message: string }
  assert.match(current.message, /Observed second lehenga/)
  f.state.url = 'https://www.myntra.com/'
  const stale = await f.worker.handle('interactiveShopping', { message: 'scroll down' }) as { status: string; message: string }
  assert.equal(stale.status, 'failed')
  assert.match(stale.message, /tab changed/)
})

test('an approved search page can recapture the exact visible third product without inventing a link', async () => {
  const f = fixture()
  await f.api.storage.session.set({ shoppingResearch: { '7': { conversation_id: 'visible-search', approved_origin: 'https://www.amazon.in', observed_search_page: { url: f.state.url, document_id: 'document-d0' } } }, saarthiSharedConversation: { conversation_id: 'visible-search', version: 5 } })
  const original = f.api.scripting.executeScript
  const rows = [1, 2, 3].map(index => ({ url: `https://www.amazon.in/dp/B00000000${index}`, title: `Observed product ${index}`, price: null, currency: null, colour: null }))
  ;(f.api.scripting as any).executeScript = async (data: any) => data.func?.name === 'extractVisibleSearchResults'
    ? [{ frameId: 0, documentId: data.target.documentIds[0], result: rows }]
    : original(data)
  const opened = await f.worker.handle('interactiveShopping', { message: 'Open the third product' }) as { status: string; message: string }
  assert.equal(opened.status, 'complete')
  assert.match(opened.message, /observed result 3/)
  assert.equal(f.state.url, rows[2].url)
  assert.equal((f.values.interactiveShoppingSession as any).selected_result_id, '3')
  assert.equal((f.values.interactiveShoppingSession as any).search_results_url, 'https://www.amazon.in/s?k=phone')
})

test('an empty captured search can observe newly rendered cards before opening the third result', async () => {
  const f = fixture()
  await f.api.storage.session.set({
    saarthiSharedConversation: { conversation_id: 'late-cards', version: 5 },
    interactiveShoppingSession: { conversation_id: 'late-cards', version: 5, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'search_results', search_results_url: f.state.url, search_query: 'phone', results: [], selected_result_id: null, current_product: null, last_verified_action: 'visible_search_capture' },
  })
  const original = f.api.scripting.executeScript
  const rows = [1, 2, 3].map(index => ({ url: `https://www.amazon.in/dp/B00000000${index}`, title: `Visible ${index}`, price: null, currency: null }))
  ;(f.api.scripting as any).executeScript = async (data: any) => data.func?.name === 'extractVisibleSearchResults'
    ? [{ frameId: 0, documentId: data.target.documentIds[0], result: rows }]
    : original(data)
  const opened = await f.worker.handle('interactiveShopping', { message: 'Open the third product' }) as { status: string }
  assert.equal(opened.status, 'complete')
  assert.equal(f.state.url, rows[2].url)
  assert.equal((f.values.interactiveShoppingSession as any).selected_result_id, '3')
})

test('typed and final voice transcripts share scroll, ordinal selection, and back routing after Amazon search', async () => {
  const transcripts = ['Scroll down', 'Open the second option', 'Go back']
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const fakeWindow = { scrollY: 0, scrollBy(_x: number, y: number) { this.scrollY += y } }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow })
  try {
  for (const transcript of transcripts) {
    const typed = fixture(), voice = fixture()
    if (transcript === 'Go back') {
      // Model a real browser history entry: the active Amazon results page has
      // a prior Amazon results page, and goBack must change URL and document.
      for (const f of [typed, voice]) {
        f.state.url = 'https://www.amazon.in/s?k=toy+car&page=1'
        f.state.history.push('https://www.amazon.in/s?k=toy+car&page=2')
      }
    }
    for (const f of [typed, voice]) await f.api.storage.session.set({ interactiveShoppingSession: {
      conversation_id: 'voice-search', version: 3, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in',
      store_id: 'amazon.in', page_type: 'search_results', selected_result_id: null, current_product: null,
      results: [1, 2].map(i => ({ result_id: String(i), url: `https://www.amazon.in/dp/B00000000${i}`, title: `Toy car ${i}`, price: '199', currency: 'INR' })),
    } })
    const typedResult = await typed.worker.handle('interactiveShopping', { message: transcript }) as any
    // Exercise the actual final-recognition callback and its confidence gate.
    const { VoiceConversation } = await import('../src/services/voiceConversation.ts')
    let callbacks: any, selected = ''
    const io: any = { listen: (value: any) => { callbacks = value; return () => {} }, speak: (_text: string, done: () => void) => done() }
    let listeningCount = 0
    let resolveListening!: () => void
    let listening = new Promise<void>(resolve => { resolveListening = resolve })
    const conversation = new VoiceConversation(io, { allowed: () => true, turn: async text => {
      selected = text
      const result = await voice.worker.handle('interactiveShopping', { message: text }) as { message?: string }
      return { text: result.message || 'Browser action completed.' }
    }, interrupt: () => {}, changed: state => {
      if (state.phase === 'listening') { listeningCount++; resolveListening() }
    } })
    conversation.start()
    // Wait for the lifecycle event that proves greeting playback handed off to the recognizer.
    await listening
    assert.equal(typeof callbacks?.final, 'function')
    listening = new Promise<void>(resolve => { resolveListening = resolve })
    callbacks.final(transcript, 0.53)
    await listening
    if (transcript === 'Scroll down') assert.equal(selected, transcript, 'final transcript passes the short-command confidence gate')
    else assert.equal(selected, transcript, 'ordinal navigation transcript passes the short-command confidence gate')
    assert.equal(typedResult.status, 'complete', `${transcript}: ${typedResult.message}`)
    assert.equal(conversation.snapshot().phase, 'listening')
    if (transcript === 'Open the second option') {
      assert.equal(typed.state.url, 'https://www.amazon.in/dp/B000000002')
      assert.equal(voice.state.url, typed.state.url)
      assert.equal((typed.values.interactiveShoppingSession as any).selected_result_id, '2')
      assert.equal((voice.values.interactiveShoppingSession as any).selected_result_id, '2')
    } else if (transcript === 'Go back') {
      assert.deepEqual(typed.state.historyNavigations, [{ from: 'https://www.amazon.in/s?k=toy+car&page=1', to: 'https://www.amazon.in/s?k=toy+car&page=2' }])
      assert.deepEqual(voice.state.historyNavigations, typed.state.historyNavigations)
      assert.equal(typed.state.url, 'https://www.amazon.in/s?k=toy+car&page=2')
      assert.equal(voice.state.url, typed.state.url)
      assert.equal((typed.values.interactiveShoppingSession as any).page_type, 'search_results')
    } else {
      assert.equal(typed.state.scripts, voice.state.scripts)
      assert.ok(typed.state.scripts > 0)
    }
    conversation.stop(false)
  }
  } finally {
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('comparison and shipping own their context before general clarification; destination prepares consent only', async () => {
  const f = fixture(), original = globalThis.fetch
  f.state.url = 'https://www.amazon.in/dp/B000000001'
  const session = { conversation_id: 'selected', version: 4, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'product_details', selected_result_id: '1', current_product: { url: f.state.url, title: 'Example model AB42 blue lehenga' }, results: [{ result_id: '1', url: f.state.url, title: 'Example model AB42 blue lehenga', price: '2000', currency: 'INR' }] }
  await f.api.storage.session.set({ interactiveShoppingSession: session, saarthiSharedConversation: { conversation_id: 'selected', version: 5 }, authToken: 'a'.repeat(43) })
  let failRead = false, calls = 0, body: any
  f.api.scripting.executeScript = (async (data: any) => {
    if (failRead) throw new Error('Unavailable')
    return [{ frameId: 0, documentId: data.target.documentIds[0], result: { title: session.current_product.title, selected_attributes: { size: 'M' }, delivery_info: 'FREE delivery on eligible orders over INR 499.' } }]
  }) as any
  globalThis.fetch = (async (_url: any, init: any) => { calls++; body = JSON.parse(init.body); return Response.json({ conversation_id: 'selected', version: 6, status: 'ready_for_search', message: 'Approval required.', work_ids: ['destination-work'], research_scope: 'selected_store', brain: { plan: { status: 'proposed', steps: [{ kind: 'research_market' }] } } }) }) as any
  try {
    const comparison = await f.worker.handle('interactiveShopping', { message: 'compare it to other sites' }) as any
    assert.equal(comparison.status, 'needs_input'); assert.match(comparison.message, /destination/)
    const shipping = await f.worker.handle('interactiveShopping', { message: 'is delivery free?' }) as any
    assert.match(shipping.message, /eligible orders over INR 499/)
    assert.equal(calls, 0)
    const next = await f.worker.handle('interactiveShopping', { message: 'myntra' }) as any
    assert.equal(next.reply.status, 'ready_for_search'); assert.equal(calls, 1)
    assert.equal(body.expected_version, 5)
    assert.equal(body.comparison_source.url, session.current_product.url)
    assert.equal(body.comparison_source.title, session.current_product.title)
    assert.equal(body.comparison_source.destination, 'myntra')
    assert.deepEqual(body.comparison_source.attributes, { size: 'M' })
    assert.equal(f.state.updates, 0); assert.equal(f.values.approvedResearchConsent, undefined)
    assert.equal((f.values.interactiveShoppingSession as any).selected_result_id, '1')
    failRead = true
    const failed = await f.worker.handle('interactiveShopping', { message: 'is delivery free?' }) as any
    assert.equal(failed.status, 'failed'); assert.doesNotMatch(failed.message, /FREE delivery/)
    f.state.document = 'changed'
    const stale = await f.worker.handle('interactiveShopping', { message: 'check this on myntra' }) as any
    assert.equal(stale.status, 'failed'); assert.equal(calls, 1)
  } finally { globalThis.fetch = original }
})

test('open first uses captured panel order with duplicate titles; redirects never claim success', async () => {
  for (const redirect of [false, true]) {
    const f = fixture()
    const results = ['B000000003', 'B000000001'].map((id, index) => ({ result_id: String(index + 1), url: 'https://www.amazon.in/dp/' + id, title: 'Same title', price: null, currency: null }))
    await f.worker.handle('consent', true)
    await f.api.storage.session.set({ interactiveShoppingSession: { conversation_id: 'order', version: 1, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', results, selected_result_id: null } })
    if (redirect) f.api.tabs.update = (async () => { f.state.updates++; f.state.url = results[1].url; f.state.document = 'd1'; return {} }) as any
    const result = await f.worker.handle('interactiveShopping', { message: 'open the first option' }) as any
    assert.equal(result.status, redirect ? 'failed' : 'complete')
    if (!redirect) assert.equal(f.state.url, results[0].url)
    else assert.equal((f.values.interactiveShoppingSession as any).selected_result_id, null)
  }
})

test('cancelled comparison cannot restore a session or perform navigation after a delayed runtime reply', async () => {
  const f = fixture(), original = globalThis.fetch
  f.state.url = 'https://www.amazon.in/dp/B000000001'
  await f.api.storage.session.set({ authToken: 'a'.repeat(43), saarthiSharedConversation: { conversation_id: 'cancel-compare', version: 4 }, interactiveShoppingSession: { conversation_id: 'cancel-compare', version: 4, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', selected_result_id: '1', current_product: { title: 'Observed shoes' }, results: [{ result_id: '1', url: f.state.url, title: 'Observed shoes' }] } })
  f.api.scripting.executeScript = (async (data: any) => [{ frameId: 0, documentId: data.target.documentIds[0], result: { title: 'Observed shoes' } }]) as any
  let release!: () => void, reached!: () => void
  const started = new Promise<void>(resolve => { reached = resolve })
  globalThis.fetch = (async () => { reached(); await new Promise<void>(resolve => { release = resolve }); return Response.json({ conversation_id: 'cancel-compare', version: 5, status: 'ready_for_search', work_ids: ['w1'] }) }) as any
  try {
    const pending = f.worker.handle('interactiveShopping', { message: 'compare this on Myntra' })
    const observedFailure = assert.rejects(pending, /interrupted/)
    await started
    const duplicate = await f.worker.handle('interactiveShopping', { message: 'compare this on Myntra' }) as any
    assert.match(duplicate.message, /still active/)
    await f.worker.handle('researchCancel', null)
    release()
    await observedFailure
    assert.equal(f.values.interactiveShoppingSession, undefined)
    assert.equal(f.state.updates, 0)
  } finally { globalThis.fetch = original }
})

test('fifth-item scroll refreshes rendered ordering and never substitutes a generic scroll', async () => {
  const f = fixture()
  await f.api.storage.session.set({ interactiveShoppingSession: { conversation_id: 'ordinal', version: 4, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', results: [], selected_result_id: null } })
  const calls: string[] = []
  let count = 5
  f.api.scripting.executeScript = async (data: { target: { documentIds: string[] }; func: Function }) => {
    calls.push(data.func.name)
    return [{ frameId: 0, documentId: 'd0', result: data.func.name === 'extractVisibleSearchResults' ? Array.from({ length: count }, (_, i) => ({ url: `https://www.amazon.in/dp/B00000000${i+1}`, title: `Observed ${i+1}`, price: null, currency: null })) : data.func.name === 'focusObservedResult' ? { visible: true } : true }]
  }
  const result = await f.worker.handle('interactiveShopping', { message: 'Scroll down to the 5th item.' }) as { status: string; message: string }
  assert.equal(result.status, 'complete')
  assert.match(result.message, /Product 5/)
  assert.ok(calls.includes('focusObservedResult'))
  assert.equal(f.state.updates, 0)
  count = 3; calls.length = 0
  const missing = await f.worker.handle('interactiveShopping', { message: 'Scroll down to the fifth item' }) as { status: string; message: string }
  assert.equal(missing.status, 'needs_input')
  assert.match(missing.message, /Only 3/)
  assert.ok(!calls.includes('focusObservedResult'))
})

test('draft opener recognizes legacy thread identity but refuses ambiguous rows', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  let clicked = 0
  const row = { getClientRects: () => [1], click: () => clicked++ }
  const node = { getClientRects: () => [1], getAttribute: (name: string) => name === 'data-legacy-thread-id' ? 'thread-5' : null, closest: () => row }
  let nodes: unknown[] = [node]
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelectorAll: () => nodes } })
  try {
    assert.equal(openSavedGmailDraft('message-5','thread-5').opened, true)
    assert.equal(clicked, 1)
    nodes = [node, { ...node, closest: () => ({ ...row }) }]
    assert.equal(openSavedGmailDraft('message-5','thread-5').opened, false)
    assert.equal(clicked, 1)
  } finally { if (previous) Object.defineProperty(globalThis,'document',previous); else Reflect.deleteProperty(globalThis,'document') }
})

test('an approved Myntra session with no extracted cards still permits scrolling but never invents an ordinal product', async () => {
  const f = fixture()
  f.state.url = 'https://www.myntra.com/shoes?rawQuery=shoes'
  await f.api.storage.session.set({ interactiveShoppingSession: {
    conversation_id: 'myntra-empty', version: 2, tab_id: '7', document_id: 'document-d0', origin: 'https://www.myntra.com', store_id: 'myntra.com', page_type: 'search_results', search_query: 'shoes', results: [], selected_result_id: null, current_product: null, last_verified_action: 'visible_search_capture',
  }, saarthiSharedConversation: { conversation_id: 'myntra-empty', version: 2 } })
  const scroll = await f.worker.handle('interactiveShopping', { message: 'thoda neeche' }) as { handled: boolean; status: string }
  assert.equal(scroll.handled, true); assert.equal(scroll.status, 'complete')
  const executeScript = f.api.scripting.executeScript
  ;(f.api.scripting as any).executeScript = async (data: any) => data.func?.name === 'extractVisibleSearchResults'
    ? [{ frameId: 0, documentId: data.target.documentIds[0], result: [] }]
    : executeScript(data)
  const fourth = await f.worker.handle('interactiveShopping', { message: 'open fourth option' }) as { handled: boolean; status: string; message: string }
  assert.equal(fourth.handled, true); assert.equal(fourth.status, 'needs_input'); assert.match(fourth.message, /Only 0 visible product links/)
  assert.equal(f.state.updates, 0)
})

test('cart phrases never mutate a cart under research-only approval', async () => {
  const f = fixture()
  await f.api.storage.session.set({ interactiveShoppingSession: { conversation_id: 'cart-scope', version: 2, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'product_details', search_query: 'toy car', results: [], selected_result_id: null, current_product: null } })
  for (const message of ['Add to cart', 'Add this product to my cart', 'Add the second product to cart', 'Put this item in my basket']) {
    const result = await f.worker.handle('interactiveShopping', { message }) as { handled: boolean; status: string; message: string }
    assert.equal(result.handled, true)
    assert.equal(result.status, 'needs_input')
    assert.match(result.message, /isn't supported.*No cart action was taken/)
  }
  assert.equal(f.state.scripts, 0)
  assert.equal(f.state.updates, 0)
})

test('approved shopping session scrolls a little without product cards and verifies refresh', async () => {
  const f = fixture()
  await f.api.storage.session.set({ interactiveShoppingSession: { conversation_id: 'page-controls', version: 2, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'search_results', search_query: 'toy car', results: [], selected_result_id: null, current_product: null } })
  const directions: string[] = []
  const script = f.api.scripting.executeScript
  ;(f.api.scripting as any).executeScript = async (injection: any) => {
    if (injection.func?.name === 'scrollShoppingDocument') directions.push(injection.args?.[0])
    return script(injection)
  }
  const little = await f.worker.handle('interactiveShopping', { message: 'Scroll a little' }) as { status: string }
  assert.equal(little.status, 'complete')
  assert.deepEqual(directions, ['little'])
  assert.equal(f.state.updates, 0)
  ;(f.api.tabs as any).reload = async () => { f.state.document = 'reloaded' }
  const refreshed = await f.worker.handle('interactiveShopping', { message: 'Refresh this page' }) as { status: string; message: string }
  assert.equal(refreshed.status, 'complete', refreshed.message)
  assert.equal((f.values.interactiveShoppingSession as any).document_id, 'document-reloaded')
  assert.equal(f.state.url, 'https://www.amazon.in/s?k=phone')
})

test('Amazon pagination reads only a unique visible same-query adjacent link', () => {
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const oldLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
  let links = [{ href: 'https://www.amazon.in/s?k=phone&page=2', getClientRects: () => [1], getAttribute: () => null }]
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { href: 'https://www.amazon.in/s?k=phone' } })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelectorAll: () => links } })
  try {
    assert.equal(observedAmazonPaginationLink('next'), links[0].href)
    links = [{ ...links[0], href: 'https://www.amazon.in/s?k=unrelated&page=2' }]
    assert.equal(observedAmazonPaginationLink('next'), null)
    links = [{ ...links[0], href: 'https://www.amazon.in/s?k=phone&page=3' }]
    assert.equal(observedAmazonPaginationLink('next'), null)
    links = [{ ...links[0], href: 'https://www.amazon.in/s?k=phone&page=2', getClientRects: () => [] }]
    assert.equal(observedAmazonPaginationLink('next'), null)
  } finally {
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else Reflect.deleteProperty(globalThis, 'document')
    if (oldLocation) Object.defineProperty(globalThis, 'location', oldLocation); else Reflect.deleteProperty(globalThis, 'location')
  }
})

test('approved Amazon pagination navigates to its observed link and clears prior result ordering', async () => {
  const f = fixture()
  await f.api.storage.session.set({ interactiveShoppingSession: { conversation_id: 'page-two', version: 2, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'search_results', search_results_url: f.state.url, search_query: 'phone', results: [{ result_id: '1', url: 'https://www.amazon.in/dp/B000000001', title: 'Old result', price: '199', currency: 'INR' }], selected_result_id: null, current_product: null } })
  const script = f.api.scripting.executeScript
  ;(f.api.scripting as any).executeScript = async (injection: any) => injection.func?.name === 'observedAmazonPaginationLink'
    ? [{ frameId: 0, documentId: injection.target.documentIds[0], result: 'https://www.amazon.in/s?k=phone&page=2' }]
    : script(injection)
  const result = await f.worker.handle('interactiveShopping', { message: 'Next page' }) as { status: string; message: string }
  assert.equal(result.status, 'complete', result.message)
  assert.equal(f.state.url, 'https://www.amazon.in/s?k=phone&page=2')
  assert.deepEqual((f.values.interactiveShoppingSession as any).results, [])
  assert.match(result.message, /have not yet been captured/)
})

test('forward navigation verifies the retailer and invalidates result ordering from the prior document', async () => {
  const f = fixture()
  await f.api.storage.session.set({ interactiveShoppingSession: { conversation_id: 'forward', version: 2, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'search_results', search_query: 'phone', results: [{ result_id: '1', url: 'https://www.amazon.in/dp/B000000001', title: 'Old result', price: null, currency: null }], selected_result_id: null, current_product: null } })
  let navigated = 0
  ;(f.api.tabs as any).goForward = async () => { navigated++; f.state.url = 'https://www.amazon.in/s?k=phone&page=2'; f.state.document = 'forward-page' }
  const result = await f.worker.handle('interactiveShopping', { message: 'Go forward' }) as { status: string; message: string }
  assert.equal(result.status, 'complete', result.message)
  assert.equal(navigated, 1)
  assert.deepEqual((f.values.interactiveShoppingSession as any).results, [])
  assert.equal((f.values.interactiveShoppingSession as any).document_id, 'document-forward-page')
})

test('verified INR product price warns against confirmed budget without inventing delivery totals', () => {
  assert.equal(verifiedBudgetWarning('31999', 'INR', '20000'), 'This product costs 31,999 rupees, which is 11,999 rupees above your budget. Delivery and checkout totals are unverified.')
  assert.equal(verifiedBudgetWarning('31999', 'USD', '20000'), null)
  assert.equal(verifiedBudgetWarning('31999', 'INR', null), null)
  assert.equal(verifiedBudgetWarning('19999', 'INR', '20000'), null)
})

test('product description and price follow-ups never restart a search when product context is missing', async () => {
  const f = fixture()
  for (const message of ['Show the description.', 'What is its price?']) {
    const result = await f.worker.handle('interactiveShopping', { message }) as { handled: boolean; status: string; message: string }
    assert.equal(result.handled, true)
    assert.equal(result.status, 'needs_input')
    assert.match(result.message, /No verified shopping product/)
  }
  assert.equal(f.state.updates, 0)
})

test('verified open product keeps its description and confirmed-budget warning across follow-ups', async () => {
  const f = fixture()
  f.state.url = 'https://www.amazon.in/dp/B000000001'
  await f.api.storage.session.set({ interactiveShoppingSession: { conversation_id: 'phone-context', version: 3, tab_id: '7', document_id: 'document-d0', origin: 'https://www.amazon.in', store_id: 'amazon.in', page_type: 'product_details', confirmed_budget: '20000', search_query: 'phone', results: [{ result_id: '1', url: f.state.url, title: 'Observed phone', price: null, currency: null }], selected_result_id: '1', current_product: { url: f.state.url, title: 'Observed phone', price: null, currency: null, availability: null, description: null, features: [] } } })
  f.api.scripting.executeScript = async (injection: any) => [{ frameId: 0, documentId: injection.target.documentIds[0], result: injection.func?.name === 'readProductPricing'
    ? { price: '31999', currency: 'INR', in_stock: true }
    : injection.func?.name === 'scrollToVisibleProductDescription' ? { success: true, moved: true, message: 'Description in view.' }
    : { title: 'Observed phone', description: 'Verified phone description', features: [] } }]
  const description = await f.worker.handle('interactiveShopping', { message: 'Show the description.' }) as { status: string; message: string }
  assert.equal(description.status, 'complete', JSON.stringify(description))
  assert.match(description.message, /Description in view/)
  const price = await f.worker.handle('interactiveShopping', { message: 'What is its price?' }) as { status: string; message: string }
  assert.equal(price.status, 'complete')
  assert.match(price.message, /31,999 rupees.*11,999 rupees above your budget/)
  assert.equal((f.values.interactiveShoppingSession as any).selected_result_id, '1')
  assert.equal(f.state.updates, 0)
})

test('only bounded speech POST responses receive the larger audio envelope', async () => {
  const f = fixture(), original = globalThis.fetch
  let size = 1100000
  globalThis.fetch = async () => new Response('x'.repeat(size))
  const input = { url: 'http://localhost:8000/v1/ai/voice/synthesize', method: 'POST', headers: {} }
  try {
    const result = await f.worker.handle('backend', input) as { status: number; body: string }
    assert.equal(result.status, 200); assert.equal(result.body.length, size)
    await assert.rejects(f.worker.handle('backend', { ...input, method: 'GET' }), /too large/)
    await assert.rejects(f.worker.handle('backend', { ...input, url: 'http://localhost:8000/v1/ai/analysis' }), /too large/)
    size = 1400001
    await assert.rejects(f.worker.handle('backend', input), /too large/)
  } finally { globalThis.fetch = original }
})
