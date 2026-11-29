import { safeConversationUrl } from '../src/utils/browserConversation.ts'
import { extractStructuredOffers, extractOfferCandidates, extractShoppingListings, extractVisibleSearchResults, captureStructuredProduct, captureShoppingBenefits, readProductPricing, readVisibleProductContext, scrollToVisibleProductDescription, interactVisibleProductGallery, highlightObservedLink, filterRenderedReviews, retailerProfile } from '../src/utils/offerExtractor.ts'
import { drainRuntimeNavigation } from '../src/services/navigationOrchestrator.ts'
import type { ClaimedRuntimeWork, RuntimeReply, RuntimeTarget, RuntimeWork } from '../src/types/assistant.ts'
import { captureProduct } from './capture.ts'
import type { ElectronAPI } from '../src/types/electron'

type Command = Parameters<ElectronAPI['conversationNavigation']>[0]
const panelPath = 'extension/sidepanel.html'
export function trustedPanel(sender: chrome.runtime.MessageSender, extensionId: string) {
  // Chrome owns `sender.url`; a web page/content script cannot claim this
  // extension-page URL.  Some Chrome versions include the associated active
  // tab on a Side Panel sender, so do not reject that legitimate metadata.
  return sender.id === extensionId && sender.url === `chrome-extension://${extensionId}/${panelPath}`
}

/**
 * A real, bounded Amazon field interaction.  It is passed to Chrome's
 * isolated-world executor and therefore cannot use extension state or page
 * text beyond the public search control itself.
 */
export function submitAmazonSearchField(query: string) {
  const input = document.querySelector<HTMLInputElement>('#twotabsearchtextbox, input[name="field-keywords"], input[type="search"]')
  if (!input || !input.getClientRects().length || input.disabled || !query || query.length > 300) return { submitted: false, method: 'unavailable' as const }
  input.focus()
  const setter = (typeof HTMLInputElement !== 'undefined' ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set : undefined) || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
  if (setter) setter.call(input, query)
  else input.value = query
  input.dispatchEvent(typeof InputEvent === 'function' ? new InputEvent('input', { bubbles: true, inputType: 'insertText', data: query }) : new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
  const form = input.closest('form')
  const button = form?.querySelector<HTMLElement>('#nav-search-submit-button, input[type="submit"], button[type="submit"]')
  if (button && button.getClientRects().length && !(button as HTMLButtonElement).disabled) {
    button.click()
    return { submitted: true, method: 'control' as const }
  }
  if (form && typeof form.requestSubmit === 'function') {
    form.requestSubmit()
    return { submitted: true, method: 'form' as const }
  }
  return { submitted: false, method: 'unavailable' as const }
}

/** Myntra's public desktop header search; no page text is read or submitted. */
export function submitMyntraSearchField(query: string) {
  const input = document.querySelector<HTMLInputElement>('input.desktop-searchBar, .desktop-searchBar input, input[placeholder*="Search for products"]')
  if (!input || !input.getClientRects().length || input.disabled || !query || query.length > 300) return { submitted: false, method: 'unavailable' as const }
  input.focus()
  const setter = (typeof HTMLInputElement !== 'undefined' ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set : undefined) || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
  if (setter) setter.call(input, query)
  else input.value = query
  input.dispatchEvent(typeof InputEvent === 'function' ? new InputEvent('input', { bubbles: true, inputType: 'insertText', data: query }) : new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
  const control = document.querySelector<HTMLElement>('.desktop-submit, button.desktop-submit, [data-testid="search-submit"]')
  if (control && control.getClientRects().length && !(control as HTMLButtonElement).disabled) {
    control.click()
    return { submitted: true, method: 'control' as const }
  }
  const form = input.closest('form')
  if (form && typeof form.requestSubmit === 'function') {
    form.requestSubmit()
    return { submitted: true, method: 'form' as const }
  }
  return { submitted: false, method: 'unavailable' as const }
}

/**
 * Verifies that a generated search query is appropriate for a retailer search control
 * before visible typing begins. Conversational filler words and out-of-bound strings
 * are rejected to protect user privacy and avoid retailer search degradation.
 */
export function verifyRetailerSearchQuery(query: string): { valid: boolean; reason?: string } {
  if (typeof query !== 'string') return { valid: false, reason: 'Search query must be a string.' }
  const trimmed = query.trim()
  if (!trimmed) return { valid: false, reason: 'The approved search query is empty.' }
  if (trimmed.length > 120) return { valid: false, reason: 'The approved query exceeds the visible typing limit (120 characters).' }
  if (/\b(?:mujhe|mujhko|mujko|mere\s+liye|hume|humko|dikhao|dikhaiye|chahiye|chaiye|(?:lene|lena|kharidna|kharidne)\s+(?:hai|hain|h)|चाहिए|लेने हैं|लेना है)\b/i.test(trimmed)) {
    return { valid: false, reason: 'The approved search query contains conversational filler tokens.' }
  }
  return { valid: true }
}

/**
 * One real DOM step in a retailer search control. The worker deliberately
 * invokes this once per character, rather than sleeping in an injected page
 * function, so cancellation and document checks happen between keystrokes.
 */
export function progressiveSearchFieldStep(selector: string, operation: 'clear' | 'append' | 'submit', character = '') {
  if (typeof selector !== 'string' || selector.length > 500 || !['clear', 'append', 'submit'].includes(operation)) return { ready: false, submitted: false, method: 'unavailable' as const, length: 0 }
  const input = document.querySelector<HTMLInputElement>(selector)
  if (!input || !input.getClientRects().length || input.disabled) return { ready: false, submitted: false, method: 'unavailable' as const, length: 0 }
  const setValue = (value: string, data: string | null) => {
    const setter = (typeof HTMLInputElement !== 'undefined' ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set : undefined) || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
    if (setter) setter.call(input, value)
    else input.value = value
    input.dispatchEvent(typeof InputEvent === 'function' ? new InputEvent('input', { bubbles: true, inputType: data === null ? 'deleteContentBackward' : 'insertText', data }) : new Event('input', { bubbles: true }))
  }
  input.focus()
  if (operation === 'clear') {
    setValue('', null)
    return { ready: true, submitted: false, method: 'none' as const, length: 0 }
  }
  if (operation === 'append') {
    if (Array.from(character).length !== 1) return { ready: false, submitted: false, method: 'unavailable' as const, length: input.value.length }
    setValue(input.value + character, character)
    return { ready: true, submitted: false, method: 'none' as const, length: input.value.length }
  }
  input.dispatchEvent(new Event('change', { bubbles: true }))
  const form = input.closest('form')
  const control = form?.querySelector<HTMLElement>('input[type="submit"], button[type="submit"], #nav-search-submit-button') || document.querySelector<HTMLElement>('.desktop-submit, button.desktop-submit, [data-testid="search-submit"]')
  if (control && control.getClientRects().length && !(control as HTMLButtonElement).disabled) {
    control.click()
    return { ready: true, submitted: true, method: 'control' as const, length: input.value.length }
  }
  if (form && typeof form.requestSubmit === 'function') {
    form.requestSubmit()
    return { ready: true, submitted: true, method: 'form' as const, length: input.value.length }
  }
  return { ready: true, submitted: false, method: 'unavailable' as const, length: input.value.length }
}

/** Reads only the signed-in account affordance after an explicit Gmail command.
 * It never reads message rows, bodies, compose controls, or account credentials. */
export function inspectGmailUiAccount() {
  const values = Array.from(document.querySelectorAll<HTMLElement>('a[aria-label], [data-email]')).slice(0, 24)
    .flatMap((node) => [node.getAttribute('data-email'), node.getAttribute('aria-label')])
    .filter((value): value is string => typeof value === 'string')
  const email = values.map((value) => value.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i)?.[0] || null).find(Boolean) || null
  return { usable: document.readyState === 'complete' && !!document.body, email }
}

/** Inspect only Gmail's semantic compose controls; never inspect/click arbitrary page buttons. */
export function inspectGmailComposeSurface() {
  const visible = (node: Element) => (node as HTMLElement).getClientRects().length > 0
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter((node) => visible(node) && node.querySelector('input[name="subjectbox"], input[placeholder="Subject"]') && node.querySelector('[contenteditable="true"][role="textbox"], [contenteditable="true"][aria-label*="Message"]'))
  const fields = dialogs.map((root) => {
    const subjects = Array.from(root.querySelectorAll<HTMLInputElement>('input[name="subjectbox"], input[placeholder="Subject"]')).filter(visible)
    const bodyEditors = Array.from(root.querySelectorAll<HTMLElement>('[contenteditable="true"][role="textbox"]')).filter((node) => visible(node) && /\bmessage\s*body\b/i.test(node.getAttribute('aria-label') || ''))
    return { root, subjects, bodyEditors }
  }).filter((item) => item.subjects.length === 1 && item.bodyEditors.length === 1)
  const bodyText = fields.length === 1 ? (fields[0].bodyEditors[0].innerText || fields[0].bodyEditors[0].textContent || '').replace(/\r\n?/g, '\n') : ''
  const bodyIsEmpty = /^[\s\u00a0\u200b\ufeff]*$/u.test(bodyText)
  const fresh = fields.length === 1 && !fields[0].subjects[0].value && bodyIsEmpty
  const recipientValues = fields.flatMap(({ root }) => Array.from(root.querySelectorAll<HTMLElement>('input[email], input[data-hovercard-id], [email], [data-hovercard-id]')).map((node) => node.getAttribute('email') || node.getAttribute('data-hovercard-id') || (node as HTMLInputElement).value || ''))
  return { composer_count: fields.length, fresh, recipient_present: recipientValues.some((value) => /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(value)) }
}

/** Temporary, content-free identity probe for the subject-to-body boundary. */
export function inspectGmailComposeTransition(stage: 'before_subject' | 'after_subject', expectedSubject: string, expectedBody: string) {
  type Probe = { root: Element; subject: Element | null; body: Element | null }
  const scope = globalThis as typeof globalThis & { __saarthiGmailComposeProbe?: Probe }
  const visible = (node: Element) => (node as HTMLElement).getClientRects().length > 0
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter((node) => visible(node) && node.querySelector('input[name="subjectbox"], input[placeholder="Subject"]') && node.querySelector('[contenteditable="true"][role="textbox"], [contenteditable="true"][aria-label*="Message"]'))
  const root = dialogs.length === 1 ? dialogs[0] : null
  const subjects = root ? Array.from(root.querySelectorAll<HTMLInputElement>('input[name="subjectbox"], input[placeholder="Subject"]')).filter(visible) : []
  const allBodies = root ? Array.from(root.querySelectorAll<HTMLElement>('[contenteditable="true"][role="textbox"], [contenteditable="true"][aria-label*="Message"]')).filter(visible) : []
  const bodies = allBodies.filter((node) => node.matches('[contenteditable="true"][role="textbox"]') && /\bmessage\s*body\b/i.test(node.getAttribute('aria-label') || ''))
  const subject = subjects.length === 1 ? subjects[0] : null
  const body = bodies.length === 1 ? bodies[0] : null
  const current = root ? { root, subject, body } : null
  const subjectText = subject?.value || ''
  const rawBody = body ? ((body as HTMLElement).innerText || body.textContent || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ') : ''
  const bodyText = /^[\s\u00a0\u200b\ufeff]*$/u.test(rawBody) ? '' : rawBody
  const safeLabelKind = (value: string | null) => !value ? 'absent' : /message\s*body/i.test(value) ? 'message_body' : /subject/i.test(value) ? 'subject' : /write|compose|message/i.test(value) ? 'compose_or_message' : 'other'
  const describeCandidate = (node: HTMLElement) => {
    const role = node.getAttribute('role') || ''
    const editable = node.getAttribute('contenteditable') || ''
    const aria = node.getAttribute('aria-label')
    const placeholder = node.getAttribute('placeholder') || node.getAttribute('data-placeholder')
    let editableAncestorCount = 0
    for (let parent = node.parentElement; parent; parent = parent.parentElement) if (parent.getAttribute('contenteditable') === 'true') editableAncestorCount++
    return {
      tag: node.tagName.toLowerCase(),
      role: ['textbox', 'group', 'presentation', 'dialog'].includes(role) ? role : role ? 'other' : 'absent',
      contenteditable: ['true', 'false', 'plaintext-only'].includes(editable) ? editable : editable ? 'other' : 'absent',
      aria_label_kind: safeLabelKind(aria),
      placeholder_kind: safeLabelKind(placeholder),
      name_attribute_present: node.hasAttribute('name'),
      visible: visible(node),
      connected: node.isConnected,
      active: document.activeElement === node,
      editable_ancestor_count: editableAncestorCount,
      matches_role_textbox_selector: node.matches('[contenteditable="true"][role="textbox"]'),
      matches_message_aria_selector: node.matches('[contenteditable="true"][aria-label*="Message"]'),
    }
  }
  const bodyCandidateDiagnostics = allBodies.map((node) => ({ ...describeCandidate(node), message_body_specific: bodies.includes(node) }))
  const subjectCandidateDiagnostics = subjects.map((node) => ({ ...describeCandidate(node), value_matches_expected: stage === 'after_subject' && node.value === expectedSubject }))
  let original: Probe | undefined
  if (stage === 'before_subject') {
    scope.__saarthiGmailComposeProbe = current || undefined
  } else {
    original = scope.__saarthiGmailComposeProbe
    // Body keystrokes run in later injections and must keep the same verified
    // dialog identity. A new before_subject probe replaces this reference.
    if (!original || !root || original.root !== root || !root.isConnected) delete scope.__saarthiGmailComposeProbe
  }
  const identityCheckFailed = dialogs.length !== 1 ? dialogs.length === 0 ? 'composer_missing' : 'multiple_composers'
    : stage === 'after_subject' && !original ? 'original_composer_reference_unavailable'
    : stage === 'after_subject' && original?.root.isConnected === false ? 'original_composer_disconnected'
      : stage === 'after_subject' && !!original && root !== original.root ? 'composer_reference_changed'
          : subjects.length !== 1 ? 'subject_editor_not_unique'
            : bodies.length !== 1 ? 'body_editor_not_unique'
              : stage === 'after_subject' && subjectText !== expectedSubject ? 'subject_value_mismatch'
                : stage === 'after_subject' && !expectedBody.startsWith(bodyText) ? 'body_not_empty_or_expected_prefix'
                  : 'none'
  return {
    composer_count: dialogs.length,
    subject_editors_found: subjects.length,
    body_editors_found: bodies.length,
    body_candidates_total: allBodies.length,
    subject_matches_expected: stage === 'after_subject' && subjects.length === 1 && subjectText === expectedSubject,
    body_is_empty_or_expected_prefix: stage === 'after_subject' && bodies.length === 1 && expectedBody.startsWith(bodyText),
    original_composer_connected: stage === 'after_subject' ? !!original?.root.isConnected : null,
    original_body_connected: stage === 'after_subject' ? !!original?.body?.isConnected : null,
    original_body_still_candidate: stage === 'after_subject' && original?.body ? bodies.includes(original.body as HTMLElement) : null,
    composer_reference_changed: stage === 'after_subject' && original && root ? original.root !== root : null,
    subject_reference_changed: stage === 'after_subject' && original?.subject && subject ? original.subject !== subject : null,
    body_reference_changed: stage === 'after_subject' && original?.body && bodies.length === 1 ? original.body !== bodies[0] : null,
    original_reference_available: stage === 'after_subject' ? !!original : null,
    subject_candidates: subjectCandidateDiagnostics,
    body_candidates: bodyCandidateDiagnostics,
    identity_check_failed: identityCheckFailed,
  }
}

export function readGmailComposeFields() {
  const visible = (node: Element) => (node as HTMLElement).getClientRects().length > 0
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter((node) => visible(node) && node.querySelector('input[name="subjectbox"], input[placeholder="Subject"]') && node.querySelector('[contenteditable="true"][role="textbox"], [contenteditable="true"][aria-label*="Message"]'))
  if (dialogs.length !== 1) return { readable: false, subject: '', body: '', recipient: '' }
  const root = dialogs[0]
  const subjects = Array.from(root.querySelectorAll<HTMLInputElement>('input[name="subjectbox"], input[placeholder="Subject"]')).filter(visible)
  const bodies = Array.from(root.querySelectorAll<HTMLElement>('[contenteditable="true"][role="textbox"]')).filter(node => visible(node) && /\bmessage\s*body\b/i.test(node.getAttribute('aria-label') || ''))
  const recipients = Array.from(root.querySelectorAll<HTMLInputElement>('input[name="to"], input[aria-label^="To"]')).filter(visible)
  if (subjects.length !== 1 || bodies.length !== 1 || recipients.length > 1) return { readable: false, subject: '', body: '', recipient: '' }
  const rawBody = (bodies[0].innerText || bodies[0].textContent || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
  const body = /^[\s\u00a0\u200b\ufeff]*$/u.test(rawBody) ? '' : rawBody
  return { readable: true, subject: subjects[0].value, body, recipient: recipients.map(node => node.value).join('') }
}

/** Read-only check after an acknowledged body insertion while Gmail renders.
 * A failed check never repeats the keystroke or changes a composer. */
export function verifyGmailComposePrefix(expectedSubject: string, expectedBody: string) {
  const visible = (node: Element) => (node as HTMLElement).getClientRects().length > 0
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter(visible)
    .filter(node => node.querySelector('input[name="subjectbox"], input[placeholder="Subject"]'))
  if (dialogs.length !== 1) return { verified: false }
  const root = dialogs[0]
  const probe = (globalThis as typeof globalThis & { __saarthiGmailComposeProbe?: { root: Element } }).__saarthiGmailComposeProbe
  if (!probe || probe.root !== root || !root.isConnected) return { verified: false }
  const subjects = Array.from(root.querySelectorAll<HTMLInputElement>('input[name="subjectbox"], input[placeholder="Subject"]')).filter(visible)
  const bodies = Array.from(root.querySelectorAll<HTMLElement>('[contenteditable="true"][role="textbox"]')).filter(node => visible(node) && /\bmessage\s*body\b/i.test(node.getAttribute('aria-label') || ''))
  if (subjects.length !== 1 || subjects[0].value !== expectedSubject || bodies.length !== 1) return { verified: false }
  const canonical = (value: string) => value.replace(/\r\n?/g, '\n').replace(/[\u00a0\u202f]/g, ' ').replace(/[\u200b\ufeff]/g, '')
  const rendered = canonical(bodies[0].innerText || '')
  const source = canonical(bodies[0].textContent || '')
  return { verified: rendered === expectedBody || (!rendered && source === expectedBody) || (source === expectedBody && rendered.replace(/\s/gu, '') === expectedBody.replace(/\s/gu, '')) }
}

/** Click only Gmail's unique, visible Compose control after verifying no composer is open. */
export function clickGmailComposeButton() {
  if (Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).some((node) => node.getClientRects().length > 0 && node.querySelector('[contenteditable="true"][role="textbox"], [contenteditable="true"][aria-label*="Message"]'))) return { clicked: false, reason: 'composer_already_open' as const }
  const candidates = Array.from(document.querySelectorAll<HTMLElement>('button[gh="cm"], [role="button"][gh="cm"], button[aria-label="Compose"], [role="button"][data-tooltip="Compose"]'))
    .filter((node) => node.getClientRects().length > 0 && !(node as HTMLButtonElement).disabled)
  if (candidates.length !== 1) return { clicked: false, reason: 'compose_control_not_unique' as const }
  candidates[0].click()
  return { clicked: true, reason: 'clicked_compose' as const }
}

/** Enter exactly one character into a uniquely scoped live Gmail composer field. */
export function typeGmailComposeCharacter(field: 'subject' | 'body' | 'recipient', expectedPrefix: string, character: string, expectedSubject?: string) {
  if (!['subject', 'body', 'recipient'].includes(field) || Array.from(character).length !== 1 || expectedPrefix.length > 4000) return { ok: false, reason: 'invalid_step' as const }
  const visible = (node: Element) => (node as HTMLElement).getClientRects().length > 0
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter((node) => visible(node) && node.querySelector('input[name="subjectbox"], input[placeholder="Subject"]') && node.querySelector('[contenteditable="true"][role="textbox"], [contenteditable="true"][aria-label*="Message"]'))
  if (dialogs.length !== 1) return { ok: false, reason: 'composer_not_unique' as const }
  const root = dialogs[0]
  if (field === 'subject') {
    const input = root.querySelector<HTMLInputElement>('input[name="subjectbox"], input[placeholder="Subject"]')
    if (!input || input.value !== expectedPrefix || !input.getClientRects().length) return { ok: false, reason: 'subject_changed' as const }
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!setter) return { ok: false, reason: 'subject_input_unsupported' as const }
    setter.call(input, input.value + character)
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: character }))
    return { ok: input.value === expectedPrefix + character, reason: 'typed' as const }
  }
  if (field === 'recipient') {
    const inputs = Array.from(root.querySelectorAll<HTMLInputElement>('input[name="to"], input[aria-label^="To"]')).filter((node) => node.getClientRects().length > 0)
    if (inputs.length !== 1 || inputs[0].value !== expectedPrefix) return { ok: false, reason: 'recipient_changed' as const }
    inputs[0].focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!setter) return { ok: false, reason: 'recipient_input_unsupported' as const }
    setter.call(inputs[0], inputs[0].value + character)
    inputs[0].dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: character }))
    return { ok: inputs[0].value === expectedPrefix + character, reason: 'typed' as const }
  }
  const editors = Array.from(root.querySelectorAll<HTMLElement>('[contenteditable="true"][role="textbox"]')).filter((node) => visible(node) && /\bmessage\s*body\b/i.test(node.getAttribute('aria-label') || ''))
  if (editors.length !== 1) return { ok: false, reason: 'body_editor_not_unique' as const }
  const verifiedRoot = (globalThis as typeof globalThis & { __saarthiGmailComposeProbe?: { root: Element } }).__saarthiGmailComposeProbe?.root
  const sameComposer = () => root.isConnected && (expectedSubject === undefined || verifiedRoot === root && root.querySelector<HTMLInputElement>('input[name="subjectbox"], input[placeholder="Subject"]')?.value === expectedSubject)
  if (!sameComposer()) return { ok: false, reason: 'composer_changed' as const }
  const editor = editors[0]
  // Chrome uses NBSP to render a just-entered/trailing space. It is not a
  // different message. Do not trim/collapse other whitespace or user edits.
  const readBody = (node: HTMLElement, expected: string) => {
    const canonical = (value: string) => value.replace(/\r\n?/g, '\n').replace(/[\u00a0\u202f]/g, ' ').replace(/[\u200b\ufeff]/g, '')
    const rendered = canonical(node.innerText || '')
    const source = canonical(node.textContent || '')
    if (rendered === expected || (!rendered && source === expected)) return expected
    if (source === expected && rendered.replace(/\s/gu, '') === expected.replace(/\s/gu, '')) return expected
    const raw = rendered || source
    if (!expected && /^[\s]*$/u.test(raw)) return ''
    // insertLineBreak may leave a terminal caret-placeholder BR. Accept only
    // that one extra rendered newline, never arbitrary extra content.
    return expected.endsWith('\n') && raw === expected + '\n' && node.lastElementChild?.tagName === 'BR' ? expected : raw
  }
  const current = readBody(editor, expectedPrefix)
  if (current !== expectedPrefix) return { ok: false, reason: 'body_changed' as const, diagnostic: { expected_length: expectedPrefix.length, observed_length: current.length, editor_connected: editor.isConnected, body_editor_count: editors.length } }
  editor.focus()
  if (document.activeElement !== editor) return { ok: false, reason: 'body_editor_focus_not_verified' as const }
  const selection = document.getSelection()
  const range = document.createRange()
  range.selectNodeContents(editor)
  range.collapse(false)
  const rendered = (editor.innerText || editor.textContent || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
  if (expectedPrefix.endsWith('\n') && rendered === expectedPrefix + '\n' && editor.lastElementChild?.tagName === 'BR') {
    // The terminal BR is a caret placeholder, not a second requested newline.
    // Appending after it would introduce a blank line on the next character.
    range.setStartBefore(editor.lastElementChild)
    range.collapse(true)
  }
  selection?.removeAllRanges(); selection?.addRange(range)
  const command = character === '\n' ? 'insertLineBreak' : 'insertText'
  if (!document.execCommand(command, false, character === '\n' ? undefined : character)) return { ok: false, reason: 'body_input_unsupported' as const }
  const liveEditors = Array.from(root.querySelectorAll<HTMLElement>('[contenteditable="true"][role="textbox"]')).filter(node => visible(node) && /\bmessage\s*body\b/i.test(node.getAttribute('aria-label') || ''))
  if (!sameComposer()) return { ok: false, reason: 'composer_changed' as const }
  if (liveEditors.length !== 1) return { ok: false, reason: 'body_editor_not_unique' as const }
  const after = readBody(liveEditors[0], expectedPrefix + character)
  if (after === expectedPrefix + character) return { ok: true, reason: 'typed' as const }
  return { ok: false, reason: 'body_verification_failed' as const, diagnostic: {
    prefix_length: expectedPrefix.length, expected_length: (expectedPrefix + character).length,
    observed_length: after.length, input_kind: character === '\n' ? 'line_break' : character === ' ' ? 'space' : 'text',
    editor_replaced: liveEditors[0] !== editor, original_editor_connected: editor.isConnected,
    observed_line_breaks: (after.match(/\n/g) || []).length,
  } }
}

export function commitGmailRecipient() {
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter((node) => node.getClientRects().length > 0 && node.querySelector('input[name="subjectbox"], input[placeholder="Subject"]') && node.querySelector('[contenteditable="true"][role="textbox"][aria-label*="Message Body" i]'))
  if (dialogs.length !== 1) return { committed: false }
  const inputs = Array.from(dialogs[0].querySelectorAll<HTMLInputElement>('input[name="to"], input[aria-label^="To"]')).filter((node) => node.getClientRects().length > 0)
  if (inputs.length !== 1) return { committed: false }
  inputs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  inputs[0].dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }))
  return { committed: true }
}

/** Reads only visible Gmail title/heading affordances, never message bodies. */
export function inspectGmailThreadEvidence(expectedSubject: string | null) {
  const expected = (expectedSubject || '').trim().toLocaleLowerCase()
  const headings = Array.from(document.querySelectorAll<HTMLElement>('[role="main"] h1, [role="main"] h2, [role="main"] [role="heading"]')).slice(0, 12)
    .map((node) => (node.innerText || node.textContent || '').trim())
  const subjectVisible = expected.length >= 3 && [document.title || '', ...headings].some((value) => value.toLocaleLowerCase().includes(expected))
  return { usable: document.readyState === 'complete' && !!document.body, subject_visible: subjectVisible }
}

/** Verifies an explicitly saved draft only after navigating to its Gmail UI. */
export function inspectGmailComposer(expectedBody: string, expectedRecipient: string | null, expectedSubject: string) {
  const normalize = (value: string) => value.replace(/\s+/g, ' ').trim()
  const expected = normalize(expectedBody)
  const roots = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter((node) => node.getClientRects().length > 0)
  const matchingRoots = roots.length === 1 ? roots.map((root) => ({ root, editors: Array.from(root.querySelectorAll<HTMLElement>('[contenteditable="true"][role="textbox"]')).filter((node) => node.getClientRects().length > 0 && /\bmessage\s*body\b/i.test(node.getAttribute('aria-label') || '')) })).filter((item) => item.editors.length === 1) : []
  const visibleEditors = matchingRoots.length === 1 ? matchingRoots[0].editors : []
  const bodyVisible = visibleEditors.length === 1 && normalize(visibleEditors[0].innerText || visibleEditors[0].textContent || '') === expected
  const composerRoot = matchingRoots.length === 1 ? matchingRoots[0].root : null
  const recipientScope: Document | HTMLElement = composerRoot || document
  const recipientValues = Array.from(recipientScope.querySelectorAll<HTMLElement>('input[email], input[data-hovercard-id], [email], [data-hovercard-id], [aria-label^="To"]')).slice(0, 32)
    .flatMap((node) => [node.getAttribute('email'), node.getAttribute('data-hovercard-id'), node.getAttribute('aria-label'), (node as HTMLInputElement).value, node.innerText || node.textContent])
    .filter((value): value is string => typeof value === 'string')
  const recipientVisible = expectedRecipient
    ? recipientValues.some((value) => (value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig) || []).some(address => address.toLocaleLowerCase() === expectedRecipient.toLocaleLowerCase()))
    : !!composerRoot && !recipientValues.some((value) => /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(value))
  const subjectValues = Array.from(composerRoot?.querySelectorAll<HTMLInputElement>('input[name="subjectbox"], input[placeholder="Subject"]') || []).slice(0, 8)
    .filter((node) => node.getClientRects().length > 0).map((node) => node.value || '')
  const replySubject = normalize(expectedSubject).replace(/^re:\s*/i, '').toLocaleLowerCase()
  const threadAffordances = [document.title || '', ...Array.from(document.querySelectorAll<HTMLElement>('[role="main"] h1, [role="main"] h2, [role="main"] [role="heading"]')).slice(0, 12).map((node) => node.innerText || node.textContent || '')]
  const subjectVisible = subjectValues.some((value) => normalize(value).toLocaleLowerCase() === normalize(expectedSubject).toLocaleLowerCase()) || (replySubject.length >= 3 && threadAffordances.some((value) => normalize(value).toLocaleLowerCase().includes(replySubject)))
  return { usable: document.readyState === 'complete' && !!document.body, composer_visible: visibleEditors.length === 1, body_visible: bodyVisible, recipient_visible: recipientVisible, subject_visible: subjectVisible }
}

/** Opens only a visible Drafts-list item whose Gmail provider identity matches
 * the API draft's message or thread identity. It never opens New Message. */
export function openSavedGmailDraft(draftMessageId: string, threadId: string | null) {
  const visible = (node: HTMLElement) => node.getClientRects().length > 0
  const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-legacy-message-id], [data-message-id], [data-legacy-thread-id], [data-thread-id]')).slice(0, 250)
  const matches = nodes.filter((node) => visible(node) && [node.getAttribute('data-legacy-message-id'), node.getAttribute('data-message-id')].some((value) => value === draftMessageId))
  const candidates = matches.length ? matches : threadId ? nodes.filter(node => visible(node) && [node.getAttribute('data-legacy-thread-id'), node.getAttribute('data-thread-id')].some(value => value === threadId)) : []
  const targets = Array.from(new Set(candidates.map((node) => node.closest<HTMLElement>('tr, [role="row"], [role="link"], [role="button"]') || node).filter(visible)))
  if (targets.length !== 1) return { opened: false, candidate_count: targets.length }
  targets[0].click()
  return { opened: true, candidate_count: 1 }
}

export function scrollGmailView() {
  window.scrollBy({ top: Math.max(240, Math.floor(window.innerHeight * 0.7)), behavior: 'smooth' })
  return { scrolled: true }
}

/** Runs in the approved retailer document, never in the Side Panel. */
export function scrollShoppingDocument(direction: 'down' | 'up' | 'top' | 'bottom' | 'little') {
  const candidates = [document.scrollingElement, document.documentElement, document.body,
    ...Array.from(document.querySelectorAll<HTMLElement>('main, [role="main"], [class*="scroll"]')).slice(0, 20)]
    .filter((node): node is HTMLElement => !!node && node.scrollHeight > node.clientHeight + 2 && (node === document.scrollingElement || node.getClientRects().length > 0))
  for (const node of candidates) {
    const before = node.scrollTop
    const max = Math.max(0, node.scrollHeight - node.clientHeight)
    const next = direction === 'top' ? 0 : direction === 'bottom' ? max : Math.max(0, Math.min(max, before + (direction === 'little' ? 240 : direction === 'down' ? 600 : -600)))
    if (next === before) continue
    node.scrollTop = next
    if (Math.abs(node.scrollTop - before) > 1) return { moved: true, edge: false }
  }
  return { moved: false, edge: true }
}

/** Resolve one previously observed product link; never scroll by an ordinal pixel guess. */
export function focusObservedResult(url: string) {
  const expected = new URL(url)
  if (expected.origin !== location.origin) return { visible: false }
  const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).slice(0, 1000)
  const anchor = anchors.find(node => {
    try { const actual = new URL(node.href, location.href); return actual.origin === expected.origin && actual.pathname === expected.pathname && node.getClientRects().length > 0 } catch { return false }
  })
  if (!anchor) return { visible: false }
  const target = anchor.closest<HTMLElement>('[data-component-type="s-search-result"], .product-base') || anchor
  target.scrollIntoView({ block: 'center', behavior: 'instant' })
  const rect = target.getBoundingClientRect()
  const visible = rect.top < window.innerHeight && rect.bottom > 0 && rect.width > 0
  if (visible) { const previous = target.style.outline; target.style.outline = '3px solid #22d3ee'; setTimeout(() => { target.style.outline = previous }, 1600) }
  return { visible }
}

/** Read one visible Amazon pagination link; never construct a page URL. */
export function observedAmazonPaginationLink(direction: 'next' | 'previous') {
  const current = new URL(location.href)
  if (!['amazon.in', 'www.amazon.in'].includes(current.hostname) || current.pathname !== '/s' || !current.searchParams.get('k')) return null
  const currentPage = Number(current.searchParams.get('page') || '1')
  if (!Number.isSafeInteger(currentPage) || currentPage < 1) return null
  const selector = direction === 'next' ? 'a.s-pagination-next' : 'a.s-pagination-previous'
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>(selector)).filter(node => node.getClientRects().length > 0 && node.getAttribute('aria-disabled') !== 'true')
  if (links.length !== 1) return null
  try {
    const target = new URL(links[0].href, current.href)
    const page = Number(target.searchParams.get('page') || '1')
    return target.origin === current.origin && target.pathname === '/s' && target.searchParams.get('k') === current.searchParams.get('k') && page === currentPage + (direction === 'next' ? 1 : -1) ? target.href : null
  } catch { return null }
}

/** Compare only an observed INR item price with a confirmed INR budget. */
export function verifiedBudgetWarning(price: string | null, currency: string | null, confirmedBudget: string | null | undefined) {
  if (currency !== 'INR' || !price || !confirmedBudget || !/^\d{1,12}(?:\.\d{1,2})?$/.test(price) || !/^\d{1,12}(?:\.\d{1,2})?$/.test(confirmedBudget)) return null
  const paise = (value: string) => { const [rupees, fraction = ''] = value.split('.'); return Number(rupees) * 100 + Number(fraction.padEnd(2, '0')) }
  const observed = paise(price), budget = paise(confirmedBudget)
  if (!Number.isSafeInteger(observed) || !Number.isSafeInteger(budget) || observed <= budget) return null
  const format = (value: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(value / 100)
  return `This product costs ${format(observed)} rupees, which is ${format(observed - budget)} rupees above your budget. Delivery and checkout totals are unverified.`
}

type GmailBrowserItem = { message_id: string; thread_id: string; subject?: string | null }
type GmailVerifiedDraft = { draft_id: string; draft_message_id: string; thread_id: string | null; recipient: string | null; subject: string; body: string }
type GmailActiveComposer = { compose_id: string; recipient_name: string | null; subject: string; body: string; recipient: string | null; phase: 'typing' | 'verified' }
type GmailBrowserSession = { tab_id: number; document_id: string; connected_email: string; items: GmailBrowserItem[]; selected_thread_id: string | null; last_verified_draft?: GmailVerifiedDraft; active_composer?: GmailActiveComposer }
const GMAIL_BROWSER_SESSION_KEY = 'gmailBrowserSession'
const GMAIL_ORIGIN = 'https://mail.google.com'

/** All browser and credential effects stay in this trusted extension context. */
export function createExtensionController(api: typeof chrome) {
  const jobs = new Map<string, { fingerprint: string; result: Promise<{ success: boolean; message: string }> }>()
  const epochs = new Map<number, number>()
  let activeExecution = false
  let researchEpoch = 0
  let researchActive = false
  let runtimeLaneBusy = false
  async function conversationTurn<T>(operation: () => Promise<T>): Promise<T> {
    if (runtimeLaneBusy) throw new Error('Browser research or a conversation turn is still running. Wait for its result or use End session.')
    runtimeLaneBusy = true
    try { return await operation() } finally { runtimeLaneBusy = false }
  }
  let interactiveActive = false
  const activeTypingTabs = new Map<number, number>()
  let gmailComposeEpoch = 0
  let gmailComposeActive = false
  // Keep browser progress observable without logging page text, user input,
  // authorization material, or receipt bodies.
  const researchLog = (stage: string, details: Record<string, string | number> = {}) =>
    console.info('[Saarthi research]', { stage, ...details })
  const storageReady = api.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  async function context(requireFocus = true) {
    const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true })
    if (!tab?.id || !tab.url) throw new Error('Open an active browser tab.')
    const win = await api.windows.get(tab.windowId)
    if (requireFocus && !win.focused) throw new Error('Bring the browser window to the foreground.')
    // `ReturnType` on Chrome's callback overload resolves to `void`; retain the
    // promise overload's real shape explicitly for the internal-page fallback.
    let frame: chrome.webNavigation.GetFrameResultDetails | null = null
    try { frame = await api.webNavigation.getFrame({ tabId: tab.id, frameId: 0 }) } catch { /* Chrome internal pages have no webNavigation frame. */ }
    // New Tab can be a Chrome-internal document. It is never scripted or read;
    // this stable placeholder merely lets an explicit consent navigation replace
    // it with the selected HTTPS store.
    const documentId = frame?.documentId ? `document-${frame.documentId}` : /^chrome:\/\//i.test(tab.url) ? `document-internal-${tab.id}` : null
    if (!documentId) throw new Error('The browser document is unavailable.')
    return { tabId: String(tab.id), url: tab.url, target: { tab_id: tab.id, document_id: documentId, active: !!tab.active, window_focused: !!win.focused } }
  }
  async function runInDocument<T, A extends unknown[]>(before: Awaited<ReturnType<typeof context>>, func: (...args: A) => T, args: A = [] as unknown as A) {
    const results = await api.scripting.executeScript({ target: { tabId: before.target.tab_id, documentIds: [before.target.document_id.slice(9)] }, world: 'ISOLATED', func, args })
    const result = results.find((item) => item.documentId === before.target.document_id.slice(9) && item.frameId === 0)
    if (!result) throw new Error('Page reading failed. Check its permissions and document.')
    const after = await context()
    if (after.tabId !== before.tabId || after.url !== before.url || after.target.document_id !== before.target.document_id) throw new Error('The source tab or document changed.')
    return result.result
  }
  async function progressiveVisibleSearch(
    before: Awaited<ReturnType<typeof context>>,
    query: string,
    selector: string,
    consentId: string,
    epoch: number,
    stage: (detail: string) => void,
  ) {
    const characters = Array.from(query)
    if (!characters.length || characters.length > 120) return { attempted: false, typed: false, submitted: false, method: 'unavailable' as const, message: 'The approved query exceeds the visible typing limit; search-field typing was not attempted.' }
    const tabId = before.target.tab_id
    if (activeTypingTabs.has(tabId)) throw new Error('A visible search typing job is already active for this tab.')
    const typingId = (activeTypingTabs.get(tabId) || 0) + 1
    activeTypingTabs.set(tabId, typingId)
    const check = async () => {
      if (!researchActive || researchEpoch !== epoch || activeTypingTabs.get(tabId) !== typingId) throw new Error('Visible search typing was cancelled before completion.')
      const approved = (await api.storage.session.get('approvedResearchConsent')).approvedResearchConsent as ResearchConsent | undefined
      if (!approved || approved.consent_id !== consentId) throw new Error('Visible search typing was cancelled because research approval is no longer active.')
      const current = await context()
      if (current.tabId !== before.tabId || current.url !== before.url || current.target.document_id !== before.target.document_id) throw new Error('The source tab or document changed during visible search typing.')
    }
    const step = async (operation: 'clear' | 'append' | 'submit', character = '') => {
      const results = await api.scripting.executeScript({ target: { tabId, documentIds: [before.target.document_id.slice(9)] }, world: 'ISOLATED', func: progressiveSearchFieldStep, args: [selector, operation, character] })
      return results.find((item) => item.documentId === before.target.document_id.slice(9) && item.frameId === 0)?.result as { ready?: boolean; submitted?: boolean; method?: 'control' | 'form' | 'none' | 'unavailable'; length?: number } | undefined
    }
    try {
      await check()
      const cleared = await step('clear')
      if (!cleared?.ready) return { attempted: false, typed: false, submitted: false, method: 'unavailable' as const, message: 'The visible retailer search field is unavailable.' }
      for (const character of characters) {
        // 65 ms is visibly progressive without turning ordinary queries into
        // a long animation (the 120-character safety bound remains finite).
        await new Promise((resolve) => setTimeout(resolve, 65))
        await check()
        const appended = await step('append', character)
        if (!appended?.ready) throw new Error('The visible retailer search field changed during typing.')
      }
      await check()
      stage(`Visible typing completed in the retailer search field (${characters.length} characters).`)
      const submitted = await step('submit')
      if (!submitted?.submitted) return { attempted: true, typed: true, submitted: false, method: 'unavailable' as const, message: 'Visible typing completed, but the retailer search control was unavailable for submission.' }
      stage(`Submitted the retailer search through its ${submitted.method === 'control' ? 'visible search control' : 'search form'}.`)
      return { attempted: true, typed: true, submitted: true, method: submitted.method, message: 'Visible search typing and submission completed.' }
    } finally {
      if (activeTypingTabs.get(tabId) === typingId) activeTypingTabs.delete(tabId)
    }
  }
  async function submitApprovedAmazonSearch(before: Awaited<ReturnType<typeof context>>, destination: string, consentId: string, epoch: number, stage: (detail: string) => void) {
    const expected = new URL(destination)
    const current = new URL(before.url)
    const query = expected.searchParams.get('k')
    if (!query || !['amazon.in', 'www.amazon.in'].includes(current.hostname) || expected.origin !== current.origin || expected.pathname !== '/s') return { attempted: false, success: false, message: 'Amazon search-field interaction is not applicable.' }
    const verification = verifyRetailerSearchQuery(query)
    if (!verification.valid) return { attempted: false, success: false, message: verification.reason || 'Amazon search query verification failed.' }
    const typed = await progressiveVisibleSearch(before, query, '#twotabsearchtextbox, input[name="field-keywords"], input[type="search"]', consentId, epoch, stage)
    if (!typed.attempted || !typed.submitted) return { attempted: typed.attempted, success: false, message: typed.message }
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) {
      const after = await context()
      if (after.tabId !== before.tabId) return { attempted: true, success: false, message: 'The active browser tab changed during the Amazon search.' }
      const tab = await api.tabs.get(before.target.tab_id)
      if (tab.status === 'complete' && after.target.document_id !== before.target.document_id) {
        const actual = new URL(after.url)
        if (actual.origin === expected.origin && actual.pathname === expected.pathname && actual.searchParams.get('k') === query) { stage('Amazon search-results page loaded and matched the approved query.'); return { attempted: true, success: true, message: 'Visible Amazon typing, submission, and search-results verification completed.' } }
        return { attempted: true, success: false, message: 'Amazon search navigation did not match the approved query.' }
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return { attempted: true, success: false, message: 'Amazon search submission timed out; its outcome is unconfirmed.' }
  }
  async function submitApprovedMyntraSearch(before: Awaited<ReturnType<typeof context>>, destination: string, consentId: string, epoch: number, stage: (detail: string) => void) {
    const expected = new URL(destination)
    const current = new URL(before.url)
    const query = expected.searchParams.get('rawQuery') || decodeURIComponent(expected.pathname.replace(/^\/+|\/+$/g, '')).replace(/-/g, ' ')
    if (!query || !['myntra.com', 'www.myntra.com'].includes(current.hostname) || expected.origin !== current.origin) return { attempted: false, success: false, message: 'Myntra search-field interaction is not applicable.' }
    const verification = verifyRetailerSearchQuery(query)
    if (!verification.valid) return { attempted: false, success: false, message: verification.reason || 'Myntra search query verification failed.' }
    const typed = await progressiveVisibleSearch(before, query, 'input.desktop-searchBar, .desktop-searchBar input, input[placeholder*="Search for products"]', consentId, epoch, stage)
    if (!typed.attempted || !typed.submitted) return { attempted: typed.attempted, success: false, message: typed.message }
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) {
      const after = await context()
      if (after.tabId !== before.tabId) return { attempted: true, success: false, message: 'The active browser tab changed during the Myntra search.' }
      const tab = await api.tabs.get(before.target.tab_id)
      if (tab.status === 'complete' && after.target.document_id !== before.target.document_id) {
        const actual = new URL(after.url)
        const observedQuery = actual.searchParams.get('rawQuery') || decodeURIComponent(actual.pathname.replace(/^\/+|\/+$/g, '')).replace(/-/g, ' ')
        if (actual.origin === expected.origin && retailerProfile(actual.href)?.search === true && observedQuery.toLowerCase().includes(query.toLowerCase())) { stage('Myntra search-results page loaded and matched the approved query.'); return { attempted: true, success: true, message: 'Visible Myntra typing, submission, and search-results verification completed.' } }
        return { attempted: true, success: false, message: 'Myntra search navigation did not match the approved query.' }
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return { attempted: true, success: false, message: 'Myntra search submission timed out; its outcome is unconfirmed.' }
  }
  async function execute(data: Command) {
    const before = await context(data.kind !== 'stop')
    if (before.tabId !== data.tabId || data.kind !== 'stop' && (before.url !== data.expectedUrl || data.expectedDocumentId && before.target.document_id !== data.expectedDocumentId)) throw new Error('The source tab or document changed.')
    const tabId = before.target.tab_id, epoch = epochs.get(tabId) || 0
    if (data.kind === 'stop') {
      epochs.set(tabId, epoch + 1)
      await api.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func: () => window.stop() })
      return { success: true, message: 'Browser loading stopped; remaining steps are cancelled.' }
    }
    if (data.kind === 'switch') {
      const target = Number(data.targetTabId)
      if (!Number.isSafeInteger(target)) throw new Error('That browser tab is not available.')
      const tab = await api.tabs.get(target)
      if (tab.windowId !== (await api.tabs.get(tabId)).windowId) throw new Error('That browser tab is not available in this window.')
      const current = await context()
      if (current.tabId !== before.tabId || current.url !== before.url || current.target.document_id !== before.target.document_id || (epochs.get(tabId) || 0) !== epoch) throw new Error('The source changed or work stopped before switching tabs.')
      await api.tabs.update(target, { active: true })
      const after = await context()
      return { success: after.tabId === String(target), message: after.tabId === String(target) ? 'Active tab changed and verified.' : 'The requested tab switch could not be verified.' }
    }
    if (data.kind === 'scroll_down' || data.kind === 'scroll_up') {
      const observed = await runInDocument(before, scrollShoppingDocument, [data.kind === 'scroll_down' ? 'down' : 'up'])
      return { success: observed?.moved === true, message: observed?.moved ? 'Shopping page scrolled.' : 'The shopping page did not scroll; it may already be at its edge.' }
    }
    let destination = data.url
    if (data.kind === 'open_result') {
      if (!Number.isInteger(data.index) || data.index! < 1 || data.index! > 5) throw new Error('Choose one of the first five observed product results.')
      const links = await runInDocument(before, extractOfferCandidates)
      destination = links?.[data.index! - 1]
      if (!destination) throw new Error('That product result is unavailable.')
    }
    if (data.kind === 'navigate' || data.kind === 'open_result') {
      if (!destination || safeConversationUrl(destination) !== destination) throw new Error('Unsafe browser destination.')
      const profile = retailerProfile(destination)
      if (new URL(destination).origin === new URL(before.url).origin && profile && !profile.search) {
        const highlighted = await runInDocument(before, highlightObservedLink, [destination, profile])
        if (highlighted) await new Promise((resolve) => setTimeout(resolve, 650))
      }
      // Recheck after any awaited extraction, immediately before the effect.
      const current = await context()
      if (current.tabId !== before.tabId || current.target.document_id !== before.target.document_id || current.url !== before.url) throw new Error('The source changed before navigation.')
      if ((epochs.get(tabId) || 0) !== epoch) throw new Error('Browser work stopped before navigation.')
      await api.tabs.update(tabId, { url: destination })
    } else if (data.kind === 'back') await api.tabs.goBack(tabId)
    else if (data.kind === 'forward') await api.tabs.goForward(tabId)
    else if (data.kind === 'reload') await api.tabs.reload(tabId)
    else throw new Error('Unsupported browser command.')
    const until = Date.now() + 30000
    while (Date.now() < until) {
      if ((epochs.get(tabId) || 0) !== epoch) throw new Error('Browser work stopped; outcome is unconfirmed.')
      const after = await context()
      if (after.tabId !== before.tabId) throw new Error('The active browser tab changed.')
      const tab = await api.tabs.get(tabId)
      if (tab.status === 'complete' && after.target.document_id !== before.target.document_id) {
        if (destination) {
          const expected = new URL(destination), actual = new URL(after.url)
          if (expected.origin !== actual.origin || expected.pathname !== actual.pathname || [...expected.searchParams].some(([key, value]) => actual.searchParams.get(key) !== value)) throw new Error('The navigation destination could not be verified.')
        }
        return { success: true, message: 'Browser document loaded and verified.' }
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error('Browser loading timed out; outcome is unconfirmed.')
  }
  function navigation(data: Command) {
    if (!data || typeof data.kind !== 'string') return Promise.resolve({ success: false, message: 'Invalid browser command.' })
    if (data.kind === 'stop') return execute(data).catch((e: Error) => ({ success: false, message: e.message }))
    if (!data.executionId || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(data.executionId) || !data.expectedDocumentId) return Promise.resolve({ success: false, message: 'A document-bound execution identity is required.' })
    const fingerprint = JSON.stringify(data), existing = jobs.get(data.executionId)
    if (existing) return existing.fingerprint === fingerprint ? existing.result : Promise.resolve({ success: false, message: 'Execution identity was reused with different arguments.' })
    if (activeExecution || jobs.size >= 500) return Promise.resolve({ success: false, message: 'A browser step is active or the journal is full. Check the current plan.' })
    activeExecution = true
    const result = (async () => {
      await storageReady
      const { navigationJournal = {} } = await api.storage.session.get('navigationJournal')
      const journal = navigationJournal as Record<string, { fingerprint: string; outcome?: { success: boolean; message: string } }>
      const prior = journal[data.executionId!]
      if (prior) return prior.fingerprint === fingerprint ? prior.outcome || { success: false, message: 'A worker restart left this result unconfirmed. Start a fresh request.' } : { success: false, message: 'Execution identity conflict.' }
      if (Object.keys(journal).length >= 500) return { success: false, message: 'Execution journal is full. Reload the extension before new work.' }
      journal[data.executionId!] = { fingerprint }
      await api.storage.session.set({ navigationJournal: journal })
      const outcome = await execute(data).catch((e: Error) => ({ success: false, message: e.message }))
      const latest = ((await api.storage.session.get('navigationJournal')).navigationJournal || {}) as typeof journal
      latest[data.executionId!] = { fingerprint, outcome }
      await api.storage.session.set({ navigationJournal: latest })
      return outcome
    })().finally(() => { activeExecution = false })
    jobs.set(data.executionId, { fingerprint, result })
    return result
  }
  async function runtimeJson(path: string, method: 'GET' | 'POST', body?: unknown): Promise<unknown> {
    const response = await handle('backend', {
      url: 'http://127.0.0.1:8000' + path,
      method,
      headers: { authorization: 'session', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }) as { status?: unknown; body?: unknown }
    const raw = typeof response.body === 'string' ? response.body : ''
    if (!Number.isInteger(response.status) || raw.length > 262144) throw new Error('Shopping runtime returned an invalid response.')
    const status = Number(response.status)
    if (status < 200 || status >= 300) {
      let code = ''
      try { code = (JSON.parse(raw) as { error?: { code?: unknown } }).error?.code as string || '' } catch {}
      throw new Error(code || `Shopping runtime returned HTTP ${status}`)
    }
    try { return JSON.parse(raw) } catch { throw new Error('Shopping runtime returned invalid JSON.') }
  }
  function runtimeReply(value: unknown): RuntimeReply {
    if (!value || typeof value !== 'object') throw new Error('Shopping runtime returned an invalid conversation.')
    const candidate = value as Partial<RuntimeReply>
    if (typeof candidate.conversation_id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(candidate.conversation_id) ||
      !Number.isSafeInteger(candidate.version) || (candidate.version as number) < 0 ||
      !Array.isArray(candidate.work_ids) || !candidate.work_ids.every((id) => typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(id))) {
      throw new Error('Shopping runtime returned an invalid conversation.')
    }
    return candidate as RuntimeReply
  }
  function hasResearchProposal(value: unknown): boolean {
    const plan = (value as { brain?: { plan?: { status?: unknown; steps?: { kind?: unknown }[] } } } | null)?.brain?.plan
    return plan?.status === 'proposed' && Array.isArray(plan.steps) && plan.steps.some((step) => step?.kind === 'research_market')
  }
  type ResearchConsent = {
    consent_id: string
    conversation_id: string
    version: number
    tab_id: string
    document_id: string
    origin: string
    research_origin: string
    research_origins: string[]
  }
  type InteractiveShoppingSession = {
    conversation_id: string
    version: number
    tab_id: string
    document_id: string
    origin: string
    store_id: string
    page_type: 'search_results' | 'product_details'
    search_results_url?: string
    search_query: string | null
    confirmed_budget?: string | null
    results: { result_id: string; url: string; title: string | null; price: string | null; currency: string | null; colour: string | null }[]
    selected_result_id: string | null
    current_product: { url: string; title: string | null; price: string | null; currency: string | null; availability: string | null; description: string | null; features: string[] } | null
    last_verified_action: string | null
    comparison_pending?: boolean
    comparison_source?: { url: string; title: string; attributes: Record<string, string> }
  }

  async function loadInteractiveShoppingSession() {
    return (await api.storage.session.get('interactiveShoppingSession')).interactiveShoppingSession as InteractiveShoppingSession | undefined
  }

  async function clearInteractiveShoppingSession() {
    await api.storage.session.remove('interactiveShoppingSession')
  }

  async function interactiveShoppingCommand(payload: unknown) {
    const data = payload as { message?: unknown } | null
    const message = typeof data?.message === 'string' ? data.message.trim() : ''
    if (!message || message.length > 500) return { handled: false }
    const session = await loadInteractiveShoppingSession()
    const approvedCurrentSearch = async (before: Awaited<ReturnType<typeof context>>) => {
      const profile = retailerProfile(before.url)
      const journal = (await api.storage.session.get('shoppingResearch')).shoppingResearch as Record<string, { conversation_id?: string; approved_origin?: string; observed_search_page?: { url: string; document_id: string } }> | undefined
      const prior = journal?.[before.tabId]
      const shared = (await api.storage.session.get('saarthiSharedConversation')).saarthiSharedConversation as ConversationCheckpoint | undefined
      return profile?.search && prior?.observed_search_page && prior.approved_origin === new URL(before.url).origin && prior.observed_search_page.url === before.url && prior.observed_search_page.document_id === before.target.document_id && validCheckpoint(shared) && shared.conversation_id === prior.conversation_id ? { profile, shared } : null
    }
    const directScroll = /^(?:please\s+)?scroll\s+(down|up|a\s+little|to\s+(?:the\s+)?top|to\s+(?:the\s+)?bottom)(?:\s+(?:the\s+)?page)?[.!?]?$/i.exec(message)
    if (!session && directScroll) {
      const before = await context()
      if (!await approvedCurrentSearch(before)) return { handled: true, status: 'needs_input', message: 'The current shopping page has no approved, verified search context. Approve a store search before I scroll it.' }
      const requested = directScroll[1].toLowerCase()
      const direction = requested.includes('bottom') ? 'bottom' : requested.includes('top') ? 'top' : requested.includes('little') ? 'little' : requested === 'up' ? 'up' : 'down'
      const observed = await runInDocument(before, scrollShoppingDocument, [direction])
      return { handled: true, status: observed?.moved ? 'complete' : 'needs_input', message: observed?.moved ? `The shopping page scrolled ${direction}.` : `The shopping page did not move ${direction}; it may already be at that edge.`, activity: observed?.moved ? [{ kind: 'verified', detail: `Observed scrolling in the active retailer document.` }] : [] }
    }
    const requestedOrdinal = /^(?:please\s+)?(?:open|show|select)\s+(?:me\s+)?(?:the\s+)?(first|second|third|fourth|fifth|[1-5](?:st|nd|rd|th)?)\s+(?:option|product|item|result)(?:[.!?])?$/i.exec(message)?.[1]
    if (!session && requestedOrdinal) {
      const before = await context()
      const approved = await approvedCurrentSearch(before)
      if (!approved) return { handled: true, status: 'needs_input', message: 'No verified results from this approved shopping page are available. Refresh the approved search before choosing a product.' }
      const { profile, shared } = approved
      const observed = await runInDocument(before, extractVisibleSearchResults, [null, null, profile]) || []
      const ordinalIndex = ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(requestedOrdinal.toLowerCase())
      const selectedIndex = ordinalIndex >= 0 ? ordinalIndex : Number.parseInt(requestedOrdinal, 10) - 1
      if (observed.length <= selectedIndex || selectedIndex < 0) return { handled: true, status: 'needs_input', message: `Only ${observed.length} visible product links were verified on this page. I cannot open product ${selectedIndex + 1}.` }
      await api.storage.session.set({ interactiveShoppingSession: { conversation_id: shared.conversation_id, version: shared.version, tab_id: before.tabId, document_id: before.target.document_id, origin: new URL(before.url).origin, store_id: new URL(before.url).hostname.replace(/^www\./, ''), page_type: 'search_results', search_results_url: before.url, search_query: null, results: observed.slice(0, 5).map((row, index) => ({ ...row, result_id: String(index + 1), colour: row.colour || null })), selected_result_id: null, current_product: null, last_verified_action: 'explicit_result_recapture' } satisfies InteractiveShoppingSession })
      return interactiveShoppingCommand(payload)
    }
    if (session && requestedOrdinal && session.page_type === 'search_results' && session.results.length === 0) {
      const before = await context()
      const shared = (await api.storage.session.get('saarthiSharedConversation')).saarthiSharedConversation as ConversationCheckpoint | undefined
      const profile = retailerProfile(before.url)
      if (session.tab_id !== before.tabId || session.document_id !== before.target.document_id || session.origin !== new URL(before.url).origin || !profile?.search || !validCheckpoint(shared) || shared.conversation_id !== session.conversation_id) return { handled: true, status: 'failed', message: 'The approved search page or conversation changed. I cannot choose a product from it.' }
      const observed = await runInDocument(before, extractVisibleSearchResults, [null, null, profile]) || []
      const ordinalIndex = ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(requestedOrdinal.toLowerCase())
      const selectedIndex = ordinalIndex >= 0 ? ordinalIndex : Number.parseInt(requestedOrdinal, 10) - 1
      if (observed.length <= selectedIndex || selectedIndex < 0) return { handled: true, status: 'needs_input', message: `Only ${observed.length} visible product links were verified on this page. Scroll to load more results or request another approved search before choosing product ${selectedIndex + 1}.` }
      await api.storage.session.set({ interactiveShoppingSession: { ...session, results: observed.slice(0, 5).map((row, index) => ({ ...row, result_id: String(index + 1), colour: row.colour || null })), last_verified_action: 'explicit_result_recapture' } })
      return interactiveShoppingCommand(payload)
    }
    const cartRequest = /^(?:add\b.*\b(?:cart|basket)|put\b.*\b(?:cart|basket)|cart mein\b.*|कार्ट में.*)[.!?।]*$/iu.test(message)
    if (cartRequest) return { handled: true, status: 'needs_input', message: "Adding items to a cart isn't supported by the current research approval. You may use the retailer's Add to Cart button yourself. No cart action was taken." }
    if (!session) return /^(?:please\s+)?(?:scroll\b|show me more products\b|show (?:the|its) description\b|read (?:the|its) description\b|tell me about this product\b|what is (?:its|the) price\b|go back\b|go forward\b|go to (?:the )?previous page\b|back to results\b|refresh (?:this |the )?page\b|reload (?:this |the )?page\b|next page\b|previous page\b|open (?:the )?(?:first|second|third|fourth|fifth|[1-5](?:st|nd|rd|th)?)\s+(?:option|product|item)\b)/i.test(message)
      ? { handled: true, status: 'needs_input', message: 'No verified shopping product or results are available in the current tab. Search an approved store and open a product first.' }
      : { handled: false }
    if (/^(?:stop|cancel|ruko|band karo)$/iu.test(message)) { await cancelResearch(); return { handled: false } }
    const before = await context()
    if (session.tab_id !== before.tabId || new URL(before.url).origin !== session.origin) {
      await clearInteractiveShoppingSession()
      return { handled: true, status: 'failed', message: 'The approved shopping tab changed. Start a fresh store search before controlling it.' }
    }
    if (before.target.document_id !== session.document_id) return { handled: true, status: 'failed', message: 'The approved shopping document changed. Return to the captured page or start a fresh approved search.' }
    // Repair only harmless whitespace/ordinal slips before routing.  The
    // resulting index is still resolved exclusively against captured results.
    const normalized = message.toLowerCase().replace(/[.!?।]+$/u, '').trim()
      .replace(/\b(?:the|th)\s+e?(\d)(?:st|nd|rd|th)\b/gu, '$1th')
    const scrollEdge = /^scroll\s+to\s+(?:the\s+)?(top|bottom)$/u.exec(normalized)?.[1] as 'top' | 'bottom' | undefined
    const scrollLittle = /^(?:please\s+)?scroll\s+a\s+little(?:\s+down)?$/u.test(normalized)
    const moreProducts = /^show\s+me\s+more\s+products$/u.test(normalized)
    const scroll = /^(?:(?:please\s+)?scroll\s+up(?:\s+(?:the\s+)?page)?|upar(?:\s+(?:scroll karo|jao))?|ऊपर(?:\s+स्क्रॉल करो)?)$/u.test(normalized) ? 'scroll_up'
      : /^(?:(?:please\s+)?scroll\s+(?:down|further|more)(?:\s+(?:the\s+)?page)?|go\s+(?:further\s+)?down|neeche(?:\s+(?:scroll karo|jao))?|thoda(?:\s+aur)?\s+neeche|aur\s+scroll\s+karo|नीचे(?:\s+स्क्रॉल करो)?)(?:\s+to\s+(?:the\s+)?(?:first|second|third|fourth|fifth|[1-5](?:st|nd|rd|th)?)\s+(?:item|product|option|result))?$/u.test(normalized) ? 'scroll_down' : null
    const back = /^(?:back|go back|go to (?:the )?previous page|previous page|back to results|return to results|wapas jao|peeche jao|results par wapas|पीछे जाओ)[.!?।]*$/u.test(normalized)
    const forward = /^(?:go forward|forward|go to (?:the )?next page in history)$/u.test(normalized)
    const refresh = /^(?:refresh|reload)(?: (?:this|the) page)?$/u.test(normalized)
    const pagination = normalized === 'next page' ? 'next' : normalized === 'previous page' ? 'previous' : null
    const scrollToDescription = /(?:scroll|show|read|dikhao|dekhao|le jao|go to|jump to).{0,24}(?:description|details|features|specs)|(?:description|details|features).{0,24}(?:scroll|dikhao|dekhao|le jao|go to|jump)/u.test(normalized)
    const details = /(?:description|details|features|feature|specs|specifications|iski details|iske features|is product ki details|product details)/u.test(normalized)
    const priceQuestion = /(?:price|cost|kitne ka|kitna ka|dam|daam|कीमत|price batao)/u.test(normalized)
    const thisOne = /(?:this one|yeh wala|ye wala|isi ko|this product only|sirf ye|sirf yahi)/u.test(normalized)
    const galleryAction = /(?:slideshow|next image|next photo|agla image|agli photo|other photos|more photos|previous image|previous photo|pichli image|pichla photo)/u.test(normalized)
      ? /(?:previous image|previous photo|pichli image|pichla photo)/u.test(normalized) ? 'previous' as const
        : /(?:slideshow)/u.test(normalized) ? 'slideshow' as const
          : /(?:other photos|more photos)/u.test(normalized) ? 'other_photos' as const : 'next' as const
      : /\b(?:gallery|images|photos|pictures)\b/u.test(normalized) ? 'show' as const : null
    // Split words rather than relying on an ASCII word boundary: `\b` does
    // not have the intended semantics for Hindi, and a literal control
    // character here would silently make short commands fall through into the
    // general dialogue.
    const words = normalized.split(/\s+/u).filter(Boolean)
    const ordinal = words.some((word) => ['paanchva', 'fifth', '5th', 'पांचवां'].includes(word)) ? 5
      : words.some((word) => ['chautha', 'fourth', '4th', 'e4th', 'चौथा'].includes(word)) ? 4
        : words.some((word) => ['teesra', 'third', '3rd', 'तीसरा'].includes(word)) ? 3
          : words.some((word) => ['doosra', 'dusra', 'second', '2nd', 'दूसरा'].includes(word)) ? 2
            : words.some((word) => ['pehla', 'first', '1st', 'पहला'].includes(word)) ? 1 : null
    const requestedColour = normalized.match(/\b(white|black|blue|red|green|pink|yellow|brown|beige|grey|gray|purple|orange|navy|maroon|cream)\b/i)?.[1]?.toLowerCase() || null
    const nextOption = /^(?:next(?:\s+(?:option|product|one))?|agla(?:\s+(?:option|product))?)$/u.test(normalized)
    const openCommand = /^(?:(?:please\s+)?(?:open|show|select)(?:\s+(?:me\s+)?(?:the\s+)?)?(?:first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|[1-5](?:st|nd|rd|th)?)(?:\s+(?:product|option|item|result|listing|one))?|(?:open|show|select)\s+(?:the\s+)?(?:first|second|third|fourth|fifth)\s+(?:product|option|item)|(?:pehla|doosra|dusra|teesra|chautha|paanchva)\s+(?:[\p{L}\p{M}]+\s+)?(?:product|option|item|result)\s+(?:kholo|dikhao))[.!?।]*$/u.test(normalized)
      || !!ordinal && /^(?:open|show|select)\b/u.test(normalized) && /\b(?:product|option|item|result|listing)\b/u.test(normalized)
      || !!ordinal && /(?:kholo|dikhao|खोलो|दिखाओ)$/u.test(normalized)
    const requested = (ordinal && openCommand ? ordinal : null) || (requestedColour && /(?:option|product|shoe|shoes|one|wala|वाला)/u.test(normalized)
      ? (() => {
          const matches = session.results.filter((result) => result.colour === requestedColour || requestedColour === 'gray' && result.colour === 'grey' || requestedColour === 'grey' && result.colour === 'gray')
          return matches.length === 1 ? Number(matches[0].result_id) : null
        })()
      : nextOption
        ? (() => { const index = session.results.findIndex((item) => item.result_id === session.selected_result_id); return index >= 0 ? index + 2 : null })()
        : null)
    if (scroll && ordinal) {
      if (retailerProfile(before.url)?.search !== true || before.target.document_id !== session.document_id) return { handled: true, status: 'needs_input', message: 'Return to the approved results page before choosing a numbered listing.' }
      const observed = await runInDocument(before, extractVisibleSearchResults, [null, null, retailerProfile(before.url)]) || []
      const item = observed[ordinal - 1]
      if (!item) return { handled: true, status: 'needs_input', message: `Only ${observed.length} rendered listings were captured. Item ${ordinal} is not verified; the page may need more results loaded.` }
      const focused = await runInDocument(before, focusObservedResult, [item.url])
      if (!focused?.visible) return { handled: true, status: 'failed', message: 'That observed listing could not be brought into view.' }
      await api.storage.session.set({ interactiveShoppingSession: { ...session, results: observed.map((row, index) => ({ ...row, result_id: String(index + 1), colour: row.colour || null })), last_verified_action: `focused_result_${ordinal}` } })
      return { handled: true, status: 'complete', interactive_results: observed.map((row, index) => ({ ...row, result_id: String(index + 1) })), message: `Product ${ordinal} is in view and highlighted.`, activity: [{ kind: 'verified', detail: `Observed listing ${ordinal} was located by its captured link and brought into view.` }] }
    }
    if (scrollEdge) {
      const observed = await runInDocument(before, scrollShoppingDocument, [scrollEdge])
      return { handled: true, status: observed?.moved ? 'complete' : 'needs_input', message: observed?.moved ? `Shopping page scrolled to the ${scrollEdge}.` : `The shopping page is already at the ${scrollEdge}, or cannot scroll.`, activity: observed?.moved ? [{ kind: 'verified', detail: `Observed shopping page move to the ${scrollEdge}.` }] : [] }
    }
    if (pagination) {
      if (retailerProfile(before.url)?.search !== true || !['amazon.in', 'www.amazon.in'].includes(new URL(before.url).hostname)) return { handled: true, status: 'needs_input', message: 'Verified pagination is available only on an approved Amazon search-results page.' }
      const destination = await runInDocument(before, observedAmazonPaginationLink, [pagination])
      if (!destination || safeConversationUrl(destination) !== destination) return { handled: true, status: 'needs_input', message: `No unique visible Amazon ${pagination}-page link was verified. The page was not changed.` }
      const outcome = await navigation({ kind: 'navigate', url: destination, tabId: before.tabId, expectedUrl: before.url, expectedDocumentId: before.target.document_id, executionId: 'interactive-page-' + crypto.randomUUID() } as Command)
      if (!outcome.success) return { handled: true, status: 'failed', message: outcome.message }
      const after = await context()
      if (after.url !== destination || new URL(after.url).origin !== session.origin || retailerProfile(after.url)?.search !== true) { await clearInteractiveShoppingSession(); return { handled: true, status: 'failed', message: 'The observed pagination destination could not be verified.' } }
      await api.storage.session.set({ interactiveShoppingSession: { ...session, document_id: after.target.document_id, page_type: 'search_results', search_results_url: after.url, results: [], selected_result_id: null, current_product: null, last_verified_action: `${pagination}_page` } })
      return { handled: true, status: 'complete', message: `Opened the observed Amazon ${pagination} results page. Products on this page have not yet been captured.`, activity: [{ kind: 'verified', detail: `The observed Amazon ${pagination}-page link loaded in the approved tab.` }] }
    }
    if (scroll || scrollLittle || moreProducts || back || forward || refresh) {
      const capturedResultsUrl = session.search_results_url
      const returnToResults = back && session.page_type === 'product_details' && typeof capturedResultsUrl === 'string' && safeConversationUrl(capturedResultsUrl) === capturedResultsUrl && new URL(capturedResultsUrl).origin === session.origin && retailerProfile(capturedResultsUrl)?.search === true
      if (back && session.page_type === 'product_details' && !returnToResults) return { handled: true, status: 'needs_input', message: 'The prior observed search-results page is unavailable. I cannot safely choose a return destination.' }
      const kind = returnToResults ? 'navigate' : scrollLittle || moreProducts ? 'scroll_down' : scroll || (back ? 'back' : forward ? 'forward' : 'reload')
      const command = { kind, ...(returnToResults ? { url: capturedResultsUrl } : {}), tabId: before.tabId, expectedUrl: before.url, expectedDocumentId: before.target.document_id, executionId: 'interactive-' + kind + '-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now()) }
      const outcome = scrollLittle ? await (async () => { const observed = await runInDocument(before, scrollShoppingDocument, ['little']); return { success: observed?.moved === true, message: observed?.moved ? 'Shopping page scrolled a little.' : 'The shopping page did not move; it may be at an edge.' } })() : await navigation(command as Command)
      if (!outcome.success) return { handled: true, status: 'failed', message: outcome.message }
      const after = await context()
      if (new URL(after.url).origin !== session.origin || !retailerProfile(after.url)) { await clearInteractiveShoppingSession(); return { handled: true, status: 'failed', message: 'Navigation left the approved retailer. Shopping controls are paused.' } }
      const onSearch = retailerProfile(after.url)?.search === true
      if (forward && !onSearch && session.page_type === 'search_results') { await clearInteractiveShoppingSession(); return { handled: true, status: 'failed', message: 'The forward page loaded, but its product identity is not verified. Start a fresh approved search before controlling it.' } }
      await api.storage.session.set({ interactiveShoppingSession: { ...session, document_id: after.target.document_id, page_type: onSearch ? 'search_results' : session.page_type, results: onSearch && after.target.document_id !== before.target.document_id ? [] : session.results, selected_result_id: onSearch ? null : session.selected_result_id, current_product: onSearch ? null : session.current_product || null, last_verified_action: kind } })
      return { handled: true, status: 'complete', message: back && onSearch ? 'Returned to the observed search results.' : outcome.message, activity: [{ kind: 'verified', detail: outcome.message }] }
    }
    if (requestedColour && requested === null && /(?:option|product|shoe|shoes|one|wala|वाला)/u.test(normalized)) {
      const matches = session.results.filter((result) => result.colour === requestedColour || requestedColour === 'gray' && result.colour === 'grey' || requestedColour === 'grey' && result.colour === 'gray')
      return { handled: true, status: 'needs_input', message: matches.length > 1 ? `I found ${matches.length} observed ${requestedColour} options. Please choose its displayed number.` : `No uniquely observed ${requestedColour} option is available in the captured results.` }
    }
    if (nextOption && requested === null) {
      return { handled: true, status: 'needs_input', message: 'Choose one observed product first, then I can open the next captured option.' }
    }
    const selected = session.selected_result_id ? session.results.find((item) => item.result_id === session.selected_result_id) : null
    const productOpen = !!selected && retailerProfile(before.url)?.search === false && new URL(before.url).pathname === new URL(selected.url).pathname
    const targetStoreMatch = normalized.match(/\b(myntra|flipkart|amazon|ajio|tatacliq|croma)\b/i)?.[1]?.toLowerCase() || null
    const hasComparisonCues = /(?:compare|comparison|dusri website|another website|other site|other store|price compare|check|dhundo|dhoondo|dekho|search)/u.test(normalized)
    const hasReferenceCues = /(?:this|yeh|this product|ye product|current|isse|iska|product|it|same product|same)/u.test(normalized)
    const comparison = (hasComparisonCues && hasReferenceCues && /(?:other sites?|other stores?|dusri website|another website|across stores|compare|price compare)/i.test(normalized))
      || (targetStoreMatch !== null && hasReferenceCues && /(?:check|compare|dhundo|dhoondo|dekho|search|price)/i.test(normalized))
    if (comparison || (session.comparison_pending && targetStoreMatch !== null)) {
      if (!productOpen || !session.current_product) return { handled: true, status: 'needs_input', message: 'Open one observed product first, then I can prepare a separate cross-store comparison request for that product.' }
      if (!targetStoreMatch) {
        await api.storage.session.set({ interactiveShoppingSession: { ...session, comparison_pending: true } })
        return { handled: true, status: 'needs_input', message: 'Which destination should I check for this observed product—Amazon or Myntra? A separate approval will be required.' }
      }
      if (!['amazon', 'myntra'].includes(targetStoreMatch)) return { handled: true, status: 'needs_input', message: 'This interactive comparison supports Amazon and Myntra only. Choose a different supported destination.' }
      if (session.origin.includes(targetStoreMatch === 'amazon' ? 'amazon.in' : 'myntra.com')) return { handled: true, status: 'needs_input', message: 'That is the current store. Choose a different supported destination.' }
      const shared = (await api.storage.session.get('saarthiSharedConversation')).saarthiSharedConversation as ConversationCheckpoint | undefined
      if (!validCheckpoint(shared) || shared.conversation_id !== session.conversation_id) throw new Error('The shopping conversation changed. Resume it before comparing.')
      const visible = await runInDocument(before, readVisibleProductContext, [null, null, retailerProfile(before.url)])
      if (!visible?.title) return { handled: true, status: 'needs_input', message: 'The selected product title could not be read from this page. I cannot prepare a same-product lookup yet.' }
      const source = { url: before.url, title: visible.title, attributes: visible.selected_attributes || {} }
      const reply = runtimeReply(await runtimeJson('/v1/ai/conversations/' + encodeURIComponent(shared.conversation_id) + '/events', 'POST', {
        event_id: crypto.randomUUID(), expected_version: shared.version, kind: 'text', message,
        target: before.target, origin: session.origin,
        comparison_source: { ...source, document_id: before.target.document_id, destination: targetStoreMatch === 'amazon' ? 'amazon_in' : 'myntra' },
      }))
      const latest = await loadInteractiveShoppingSession()
      const currentShared = (await api.storage.session.get('saarthiSharedConversation')).saarthiSharedConversation as ConversationCheckpoint | undefined
      const after = await context()
      if (!latest || latest.conversation_id !== session.conversation_id || latest.document_id !== session.document_id || currentShared?.conversation_id !== shared.conversation_id || currentShared.version !== shared.version || after.tabId !== before.tabId || after.target.document_id !== before.target.document_id) throw new Error('Comparison preparation was interrupted. Resume the conversation and review its latest proposal; no destination was opened.')
      await api.storage.session.set({ saarthiSharedConversation: { conversation_id: reply.conversation_id, version: reply.version }, interactiveShoppingSession: { ...session, comparison_pending: false, comparison_source: source, version: reply.version } })
      return { handled: true, status: reply.status, message: reply.message, reply, activity: [{ kind: 'proposed', detail: 'Selected-product lookup proposed. No destination navigation has occurred; approval is still required.' }] }
    }
    const shippingQuestion = /(?:free delivery|delivery (?:free|charge|fee|cost|kitna)|shipping (?:free|charge|fee)|free shipping|pahunch|डिलीवरी)/u.test(normalized)
    if (shippingQuestion) {
      if (!productOpen) return { handled: true, status: 'needs_input', message: 'Open one of the observed products first, then I can check its visible shipping and delivery terms.' }
      const current = session.current_product || { url: selected!.url, title: selected!.title }
      let deliveryTerms: string | null = null
      try {
        const visible = await runInDocument(before, readVisibleProductContext, [null, null, retailerProfile(before.url)])
        if (visible?.delivery_info) deliveryTerms = visible.delivery_info
      } catch { return { handled: true, status: 'failed', message: 'Delivery information could not be read from the current document. No shipping claim has been verified.' } }
      const label = current.title || `observed result ${session.selected_result_id}`
      if (deliveryTerms) {
        return { handled: true, status: 'complete', message: `Delivery details for ${label}: ${deliveryTerms}.`, activity: [{ kind: 'verified', detail: `Read visible delivery terms: ${deliveryTerms}` }] }
      }
      return { handled: true, status: 'complete', message: `Delivery and shipping charges are not stated on the visible product section for ${label}.`, activity: [{ kind: 'verified', detail: 'No visible delivery charges observed on this page.' }] }
    }
    if (requested) {
      const result = session.results[requested - 1]
      if (!result) return { handled: true, status: 'needs_input', message: 'That observed result is unavailable. Choose one of the displayed product numbers.' }
      const outcome = await navigation({ kind: 'navigate', url: result.url, tabId: before.tabId, expectedUrl: before.url, expectedDocumentId: before.target.document_id, executionId: 'interactive-result-' + session.conversation_id + '-' + result.result_id } as Command)
      if (!outcome.success) return { handled: true, status: 'failed', message: outcome.message }
      const after = await context()
      const extractAsin = (u: string) => {
        try { return new URL(u).pathname.match(/\/(?:dp|gp\/product)\/([a-z0-9]{10})(?:\/|$)/i)?.[1]?.toUpperCase() || null } catch { return null }
      }
      const extractMyntraId = (u: string) => {
        try { return new URL(u).pathname.match(/\/(\d{5,})\/buy(?:\/|$)/i)?.[1] || null } catch { return null }
      }
      const expectedAsin = extractAsin(result.url)
      const actualAsin = extractAsin(after.url)
      const expectedMyntraId = extractMyntraId(result.url)
      const actualMyntraId = extractMyntraId(after.url)
      const afterProfile = retailerProfile(after.url)
      if (!afterProfile || afterProfile.search) {
        return { handled: true, status: 'failed', message: `Navigation verification failed: Expected product page for result ${result.result_id}, but the opened page is not a verified product page.` }
      }
      if (expectedAsin && expectedAsin !== actualAsin) {
        return { handled: true, status: 'failed', message: `Navigation verification failed: Expected product ${result.result_id} (${expectedAsin}) but opened product has identifier ${actualAsin}.` }
      }
      if (expectedMyntraId && expectedMyntraId !== actualMyntraId) {
        return { handled: true, status: 'failed', message: `Navigation verification failed: Expected product ${result.result_id} (${expectedMyntraId}) but opened product has identifier ${actualMyntraId}.` }
      }
      const currentProduct = { url: result.url, title: result.title, price: result.price, currency: result.currency, availability: null as string | null, description: null as string | null, features: [] as string[] }
      // The request itself is the narrow authorization to read this selected,
      // already-observed PDP. It is not a fresh market search and it does not
      // submit an offer receipt or infer omitted facts.
      let evidence: { title: string; price: string | null; currency: string | null; availability: string | null } | null = null
      try {
        const pricing = await runInDocument(after, readProductPricing)
        const read = await runInDocument(after, captureProduct, [pricing])
        const visible = await runInDocument(after, readVisibleProductContext, [null, null, retailerProfile(after.url)])
        const snapshot = read?.success ? read.snapshot : null
        if (snapshot && typeof snapshot.title === 'string') evidence = {
          title: snapshot.title,
          price: typeof snapshot.price === 'string' && /^\d{1,12}(?:\.\d{1,2})?$/.test(snapshot.price) && Number(snapshot.price) > 0 ? snapshot.price : null,
          currency: typeof snapshot.currency === 'string' && /^[A-Z]{3}$/.test(snapshot.currency) ? snapshot.currency : null,
          availability: typeof snapshot.availability === 'string' ? snapshot.availability : null,
        }
        if (visible) {
          currentProduct.title = typeof visible.title === 'string' ? visible.title : currentProduct.title
          currentProduct.description = typeof visible.description === 'string' ? visible.description : null
          currentProduct.features = Array.isArray(visible.features) ? visible.features.filter((value) => typeof value === 'string').slice(0, 5) : []
          if ('delivery_info' in visible) (currentProduct as any).delivery_info = (visible as any).delivery_info || null
        }
        if (!evidence && (currentProduct.title || pricing?.price)) evidence = {
          title: currentProduct.title || `observed result ${result.result_id}`,
          price: pricing?.price || null,
          currency: pricing?.currency || null,
          availability: pricing?.in_stock === true ? 'in_stock' : pricing?.in_stock === false ? 'out_of_stock' : null,
        }
      } catch { /* Navigation remains verified even when the optional bounded read is unavailable. */ }
      if (evidence) {
        // A visible PDP heading is more specific than the document-title
        // fallback returned by the generic capture helper.
        currentProduct.title = currentProduct.title || evidence.title
        currentProduct.price = evidence.price
        currentProduct.currency = evidence.currency
        currentProduct.availability = evidence.availability
      }
      await api.storage.session.set({ interactiveShoppingSession: { ...session, search_results_url: before.url, document_id: after.target.document_id, page_type: 'product_details', selected_result_id: result.result_id, current_product: currentProduct, last_verified_action: `opened_result_${result.result_id}` } })
      const facts = evidence ? ` Observed on the opened page: ${evidence.title}${evidence.price && evidence.currency ? ` — ${evidence.currency} ${evidence.price}` : '; price unavailable'}${evidence.availability ? `; ${evidence.availability.replace(/_/g, ' ')}` : ''}.` : ' Basic product facts were not available on the opened page.'
      const warning = verifiedBudgetWarning(evidence?.price || null, evidence?.currency || null, session.confirmed_budget)
      return { handled: true, status: 'complete', message: `Opened observed result ${requested}. This used verified navigation to its captured URL, not synthetic typing or a claimed click.${facts}${warning ? ' ' + warning : ''}`, activity: [{ kind: 'verified', detail: `Opened observed result ${requested}.` }, ...(evidence ? [{ kind: 'verified', detail: `Read visible basic facts for result ${requested}.` }] : [{ kind: 'failed', detail: `No basic facts were available for result ${requested}.` }])] }
    }
    if (galleryAction) {
      if (!productOpen) return { handled: true, status: 'needs_input', message: 'Open one of the observed products first, then I can change its visible photos.' }
      const gallery = await runInDocument(before, interactVisibleProductGallery, [galleryAction, null, null, retailerProfile(before.url)]) || { success: false, changed: 0, message: 'The visible product gallery could not be read.' }
      return { handled: true, status: gallery.success ? 'complete' : 'failed', message: gallery.message, activity: [{ kind: gallery.success ? 'verified' : 'failed', detail: gallery.message }] }
    }
    if (scrollToDescription) {
      if (!productOpen) return { handled: true, status: 'needs_input', message: 'Open one of the observed products first, then I can scroll to its visible description.' }
      const moved = await runInDocument(before, scrollToVisibleProductDescription, [null, null, retailerProfile(before.url)]) || { success: false, moved: false, message: 'The description section could not be located.' }
      if (moved.success) await api.storage.session.set({ interactiveShoppingSession: { ...session, document_id: before.target.document_id, last_verified_action: 'scroll_to_description' } })
      return { handled: true, status: moved.success ? 'complete' : 'failed', message: moved.message, activity: [{ kind: moved.success ? 'verified' : 'failed', detail: moved.message }] }
    }
    if (details || priceQuestion || thisOne) {
      if (!productOpen) return { handled: true, status: 'needs_input', message: 'Open one of the observed products first, then I can read its visible price, description, or features.' }
      let current = session.current_product || { url: selected!.url, title: selected!.title, price: selected!.price, currency: selected!.currency, availability: null, description: null, features: [] as string[] }
      try {
        const pricing = await runInDocument(before, readProductPricing) || { price: null, currency: null, in_stock: null }
        const visible = await runInDocument(before, readVisibleProductContext, [null, null, retailerProfile(before.url)]) || { title: null, description: null, features: [] }
        current = { ...current, price: pricing.price || current.price, currency: pricing.currency || current.currency, availability: pricing.in_stock === true ? 'in_stock' : pricing.in_stock === false ? 'out_of_stock' : current.availability,
          title: visible.title || current.title, description: visible.description || current.description, features: visible.features.length ? visible.features : current.features }
        await api.storage.session.set({ interactiveShoppingSession: { ...session, document_id: before.target.document_id, current_product: current } })
      } catch { /* Preserve already observed facts; report only what is available. */ }
      const label = current.title || `observed result ${session.selected_result_id}`
      if (thisOne) return { handled: true, status: 'complete', message: `Keeping ${label} as the current product. ${current.price && current.currency ? `Observed price: ${current.currency} ${current.price}.` : 'Its price is not currently available.'}` }
      if (priceQuestion) return { handled: true, status: 'complete', message: current.price && current.currency ? `Observed price for ${label}: ${current.currency} ${current.price}.${verifiedBudgetWarning(current.price, current.currency, session.confirmed_budget) ? ' ' + verifiedBudgetWarning(current.price, current.currency, session.confirmed_budget) : ''}` : `The open product is ${label}, but its price is unavailable in the visible page evidence.` }
      const facts = current.description ? current.description : current.features.length ? current.features.join(' • ') : null
      return { handled: true, status: facts ? 'complete' : 'needs_input', message: facts ? `${label}: ${facts}` : `The open product is ${label}, but no visible description or feature list is available yet.` }
    }
    return { handled: false }
  }
  function requestedResearch(payload: unknown) {
    const data = payload as { authorized?: unknown; consent_id?: unknown; conversation?: { conversation_id?: unknown; version?: unknown } } | null
    const conversationId = data?.conversation?.conversation_id, expectedVersion = data?.conversation?.version
    if (typeof conversationId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(conversationId) || !Number.isSafeInteger(expectedVersion) || (expectedVersion as number) < 0) throw new Error('Research conversation is stale; review the current proposal.')
    return { data, conversationId, expectedVersion: expectedVersion as number }
  }
  function sameResearchScope(scope: ResearchConsent, before: Awaited<ReturnType<typeof context>>) {
    return scope.tab_id === before.tabId && scope.document_id === before.target.document_id && scope.origin === new URL(before.url).origin
  }
  function sameResearchTabAndOrigin(scope: ResearchConsent, before: Awaited<ReturnType<typeof context>>) {
    const origin = new URL(before.url).origin
    // A server-validated search task may visibly navigate the approved source
    // tab from its current supported store to the one selected by the user.
    // No third origin is accepted for page reads.
    return scope.tab_id === before.tabId && (scope.origin === origin || scope.research_origins.includes(origin))
  }
  function selectedResearchOrigins(initial: RuntimeReply): string[] {
    const coverage = initial.market_result?.store_coverage || []
    const origins = new Set<string>()
    for (const item of coverage) {
      if (!item || typeof item.url !== 'string') continue
      try {
        const url = new URL(item.url)
        if (url.protocol === 'https:' && !url.username && !url.password && !url.port) origins.add(url.origin)
      } catch { /* malformed server data cannot authorize navigation */ }
    }
    const selected = [...origins]
    if (initial.research_scope === 'selected_store' && selected.length === 1) return selected
    if (initial.research_scope === 'cross_store_comparison' && selected.length >= 2 && selected.length <= 4) return selected
    throw new Error('The research proposal has an unsupported store scope. No page will be opened.')
  }
  async function checkedResearchProposal(conversationId: string, expectedVersion: number) {
    const before = await context()
    const initial = runtimeReply(await runtimeJson('/v1/ai/conversations/' + encodeURIComponent(conversationId), 'GET'))
    if (!hasResearchProposal(initial)) throw new Error('No current Brain research proposal is available.')
    if (initial.version !== expectedVersion) throw new Error('Shopping conversation is stale; review the latest plan before researching.')
    if (!initial.work_ids.length) throw new Error('No pending research work is available.')
    const work = await runtimeJson('/v1/ai/conversations/' + encodeURIComponent(conversationId) + '/work', 'GET')
    if (!Array.isArray(work) || !initial.work_ids.every((dispatchId) => work.some((item) => {
      const row = item as { dispatch_id?: unknown; kind?: unknown; status?: unknown; version?: unknown }
      return row.dispatch_id === dispatchId && row.kind === 'market' && row.status === 'pending' && row.version === initial.version
    }))) {
      throw new Error('The pending research work changed. Review the current proposal again.')
    }
    const researchOrigins = selectedResearchOrigins(initial)
    return { before, initial, researchOrigin: researchOrigins[0], researchOrigins }
  }
  async function openSelectedResearchOrigin(consent: ResearchConsent, before: Awaited<ReturnType<typeof context>>) {
    if (new URL(before.url).origin === consent.research_origin) return before
    // The user has approved this exact origin. This is a visible, bounded
    // navigation from New Tab or another page; no source-page extraction occurs.
    const destination = consent.research_origin + '/'
    const outcome = await navigation({
      kind: 'navigate', url: destination, tabId: before.tabId,
      expectedUrl: before.url, expectedDocumentId: before.target.document_id,
      executionId: 'research-site-' + consent.consent_id,
    } as Command)
    if (!outcome.success) throw new Error(outcome.message || 'The selected store could not be opened.')
    const after = await context()
    if (after.tabId !== consent.tab_id || new URL(after.url).origin !== consent.research_origin) throw new Error('The selected store navigation could not be verified.')
    return after
  }
  async function prepareResearchConsent(payload: unknown) {
    const { conversationId, expectedVersion } = requestedResearch(payload)
    const { before, initial, researchOrigin, researchOrigins } = await checkedResearchProposal(conversationId, expectedVersion)
    researchLog('proposal_received', { store: new URL(researchOrigin).hostname, work_count: initial.work_ids.length, version: initial.version })
    const consent: ResearchConsent = {
      consent_id: crypto.randomUUID ? crypto.randomUUID() : 'research-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10),
      conversation_id: conversationId,
      version: initial.version,
      tab_id: before.tabId,
      document_id: before.target.document_id,
      origin: new URL(before.url).origin,
      research_origin: researchOrigin,
      research_origins: researchOrigins,
    }
    await api.storage.session.set({ pendingResearchConsent: consent })
    researchLog('consent_prepared', { store: new URL(researchOrigin).hostname, work_count: initial.work_ids.length, version: initial.version })
    return { status: 'awaiting_consent', consent, work_count: initial.work_ids.length }
  }
  async function decideResearchConsent(payload: unknown) {
    const data = payload as { consent_id?: unknown; allow?: unknown } | null
    if (typeof data?.consent_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(data.consent_id) || typeof data.allow !== 'boolean') throw new Error('Research consent decision is invalid.')
    const consent = (await api.storage.session.get('pendingResearchConsent')).pendingResearchConsent as ResearchConsent | undefined
    if (!consent || consent.consent_id !== data.consent_id) throw new Error('Research consent is stale; review the current proposal.')
    const before = await context()
    if (!sameResearchScope(consent, before)) throw new Error('The approved source tab or document changed. Review the proposal again.')
    await api.storage.session.remove('pendingResearchConsent')
    if (!data.allow) {
      await api.storage.session.remove('approvedResearchConsent')
      await saveResearch(before.tabId, { conversation_id: consent.conversation_id, version: consent.version, status: 'cancelled', message: 'Research was not allowed. No store page was inspected.', activity: [{ kind: 'requested', detail: 'Research consent was declined before browser work.' }] })
      researchLog('consent_declined', { version: consent.version })
      return { status: 'cancelled', consent }
    }
    // Re-read the durable plan after the user's click.  Approval is bound to
    // this exact conversation version, foreground tab, document and origin.
    const checked = await checkedResearchProposal(consent.conversation_id, consent.version)
    if (checked.researchOrigin !== consent.research_origin || checked.researchOrigins.join('|') !== consent.research_origins.join('|')) throw new Error('The selected store scope changed. Review the proposal again.')
    await api.storage.session.set({ approvedResearchConsent: consent })
    researchLog('consent_approved', { store: new URL(consent.research_origin).hostname, version: consent.version })
    return { status: 'approved', consent }
  }
  async function saveResearch(tabId: string, value: Record<string, unknown>) {
    const stored = (await api.storage.session.get('shoppingResearch')) as { shoppingResearch?: Record<string, Record<string, unknown>> }
    const research = stored.shoppingResearch || {}
    research[tabId] = value
    await api.storage.session.set({ shoppingResearch: research })
  }
  async function research(payload: unknown) {
    const { data, conversationId, expectedVersion } = requestedResearch(payload)
    if (data?.authorized !== true || typeof data.consent_id !== 'string') throw new Error('Explicit, current research approval is required.')
    if (researchActive) throw new Error('A shopping research run is already active.')
    const consent = (await api.storage.session.get('approvedResearchConsent')).approvedResearchConsent as ResearchConsent | undefined
    if (!consent || consent.consent_id !== data.consent_id || consent.conversation_id !== conversationId || consent.version !== expectedVersion) throw new Error('Research approval is missing or stale. Review the proposal again.')
    const { before, initial: checked, researchOrigin, researchOrigins } = await checkedResearchProposal(conversationId, expectedVersion)
    if (!sameResearchScope(consent, before)) throw new Error('The approved source tab or document changed. Review the proposal again.')
    if (researchOrigin !== consent.research_origin || researchOrigins.join('|') !== consent.research_origins.join('|')) throw new Error('The selected store scope changed. Review the proposal again.')
    let initial = checked
    const priorInteractive = await loadInteractiveShoppingSession()
    const comparisonSource = priorInteractive?.conversation_id === conversationId && priorInteractive.version === expectedVersion ? priorInteractive.comparison_source : undefined
    const epoch = ++researchEpoch
    researchActive = true
    let timedOut = false
    const observedSearch: { value: { target: RuntimeTarget; url: string; candidates: string[]; listings: { url: string; title: string; price: string; currency: string }[]; visible_results: { url: string; title: string; price: string | null; currency: string | null; colour?: string | null }[] } | null } = { value: null }
    const activity: { kind: 'requested' | 'executed' | 'verified' | 'failed'; detail: string }[] = []
    let observedSearchPage: { url: string; document_id: string } | null = null
    let journalWrite = Promise.resolve()
    const persist = (value: Record<string, unknown>) => {
      journalWrite = journalWrite.then(() => saveResearch(before.tabId, { ...value, approved_origin: consent.research_origin, observed_search_page: observedSearchPage }))
      return journalWrite
    }
    const record = (kind: 'requested' | 'executed' | 'verified' | 'failed', detail: string) => {
      activity.push({ kind, detail: String(detail).slice(0, 240) })
      if (activity.length > 24) activity.shift()
      void persist({ conversation_id: initial.conversation_id, version: initial.version, status: 'executing', activity })
    }
    const watchdog = setTimeout(() => {
      if (researchEpoch !== epoch) return
      timedOut = true
      researchEpoch++
      researchActive = false
      record('failed', 'Research timed out before a complete verified result. No further browser work will run.')
      researchLog('research_timed_out', { version: initial.version })
    }, 120000)
    record('requested', 'Explicit Brain research proposal accepted for ' + new URL(consent.research_origin).hostname + '.')
    researchLog('worker_started', { store: new URL(consent.research_origin).hostname, version: initial.version })
    try {
      const researchSource = await openSelectedResearchOrigin(consent, before)
      if (researchSource.url !== before.url) {
        record('executed', 'Opened the selected store after explicit approval.')
        researchLog('navigation_observed', { store: new URL(researchSource.url).hostname, version: initial.version })
      }
      const result = await drainRuntimeNavigation({
        getAiWork: async (id) => await runtimeJson('/v1/ai/conversations/' + encodeURIComponent(id) + '/work', 'GET') as RuntimeWork[],
        claimAiWork: async (id, dispatchId, claim) => await runtimeJson('/v1/ai/conversations/' + encodeURIComponent(id) + '/work/' + encodeURIComponent(dispatchId) + '/claim', 'POST', claim) as ClaimedRuntimeWork,
        submitAiReceipt: async (id, dispatchId, receipt) => {
          record('executed', 'Submitting an observed page receipt for validation.')
          researchLog('receipt_submitted', { version: initial.version })
          const reply = runtimeReply(await runtimeJson('/v1/ai/conversations/' + encodeURIComponent(id) + '/work/' + encodeURIComponent(dispatchId) + '/receipts', 'POST', receipt))
          record('verified', 'The runtime validated the observed page receipt.')
          researchLog('receipt_validated', { version: reply.version })
          return reply
        },
      }, initial, {
        observe: async () => { const current = await context(); return { tabId: current.tabId, url: current.url, target: current.target as RuntimeTarget } },
        capture: async (tabId) => await handle('capture', { tab_id: tabId, research_consent_id: consent.consent_id }) as { success: boolean },
        searchOffers: async (tabId) => await handle('offers', { tab_id: tabId, research_consent_id: consent.consent_id }) as { success: boolean },
        maxProductDetailReads: 0,
        searchResults: (value) => {
          observedSearch.value = {
            target: value.target,
            url: value.url,
            candidates: value.candidates,
            listings: value.listings.map((item) => ({ url: item.url, title: item.title, price: item.price, currency: item.currency })),
            visible_results: value.visible_results,
          }
        },
        navigate: async (url, current, stepId) => {
          const stageVisibleTyping = (detail: string) => record('executed', detail)
          const amazonField = await submitApprovedAmazonSearch(
            { tabId: current.tabId, url: current.url, target: current.target }, url, consent.consent_id, epoch, stageVisibleTyping,
          )
          const throughField = amazonField.attempted
            ? amazonField
            : await submitApprovedMyntraSearch({ tabId: current.tabId, url: current.url, target: current.target }, url, consent.consent_id, epoch, stageVisibleTyping)
          // A usable Amazon search control is an observed browser interaction;
          // do not issue a second URL navigation if it was submitted but the
          // retailer failed or changed the destination.  The direct navigation
          // fallback is used only when the page exposes no supported control.
          const outcome = throughField.attempted ? { success: throughField.success, message: throughField.message } : await navigation({ kind: 'navigate', url, tabId: current.tabId, expectedUrl: current.url, expectedDocumentId: current.target.document_id, executionId: stepId } as Command)
          if (outcome.success) {
            if (retailerProfile(url)?.search) {
              const opened = await context()
              if (opened.tabId === before.tabId && new URL(opened.url).origin === consent.research_origin && retailerProfile(opened.url)?.search) observedSearchPage = { url: opened.url, document_id: opened.target.document_id }
            }
            researchLog('navigation_observed', { store: new URL(url).hostname, version: initial.version })
            if (retailerProfile(url)?.search) {
              const store = new URL(url).hostname.replace(/^www\./, '')
              record('executed', throughField.attempted ? `Visible ${store} search interaction completed after approval.` : `${store} search controls were unavailable; used authorized URL-navigation fallback.`)
            }
          }
          return outcome
        },
        alive: () => researchActive && researchEpoch === epoch,
        progress: (detail, _id, status) => record(status === 'executing' ? 'executed' : status === 'completed' ? 'verified' : 'failed', detail),
      })
      initial = result.reply
      const sharedCheckpoint = (await api.storage.session.get('saarthiSharedConversation')).saarthiSharedConversation as ConversationCheckpoint | undefined
      if (sharedCheckpoint?.conversation_id === initial.conversation_id && sharedCheckpoint.version <= initial.version && researchEpoch === epoch) {
        await api.storage.session.set({ saarthiSharedConversation: { conversation_id: initial.conversation_id, version: initial.version } })
      }
      if (timedOut) throw new Error('Research timed out before a complete verified result.')
      const capturedSearch = observedSearch.value
      let interactiveResults: InteractiveShoppingSession['results'] = []
      if (capturedSearch) {
          const byUrl = new Map([...capturedSearch.listings, ...capturedSearch.visible_results].map((item) => [item.url, item]))
        // Use rendered card order for ordinals; discovery candidates may be
        // capped at three or ordered by metadata rather than the visible page.
        const orderedUrls = capturedSearch.visible_results.length ? capturedSearch.visible_results.map(item => item.url) : capturedSearch.candidates
        const results = orderedUrls.slice(0, 5).map((url, index) => {
          const listing = byUrl.get(url)
          return { result_id: String(index + 1), url, title: listing?.title || null, price: listing?.price || null, currency: listing?.currency || null, colour: listing && 'colour' in listing ? listing.colour || null : null }
        })
        interactiveResults = results
        await api.storage.session.set({ interactiveShoppingSession: {
          conversation_id: initial.conversation_id,
          version: initial.version,
          tab_id: String(capturedSearch.target.tab_id),
          document_id: capturedSearch.target.document_id,
          origin: new URL(capturedSearch.url).origin,
          store_id: new URL(capturedSearch.url).hostname.replace(/^www\./, ''),
          page_type: 'search_results',
          search_results_url: capturedSearch.url,
          search_query: new URL(capturedSearch.url).searchParams.get('k') || new URL(capturedSearch.url).searchParams.get('rawQuery') || decodeURIComponent(new URL(capturedSearch.url).pathname.replace(/^\/+|\/+$/g, '')).replace(/-/g, ' ') || null,
          confirmed_budget: initial.brain?.memory?.confirmed?.budget || null,
          results,
          selected_result_id: null,
          current_product: null,
          last_verified_action: 'visible_search_capture',
          comparison_source: comparisonSource,
        } })
        record('verified', results.length ? `Captured ${results.length} visible result${results.length === 1 ? '' : 's'}; waiting for your product choice.` : 'No visible product cards could be extracted. You can scroll the approved store page or ask to retry extraction; no product choice is being claimed.')
        if (comparisonSource) record('verified', results.length ? 'Destination listings were observed. Exact product/variant equivalence is not verified; these are candidates only.' : 'No matching listing was captured in this bounded lookup. This does not prove the product is absent from the store.')
      }
      const cancelled = researchEpoch !== epoch
      await persist({ conversation_id: initial.conversation_id, version: initial.version, status: timedOut ? 'failed' : cancelled ? 'cancelled' : initial.work_ids.length ? 'partial' : 'complete', message: timedOut ? 'Research timed out before a complete verified result.' : cancelled ? 'Research was cancelled; browser outcome is unconfirmed.' : initial.message, speech_text: initial.speech_text, note: result.note || null, activity })
      researchLog('result_returned', { version: initial.version, pending_work: initial.work_ids.length })
      return { reply: initial, note: result.note, activity, interactive_results: interactiveResults }
    } catch (error) {
      const message = timedOut ? 'Research timed out before a complete verified result.' : error instanceof Error ? error.message.slice(0, 240) : 'Research execution failed.'
      record('failed', message)
      // End only this failed read-only proposal. Never replay stale receipts or
      // cancel a replacement plan. A newer text turn may have advanced the
      // version while retaining this work (older extension versions did that).
      let recovered: RuntimeReply | undefined
      try {
        const latest = runtimeReply(await runtimeJson('/v1/ai/conversations/' + encodeURIComponent(conversationId), 'GET'))
        const sameWork = latest.work_ids.length > 0 && latest.work_ids.every(id => checked.work_ids.includes(id))
        if (researchEpoch === epoch && sameWork) {
          recovered = runtimeReply(await runtimeJson('/v1/ai/conversations/' + encodeURIComponent(conversationId) + '/events', 'POST', {
            event_id: crypto.randomUUID(), expected_version: latest.version, kind: 'cancel', message: 'Failed browser research stopped; no success is claimed.',
          }))
          await api.storage.session.set({ saarthiSharedConversation: { conversation_id: recovered.conversation_id, version: recovered.version } })
          initial = recovered
          researchLog('failed_task_released', { version: recovered.version })
        }
      } catch {
        record('failed', 'Could not confirm backend task cancellation. Use End session after the backend is reachable; no work was retried.')
      }
      await persist({ conversation_id: initial.conversation_id, version: initial.version, status: timedOut ? 'failed' : researchEpoch !== epoch ? 'cancelled' : 'failed', message, activity })
      researchLog('research_failed', { version: initial.version, error_type: error instanceof Error ? error.name : 'UnknownError' })
      if (recovered && !recovered.work_ids.length) return { reply: { ...recovered, message: 'Research failed: ' + message + '. The task stopped; you can make a new request.', speech_text: 'Research failed. The task stopped; you can make a new request.' }, failure: message, activity, interactive_results: [] }
      throw new Error(message)
    } finally {
      clearTimeout(watchdog)
      if (researchEpoch === epoch) researchActive = false
      const active = (await api.storage.session.get('approvedResearchConsent')).approvedResearchConsent as ResearchConsent | undefined
      if (active?.consent_id === consent.consent_id) await api.storage.session.remove('approvedResearchConsent')
    }
  }
  async function cancelResearch() {
    researchEpoch++
    researchActive = false
    await api.storage.session.remove('pendingResearchConsent')
    await api.storage.session.remove('approvedResearchConsent')
    await clearInteractiveShoppingSession()
    try {
      const current = await context(false)
      return await execute({ kind: 'stop', tabId: current.tabId } as Command)
    } catch { return { success: false, message: 'Research cancellation was requested; browser outcome is unconfirmed.' } }
  }
  async function waitForGmailPage(tabId: number, expectedEmail: string) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const tab = await api.tabs.get(tabId)
      const url = tab.url || ''
      if (/^https:\/\/accounts\.google\.com\//i.test(url)) throw new Error('Gmail needs a browser sign-in. Sign in to the intended account in Chrome, then try again.')
      if (url.startsWith(GMAIL_ORIGIN) && tab.status === 'complete') {
        try {
          const frame = await api.webNavigation.getFrame({ tabId, frameId: 0 })
          if (!frame?.documentId) throw new Error('Gmail UI is not ready yet.')
          const injected = await api.scripting.executeScript({ target: { tabId, documentIds: [frame.documentId] }, world: 'ISOLATED', func: inspectGmailUiAccount })
          const observed = injected.find((item) => item.frameId === 0 && item.documentId === frame.documentId)?.result as { usable?: boolean; email?: string | null } | undefined
          if (!observed?.usable) throw new Error('Gmail UI is not ready yet.')
          if (!observed.email) throw new Error('Gmail opened, but its signed-in account could not be verified. No inbox was read.')
          if (observed.email.toLocaleLowerCase() !== expectedEmail.toLocaleLowerCase()) throw new Error('Gmail is signed into a different account. Switch Chrome to the connected Gmail account, then try again.')
          return { tab, document_id: `document-${frame.documentId}` }
        } catch (error) {
          if (error instanceof Error && /different account|could not be verified/.test(error.message)) throw error
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error('Gmail did not become usable in time. No inbox content was read.')
  }
  async function composeInVerifiedGmail(data: { operation: 'compose_new' | 'compose_recipient'; expected_email: string; compose_id: string; recipient_name?: string | null; subject?: string; body?: string; recipient?: string | null }) {
    if (gmailComposeActive) throw new Error('A Gmail composition is already in progress. Wait for it to finish or stop the session.')
    gmailComposeActive = true
    const epoch = ++gmailComposeEpoch
    const live = () => epoch === gmailComposeEpoch
    try {
      const session = (await api.storage.session.get(GMAIL_BROWSER_SESSION_KEY))[GMAIL_BROWSER_SESSION_KEY] as GmailBrowserSession | undefined
      if (!session || session.connected_email.toLocaleLowerCase() !== data.expected_email.toLocaleLowerCase()) throw new Error('Verify the connected Gmail account before composing.')
      if (data.operation === 'compose_new' && (!data.subject || !data.body || data.subject.length > 160 || data.body.length > 2000 || data.recipient !== null && (typeof data.recipient !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.recipient)))) throw new Error('The new Gmail composition request is incomplete or out of bounds.')
      if (data.operation === 'compose_recipient' && (!data.recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.recipient))) throw new Error('The confirmed recipient address is invalid.')
      const active = session.active_composer
      if (active && active.compose_id !== data.compose_id) throw new Error('Another Saarthi Gmail composer is already open. Close it or finish that draft before starting a new one.')
      if (data.operation === 'compose_recipient' && (!active || active.compose_id !== data.compose_id || active.phase !== 'verified')) throw new Error('The verified Gmail composer for this request is no longer available. No recipient was entered.')
      const tab = await api.tabs.get(session.tab_id)
      if (!tab.active || !tab.url?.startsWith(GMAIL_ORIGIN)) throw new Error('The verified Gmail tab changed or is no longer active. No composer fields were modified.')
      const verifiedPage = await waitForGmailPage(session.tab_id, data.expected_email)
      const documentId = verifiedPage.document_id.slice(9)
      if (!live()) throw new Error('Gmail composition was cancelled.')

      const readFields = async () => {
        const result = await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [documentId] }, world: 'ISOLATED', func: readGmailComposeFields })
        return result.find((item) => item.frameId === 0 && item.documentId === documentId)?.result as { readable?: boolean; subject?: string; body?: string; recipient?: string } | undefined
      }

      if (!active) {
        const surface = await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [documentId] }, world: 'ISOLATED', func: inspectGmailComposeSurface })
        const observed = surface.find((item) => item.frameId === 0 && item.documentId === documentId)?.result as { composer_count?: number } | undefined
        if (observed?.composer_count !== 0) throw new Error('Gmail already has a composer open or its state is ambiguous. Saarthi did not change it.')
        const clicked = await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [documentId] }, world: 'ISOLATED', func: clickGmailComposeButton })
        const click = clicked.find((item) => item.frameId === 0 && item.documentId === documentId)?.result as { clicked?: boolean; reason?: string } | undefined
        if (!click?.clicked) throw new Error('Could not uniquely verify Gmail’s Compose button. No draft was created.')
        let fresh = false
        for (let attempt = 0; attempt < 40 && !fresh; attempt++) {
          if (!live()) throw new Error('Gmail composition was cancelled.')
          const currentTab = await api.tabs.get(session.tab_id)
          const currentFrame = await api.webNavigation.getFrame({ tabId: session.tab_id, frameId: 0 })
          if (!currentTab.active || !currentTab.url?.startsWith(GMAIL_ORIGIN) || currentFrame?.documentId !== documentId) throw new Error('Gmail tab or document changed before the fresh composer was ready.')
          const inspection = await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [documentId] }, world: 'ISOLATED', func: inspectGmailComposeSurface })
          const state = inspection.find((item) => item.frameId === 0 && item.documentId === documentId)?.result as { composer_count?: number; fresh?: boolean; recipient_present?: boolean } | undefined
          if (state?.composer_count === 1) {
            if (!state.fresh || state.recipient_present) throw new Error('Gmail opened a non-empty composer. Saarthi left it unchanged.')
            fresh = true
          } else await new Promise((resolve) => setTimeout(resolve, 100))
        }
        if (!fresh) throw new Error('Gmail’s fresh composer did not become visible in time.')
        const pending: GmailActiveComposer = { compose_id: data.compose_id, recipient_name: data.recipient_name || null, subject: data.subject!, body: data.body!, recipient: null, phase: 'typing' }
        await api.storage.session.set({ [GMAIL_BROWSER_SESSION_KEY]: { ...session, document_id: verifiedPage.document_id, active_composer: pending } satisfies GmailBrowserSession })
      }

      const typeText = async (field: 'subject' | 'body' | 'recipient', target: string, start: string) => {
        if (!target.startsWith(start)) throw new Error(`Gmail ${field} field no longer matches Saarthi’s pending composition. It was left unchanged.`)
        let prefix = start
        for (const character of Array.from(target.slice(start.length))) {
          if (!live()) throw new Error('Gmail composition was cancelled; the partially entered draft remains unsent.')
          const currentTab = await api.tabs.get(session.tab_id)
          const currentFrame = await api.webNavigation.getFrame({ tabId: session.tab_id, frameId: 0 })
          if (!currentTab.active || !currentTab.url?.startsWith(GMAIL_ORIGIN) || currentFrame?.documentId !== documentId) throw new Error('Gmail tab or document changed during visible composition. The draft remains unsent.')
          const injectStep = async () => {
            const injected = await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [documentId] }, world: 'ISOLATED', func: typeGmailComposeCharacter, args: [field, prefix, character, data.subject || session.active_composer?.subject || ''] })
            return injected.find((item) => item.frameId === 0 && item.documentId === documentId)?.result as { ok?: boolean; reason?: string; diagnostic?: Record<string, unknown> } | undefined
          }
          let step = await injectStep()
          if (field === 'body' && step?.reason === 'body_verification_failed') {
            // execCommand may already have inserted this character. Observe
            // the exact composer after Gmail renders; never type it again.
            for (let attempt = 0; attempt < 3 && !step.ok; attempt++) {
              await new Promise(resolve => setTimeout(resolve, 100))
              if (!live()) throw new Error('Gmail composition was cancelled; the partial draft remains unsent.')
              const latestTab = await api.tabs.get(session.tab_id)
              const latestFrame = await api.webNavigation.getFrame({ tabId: session.tab_id, frameId: 0 })
              if (!latestTab.active || !latestTab.url?.startsWith(GMAIL_ORIGIN) || latestFrame?.documentId !== documentId) throw new Error('Gmail document changed during composition; the partial draft remains unsent.')
              const checked = await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [documentId] }, world: 'ISOLATED', func: verifyGmailComposePrefix, args: [data.subject || session.active_composer?.subject || '', prefix + character] })
              if ((checked.find(item => item.frameId === 0 && item.documentId === documentId)?.result as { verified?: boolean } | undefined)?.verified) step = { ok: true, reason: 'rendered_after_input' }
            }
          }
          if (field === 'body' && step?.reason === 'body_changed') {
            // This guard runs before insertion, so a single read-only retry
            // cannot duplicate a character if Gmail was still rendering.
            await new Promise(resolve => setTimeout(resolve, 100))
            if (!live()) throw new Error('Gmail composition was cancelled; the partial draft remains unsent.')
            const latestTab = await api.tabs.get(session.tab_id)
            const latestFrame = await api.webNavigation.getFrame({ tabId: session.tab_id, frameId: 0 })
            if (!latestTab.active || !latestTab.url?.startsWith(GMAIL_ORIGIN) || latestFrame?.documentId !== documentId) throw new Error('Gmail document changed during composition; the partial draft remains unsent.')
            step = await injectStep()
          }
          if (!step?.ok) {
            console.info('[Saarthi Gmail compose diagnostic]', { stage: 'character_verification', field, offset: prefix.length, reason: step?.reason || 'field_unavailable', ...(step?.diagnostic || {}) })
            throw new Error(`Visible Gmail ${field} entry stopped safely (${step?.reason || 'field unavailable'}).`)
          }
          prefix += character
          await new Promise((resolve) => setTimeout(resolve, 22))
        }
      }

      const current = await readFields()
      if (!current?.readable) throw new Error('Gmail composer fields could not be uniquely verified.')
      const currentSession = session.active_composer
        ? session
        : (await api.storage.session.get(GMAIL_BROWSER_SESSION_KEY))[GMAIL_BROWSER_SESSION_KEY] as GmailBrowserSession | undefined
      const activeComposer = currentSession?.active_composer
      if (!activeComposer || activeComposer.compose_id !== data.compose_id) throw new Error('The pending Gmail composer identity is no longer available.')
      if (data.operation === 'compose_new') {
        const tabBeforeSubject = await api.tabs.get(session.tab_id)
        const frameBeforeSubject = await api.webNavigation.getFrame({ tabId: session.tab_id, frameId: 0 })
        const sameTabActiveBefore = !!tabBeforeSubject.active && !!tabBeforeSubject.url?.startsWith(GMAIL_ORIGIN)
        const sameDocumentBefore = frameBeforeSubject?.documentId === documentId
        const beforeProbe = await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [documentId] }, world: 'ISOLATED', func: inspectGmailComposeTransition, args: ['before_subject', activeComposer.subject, activeComposer.body] })
        const beforeState = beforeProbe.find((item) => item.frameId === 0 && item.documentId === documentId)?.result as Record<string, unknown> | undefined
        console.info('[Saarthi Gmail compose diagnostic]', { stage: 'before_subject', same_tab_active: sameTabActiveBefore, same_document: sameDocumentBefore, ...(beforeState || {}) })
        if (!sameTabActiveBefore || !sameDocumentBefore) throw new Error('Gmail tab or document changed before subject entry. The composer was left unchanged.')
        await typeText('subject', activeComposer.subject, current.subject || '')
        // Gmail can replace its contenteditable body after subject input. Re-read
        // the same verified dialog/document instead of trusting the pre-subject
        // body snapshot. Only canonical empty markup is accepted as empty;
        // meaningful user text still fails the prefix guard.
        const currentTab = await api.tabs.get(session.tab_id)
        const currentFrame = await api.webNavigation.getFrame({ tabId: session.tab_id, frameId: 0 })
        const sameTabActive = !!currentTab.active && !!currentTab.url?.startsWith(GMAIL_ORIGIN)
        const sameDocument = currentFrame?.documentId === documentId
        const identityResults = await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [documentId] }, world: 'ISOLATED', func: inspectGmailComposeTransition, args: ['after_subject', activeComposer.subject, activeComposer.body] })
        const identity = identityResults.find((item) => item.frameId === 0 && item.documentId === documentId)?.result as Record<string, unknown> | undefined
        const afterSubject = await readFields()
        const identityFailed = !sameTabActive ? 'tab_not_active_or_not_gmail' : !sameDocument ? 'document_changed' : typeof identity?.identity_check_failed === 'string' && identity.identity_check_failed !== 'none' ? identity.identity_check_failed : !afterSubject?.readable ? 'composer_fields_not_unique' : afterSubject.subject !== activeComposer.subject ? 'subject_value_mismatch' : 'none'
        console.info('[Saarthi Gmail compose diagnostic]', { stage: 'after_subject', same_tab_active: sameTabActive, same_document: sameDocument, identity_check_failed: identityFailed, ...(identity || {}) })
        if (!sameTabActive || !sameDocument || !afterSubject?.readable || afterSubject.subject !== activeComposer.subject || identityFailed !== 'none') throw new Error('Gmail composer changed after subject entry. The body was left unchanged.')
        await typeText('body', activeComposer.body, afterSubject.body || '')
        if (data.recipient && activeComposer.recipient !== data.recipient) {
          await typeText('recipient', data.recipient, current.recipient || '')
          const committed = await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [documentId] }, world: 'ISOLATED', func: commitGmailRecipient })
          if (!(committed.find((item) => item.frameId === 0)?.result as { committed?: boolean } | undefined)?.committed) throw new Error('The recipient could not be committed in Gmail. The draft remains unsent.')
        }
      } else {
        if (current.subject !== activeComposer.subject || current.body !== activeComposer.body || current.recipient) throw new Error('The Gmail composer changed before recipient entry. No recipient was entered.')
        await typeText('recipient', data.recipient!, current.recipient || '')
        const committed = await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [documentId] }, world: 'ISOLATED', func: commitGmailRecipient })
        if (!(committed.find((item) => item.frameId === 0)?.result as { committed?: boolean } | undefined)?.committed) throw new Error('The recipient could not be committed in Gmail. The draft remains unsent.')
      }
      const expectedRecipient = data.operation === 'compose_recipient' ? data.recipient! : data.recipient || null
      if (!await waitForGmailComposer(session.tab_id, data.expected_email, activeComposer.body, expectedRecipient, activeComposer.subject)) throw new Error('Gmail composer fields did not match the requested subject, recipient, and body. No completion was claimed.')
      const updated: GmailActiveComposer = { ...activeComposer, recipient: expectedRecipient, phase: 'verified' }
      const latest = (await api.storage.session.get(GMAIL_BROWSER_SESSION_KEY))[GMAIL_BROWSER_SESSION_KEY] as GmailBrowserSession | undefined
      if (!latest || latest.connected_email.toLocaleLowerCase() !== data.expected_email.toLocaleLowerCase()) throw new Error('Gmail account session changed during composition.')
      await api.storage.session.set({ [GMAIL_BROWSER_SESSION_KEY]: { ...latest, document_id: `document-${documentId}`, active_composer: updated } satisfies GmailBrowserSession })
      return { status: 'composer_opened', message: data.operation === 'compose_recipient' ? 'The confirmed recipient is in the visible Gmail composer; subject and body are verified. The message remains unsent.' : 'A fresh Gmail composer was opened and the subject and body were entered visibly and verified. The recipient field is empty; the message remains unsent.', tab_id: session.tab_id, compose_id: data.compose_id }
    } finally { gmailComposeActive = false }
  }
  async function waitForGmailComposer(tabId: number, expectedEmail: string, body: string, recipient: string | null, subject: string) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const verified = await waitForGmailPage(tabId, expectedEmail)
      const injected = await api.scripting.executeScript({ target: { tabId, documentIds: [verified.document_id.slice(9)] }, world: 'ISOLATED', func: inspectGmailComposer, args: [body, recipient, subject] })
      const observed = injected.find((item) => item.frameId === 0)?.result as { composer_visible?: boolean; body_visible?: boolean; recipient_visible?: boolean; subject_visible?: boolean } | undefined
      if (observed?.composer_visible && observed.body_visible && observed.recipient_visible && observed.subject_visible) return true
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return false
  }
  async function openVerifiedGmailDraft(tabId: number, expectedEmail: string, draft: GmailVerifiedDraft) {
    const tab = await api.tabs.update(tabId, { url: `${GMAIL_ORIGIN}/mail/u/0/#drafts`, active: true })
    if (!tab?.id) throw new Error('Gmail draft navigation could not start.')
    const verified = await waitForGmailPage(tab.id, expectedEmail)
    let opened = false
    // Gmail is an SPA: document complete does not mean the Drafts row exists.
    // Re-observe a bounded number of times and click only the exact API message ID.
    for (let attempt = 0; attempt < 5 && !opened; attempt++) {
      const currentTab = await api.tabs.get(tab.id)
      if (!currentTab.active || !currentTab.url?.startsWith(`${GMAIL_ORIGIN}/mail/`)) break
      const injected = await api.scripting.executeScript({ target: { tabId: tab.id, documentIds: [verified.document_id.slice(9)] }, world: 'ISOLATED', func: openSavedGmailDraft, args: [draft.draft_message_id, draft.thread_id] })
      opened = !!(injected.find((item) => item.frameId === 0)?.result as { opened?: boolean } | undefined)?.opened
      if (!opened && attempt < 4) await new Promise(resolve => setTimeout(resolve, 300))
    }
    if (!opened || !await waitForGmailComposer(tab.id, expectedEmail, draft.body, draft.recipient, draft.subject)) throw new Error('Draft saved through Gmail API, but could not open it visibly.')
    return { tab_id: tab.id, document_id: verified.document_id }
  }
  async function gmailBrowserCommand(payload: unknown) {
    const data = payload as { operation?: unknown; expected_email?: unknown; items?: unknown; thread_id?: unknown; draft_id?: unknown; draft_message_id?: unknown; expected_body?: unknown; expected_recipient?: unknown; expected_subject?: unknown; compose_id?: unknown; recipient_name?: unknown; subject?: unknown; body?: unknown; recipient?: unknown } | null
    const operation = data?.operation
    if (operation === 'cancel_compose') { gmailComposeEpoch++; return { status: 'cancelled', message: 'Visible Gmail typing stopped. Any partial draft remains unsent.' } }
    const expectedEmail = typeof data?.expected_email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.expected_email) ? data.expected_email : null
    if (!expectedEmail || !['open_inbox', 'open_thread', 'open_draft', 'open_last_draft', 'compose_new', 'compose_recipient', 'scroll'].includes(String(operation))) throw new Error('Gmail browser request is invalid.')
    if (operation === 'open_inbox') {
      const rawItems = Array.isArray(data?.items) ? data.items : []
      const items = rawItems.slice(0, 20).flatMap((item) => {
        const entry = item as Partial<GmailBrowserItem>
        return typeof entry.message_id === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(entry.message_id) && typeof entry.thread_id === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(entry.thread_id) ? [{ message_id: entry.message_id, thread_id: entry.thread_id, subject: typeof entry.subject === 'string' ? entry.subject.slice(0, 998) : null }] : []
      })
      const existing = (await api.tabs.query({ url: [`${GMAIL_ORIGIN}/*`] })).find((tab) => typeof tab.id === 'number')
      const tab = existing ? await api.tabs.update(existing.id!, { active: true }) : await api.tabs.create({ url: `${GMAIL_ORIGIN}/mail/u/0/#inbox`, active: true })
      if (!tab?.id) throw new Error('Gmail tab could not be opened.')
      const tabId = tab.id
      const verified = await waitForGmailPage(tabId, expectedEmail)
      const prior = (await api.storage.session.get(GMAIL_BROWSER_SESSION_KEY))[GMAIL_BROWSER_SESSION_KEY] as GmailBrowserSession | undefined
      const sameAccount = prior?.connected_email.toLocaleLowerCase() === expectedEmail.toLocaleLowerCase()
      await api.storage.session.set({ [GMAIL_BROWSER_SESSION_KEY]: { tab_id: tabId, document_id: verified.document_id, connected_email: expectedEmail, items, selected_thread_id: null, ...(sameAccount && prior.last_verified_draft ? { last_verified_draft: prior.last_verified_draft } : {}), ...(sameAccount && prior.active_composer ? { active_composer: prior.active_composer } : {}) } satisfies GmailBrowserSession })
      return { status: 'opened', message: 'Gmail opened in Chrome and the connected account was verified. Inbox messages remain available in Saarthi.', tab_id: tabId }
    }
    const session = (await api.storage.session.get(GMAIL_BROWSER_SESSION_KEY))[GMAIL_BROWSER_SESSION_KEY] as GmailBrowserSession | undefined
    if (!session || session.connected_email.toLocaleLowerCase() !== expectedEmail.toLocaleLowerCase()) throw new Error('The Gmail browser session is no longer verified. List mail again before continuing.')
    if (operation === 'compose_new' || operation === 'compose_recipient') {
      const composeId = typeof data?.compose_id === 'string' && /^[A-Za-z0-9_-]{16,80}$/.test(data.compose_id) ? data.compose_id : null
      const subject = typeof data?.subject === 'string' && data.subject.length > 0 && data.subject.length <= 160 ? data.subject : undefined
      const body = typeof data?.body === 'string' && data.body.length > 0 && data.body.length <= 2000 ? data.body : undefined
      const recipient = typeof data?.recipient === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.recipient) ? data.recipient : data?.recipient === null ? null : undefined
      if (!composeId || operation === 'compose_new' && (!subject || !body || recipient === undefined) || operation === 'compose_recipient' && !recipient) throw new Error('Gmail compose request is invalid.')
      return composeInVerifiedGmail({ operation, expected_email: expectedEmail, compose_id: composeId, recipient_name: typeof data?.recipient_name === 'string' ? data.recipient_name.slice(0, 160) : null, subject, body, recipient })
    }
    if (operation === 'open_last_draft') {
      if (session.active_composer) {
        const active = session.active_composer
        const currentTab = await api.tabs.get(session.tab_id)
        if (!currentTab.url?.startsWith(GMAIL_ORIGIN)) throw new Error('The recently verified Gmail composer is no longer in its original tab.')
        await api.tabs.update(session.tab_id, { active: true })
        const verified = await waitForGmailPage(session.tab_id, expectedEmail)
        if (!await waitForGmailComposer(session.tab_id, expectedEmail, active.body, active.recipient, active.subject)) throw new Error('The exact verified Gmail composer is not currently open. A new composer was not created.')
        await api.storage.session.set({ [GMAIL_BROWSER_SESSION_KEY]: { ...session, document_id: verified.document_id } satisfies GmailBrowserSession })
        return { status: 'composer_opened', message: 'Returned to the exact recently verified Gmail composer. Its account and fields were verified; it remains unsent.', tab_id: session.tab_id }
      }
      const draft = session.last_verified_draft
      if (!draft || !/^[A-Za-z0-9_-]{1,255}$/.test(draft.draft_id) || !/^[A-Za-z0-9_-]{1,255}$/.test(draft.draft_message_id) || draft.thread_id !== null && !/^[A-Za-z0-9_-]{1,255}$/.test(draft.thread_id) || !draft.subject || !draft.body || draft.body.length > 20_000 || draft.recipient !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.recipient)) throw new Error('No recently verified Gmail draft is available in this browser session. Create or open a draft first.')
      const opened = await openVerifiedGmailDraft(session.tab_id, expectedEmail, draft)
      await api.storage.session.set({ [GMAIL_BROWSER_SESSION_KEY]: { ...session, document_id: opened.document_id } satisfies GmailBrowserSession })
      return { status: 'composer_opened', message: 'Reopened the most recently verified Gmail draft. Its account, recipient, subject, and body were verified; it remains unsent.', tab_id: opened.tab_id }
    }
    if (operation === 'scroll') {
      const tab = await api.tabs.get(session.tab_id)
      if (!tab.url?.startsWith(GMAIL_ORIGIN)) throw new Error('The verified Gmail tab changed. No scroll was performed.')
      const frame = await api.webNavigation.getFrame({ tabId: session.tab_id, frameId: 0 })
      if (!frame?.documentId) throw new Error('Gmail is not ready for scrolling.')
      await api.scripting.executeScript({ target: { tabId: session.tab_id, documentIds: [frame.documentId] }, world: 'ISOLATED', func: scrollGmailView })
      return { status: 'scrolled', message: 'Scrolled the current verified Gmail view. No message content was read.', tab_id: session.tab_id }
    }
    const threadId = typeof data?.thread_id === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(data.thread_id) ? data.thread_id : null
    if (operation === 'open_draft') {
      const draftId = typeof data?.draft_id === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(data.draft_id) ? data.draft_id : null
      const draftMessageId = typeof data?.draft_message_id === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(data.draft_message_id) ? data.draft_message_id : null
      const body = typeof data?.expected_body === 'string' && data.expected_body.length > 0 && data.expected_body.length <= 20_000 ? data.expected_body : null
      const recipient = typeof data?.expected_recipient === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.expected_recipient) ? data.expected_recipient : data?.expected_recipient === null ? null : undefined
      const subject = typeof data?.expected_subject === 'string' && data.expected_subject.length > 0 && data.expected_subject.length <= 998 ? data.expected_subject : null
      if (!draftId || !draftMessageId || !body || recipient === undefined || !subject || data?.thread_id != null && !threadId || threadId && !session.items.some((item) => item.thread_id === threadId)) throw new Error('The Gmail draft cannot be visibly verified without its saved provider identities and contents.')
      const savedDraft = { draft_id: draftId, draft_message_id: draftMessageId, thread_id: threadId, recipient, subject, body }
      const opened = await openVerifiedGmailDraft(session.tab_id, expectedEmail, savedDraft)
      await api.storage.session.set({ [GMAIL_BROWSER_SESSION_KEY]: { ...session, document_id: opened.document_id, last_verified_draft: savedDraft } satisfies GmailBrowserSession })
      return { status: 'composer_opened', message: recipient ? 'Opened the saved Gmail draft and verified its account, recipient, subject, and body.' : 'Opened the saved Gmail draft and verified its account, empty recipient, subject, and body. The draft remains unsent.', tab_id: opened.tab_id }
    }
    if (!threadId || !session.items.some((item) => item.thread_id === threadId)) throw new Error('The selected Gmail thread is no longer in the current verified list. List mail again before opening it.')
    const selected = session.items.find((item) => item.thread_id === threadId)!
    const destination = `${GMAIL_ORIGIN}/mail/u/0/#all/${encodeURIComponent(threadId)}`
    const tab = await api.tabs.update(session.tab_id, { url: destination, active: true })
    if (!tab?.id) throw new Error('Gmail thread navigation could not start.')
    const tabId = tab.id
    const verified = await waitForGmailPage(tabId, expectedEmail)
    const current = await api.tabs.get(tabId)
    const directUrl = !!current.url?.startsWith(GMAIL_ORIGIN) && current.url.includes(encodeURIComponent(threadId))
    let subjectVisible = false
    if (!directUrl) {
      const injected = await api.scripting.executeScript({ target: { tabId, documentIds: [verified.document_id.slice(9)] }, world: 'ISOLATED', func: inspectGmailThreadEvidence, args: [selected.subject || null] })
      subjectVisible = !!(injected.find((item) => item.frameId === 0)?.result as { subject_visible?: boolean } | undefined)?.subject_visible
    }
    if (!directUrl && !subjectVisible) throw new Error('Gmail changed its thread URL and the selected thread could not be visibly verified. No message body was read.')
    await api.storage.session.set({ [GMAIL_BROWSER_SESSION_KEY]: { ...session, document_id: verified.document_id, selected_thread_id: threadId } satisfies GmailBrowserSession })
    return { status: 'thread_opened', message: subjectVisible ? 'Gmail canonicalized the thread URL; the selected subject was visibly verified.' : 'Navigated Gmail to the authorized selected thread. No message body was read.', tab_id: tabId }
  }
  async function handle(action: string, payload: unknown) {
    await storageReady
    if (action === 'context') return context()
    if (action === 'navigation') return navigation(payload as Command)
    if (action === 'research') return conversationTurn(() => research(payload))
    if (action === 'interactiveShopping') {
      if (runtimeLaneBusy) return { handled: true, status: 'needs_input', message: 'Browser research is still running. Wait for its result or use End session.' }
      if (interactiveActive) return { handled: true, status: 'needs_input', message: 'A browser command is still active. Wait for it to finish or use End session.' }
      interactiveActive = true
      try { return await interactiveShoppingCommand(payload) } finally { interactiveActive = false }
    }
    if (action === 'gmailBrowser') return gmailBrowserCommand(payload)
    if (action === 'researchConsentPrepare') return prepareResearchConsent(payload)
    if (action === 'researchConsentDecision') return decideResearchConsent(payload)
    if (action === 'researchCancel') return cancelResearch()
    if (action === 'researchStatus') {
      const current = await context(false)
      const stored = (await api.storage.session.get('shoppingResearch')) as { shoppingResearch?: Record<string, unknown> }
      return stored.shoppingResearch?.[current.tabId] || null
    }
    if (action === 'getToken') return (await api.storage.session.get('authToken')).authToken || null
    if (action === 'clearToken') { await api.storage.session.remove('authToken'); return true }
    if (action === 'setToken') {
      if (typeof payload !== 'string' || payload.length < 20 || payload.length > 16384 || /\s/.test(payload)) throw new Error('Invalid authentication token.')
      await api.storage.session.set({ authToken: payload }); return true
    }
    if (action === 'consent') { await api.storage.session.set({ analysisConsent: payload === true }); return true }
    if (action === 'highlight') {
      if (!(await api.storage.session.get('analysisConsent')).analysisConsent) throw new Error('Allow shopping analysis before reading the page.')
      const data = payload as Parameters<ElectronAPI['showAnalysisEvidence']>[0]
      if (!data) throw new Error('A page action is required.')
      const filtering = data.skill === 'filter_reviews'
      const before = await context(), source = new URL(before.url)
      if (source.protocol !== 'https:' || source.port || !['amazon.in', 'www.amazon.in', 'flipkart.com', 'www.flipkart.com'].includes(source.hostname) ||
          data.document_id !== before.target.document_id || data.source_url !== source.origin + source.pathname ||
          !['highlight_spec', 'scroll_to_reviews', 'filter_reviews'].includes(data.skill) ||
          (filtering ? !Number.isInteger(data.rating) || data.rating! < 0 || data.rating! > 5 :
            typeof data.expected_text !== 'string' || !data.expected_text || data.expected_text.length > 1000)) throw new Error('The evidence source changed.')
      if (filtering) {
        if (!/\/(?:dp|gp\/product|ASIN)\/[a-z0-9]{10}(?:\/|$)|\/p\/itm[a-z0-9]+/i.test(source.pathname)) throw new Error('Open an identified product page before filtering reviews.')
        return runInDocument(before, filterRenderedReviews, [data.rating!])
      }
      const results = await api.scripting.executeScript({ target: { tabId: before.target.tab_id, documentIds: [before.target.document_id.slice(9)] }, world: 'ISOLATED',
        func: (input: typeof data) => {
          const nodes = document.querySelectorAll(input.skill === 'highlight_spec' ? '#productDetails_techSpec_section_1 tr, #productDetails_detailBullets_sections1 tr, #technicalSpecifications_section_1 tr, table.specification tr, ._14cfVK tr' : '[data-hook="review"], ._27M-vq')
          const normal = (text: string) => text.trim().replace(/\s+/g, ' ')
          for (const node of Array.from(nodes).slice(0, 100)) {
            const value = input.skill === 'highlight_spec' ? node.querySelector('td:last-child') : node.querySelector('[data-hook="review-body"], .ZmyHeo')
            if (!value || normal(value.textContent || '') !== normal(input.expected_text)) continue
            if (input.spec_key && normal(node.querySelector('th, td')?.textContent || '').toLowerCase() !== normal(input.spec_key).toLowerCase()) continue
            node.scrollIntoView({ block: 'center' }); (node as HTMLElement).style.outline = '3px solid #22c55e'; return true
          }
          return false
        }, args: [data] })
      const after = await context()
      if (after.tabId !== before.tabId || after.target.document_id !== before.target.document_id || after.url !== before.url) return { success: false, error: 'The evidence source changed.' }
      return results[0]?.documentId === before.target.document_id.slice(9) && results[0]?.result ? { success: true } : { success: false, error: 'The exact evidence is no longer on this page.' }
    }
    if (action === 'capture' || action === 'offers') {
      const before = await context()
      const scoped = payload as { tab_id?: unknown; research_consent_id?: unknown } | null
      const requestedTab = typeof scoped?.tab_id === 'string' ? scoped.tab_id : payload
      const approved = (await api.storage.session.get('approvedResearchConsent')).approvedResearchConsent as ResearchConsent | undefined
      // The first read is bound to the approved document.  Later reads may
      // follow a verified same-tab navigation to the selected store, so retain the tab/site
      // binding while the navigation orchestrator verifies each new document.
      const scopedApproval = typeof scoped?.research_consent_id === 'string' && approved?.consent_id === scoped.research_consent_id && sameResearchTabAndOrigin(approved, before)
      if (!(await api.storage.session.get('analysisConsent')).analysisConsent && !scopedApproval) throw new Error('Allow shopping analysis before reading the page.')
      if (requestedTab !== before.tabId) throw new Error('The active tab changed.')
      const profile = retailerProfile(before.url)
      if (!profile) throw new Error('Open a supported public search or identified product page.')
      if (action === 'capture') {
        if (!['amazon.in', 'www.amazon.in', 'flipkart.com', 'www.flipkart.com'].includes(new URL(before.url).hostname)) {
          const read = await runInDocument(before, captureStructuredProduct, [null, null, profile])
          const benefits = read?.success ? await runInDocument(before, captureShoppingBenefits, [null, null, profile]) : {}
          return read?.success && read.snapshot ? { ...read, snapshot: { ...read.snapshot, ...benefits, document_id: before.target.document_id } } : { success: false, error: 'Structured product details are unavailable.' }
        }
        const pricing = await runInDocument(before, readProductPricing)
        if (!pricing) throw new Error('Product pricing could not be read.')
        const read = await runInDocument(before, captureProduct, [pricing])
        const benefits = read?.success ? await runInDocument(before, captureShoppingBenefits, [null, null, profile]) : {}
        return read?.success && read.snapshot ? { ...read, snapshot: { ...read.snapshot, ...benefits, document_id: before.target.document_id } } : read
      }
      const offers = await runInDocument(before, extractStructuredOffers, [null, null, profile]) || []
      const candidates = await runInDocument(before, extractOfferCandidates, [null, null, profile]) || []
      const listings = await runInDocument(before, extractShoppingListings, [null, null, profile]) || []
      const visible_results = profile.search ? await runInDocument(before, extractVisibleSearchResults, [null, null, profile]) || [] : []
      const observed_at = new Date().toISOString()
      return { success: true, document_id: before.target.document_id, candidates, visible_results, listings: listings.map((item) => ({ ...item, observed_at })).filter((item) => !offers.some((offer) => offer.url === item.url)), offers: offers.map((offer) => ({ ...offer, offer_id: crypto.randomUUID(), snapshot_id: crypto.randomUUID(), observed_at })) }
    }
    if (action === 'backend') {
      const data = payload as Parameters<ElectronAPI['requestBackend']>[0]
      const requested = new URL(data.url)
      if (!['http://localhost:8000', 'http://127.0.0.1:8000'].includes(requested.origin) || requested.username || requested.password || !requested.pathname.startsWith('/v1/') ||
          !['GET', 'POST', 'PATCH', 'DELETE'].includes(data.method) || data.body !== undefined && (typeof data.body !== 'string' || new TextEncoder().encode(data.body).length > 262144)) throw new Error('Invalid backend request.')
      const token = (await api.storage.session.get('authToken')).authToken
      const headers: Record<string, string> = { Accept: 'application/json' }
      for (const [key, value] of Object.entries(data.headers || {})) {
        if (['content-type', 'x-event-id', 'x-expected-version'].includes(key.toLowerCase()) && typeof value === 'string') headers[key] = value
        if (key.toLowerCase() === 'x-shopping-cloud-opt-in' && value === 'true') headers['x-shopping-cloud-opt-in'] = value
        if (key.toLowerCase() === 'authorization' && token) headers.Authorization = `Bearer ${token}`
      }
      const response = await fetch('http://127.0.0.1:8000' + requested.pathname + requested.search, { method: data.method, headers, body: data.body, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(120000) })
      if (response.status === 204 && data.method === 'DELETE' && requested.pathname === '/v1/auth/data') await api.storage.session.set({ analysisConsent: false })
      const reader = response.body?.getReader(), chunks: Uint8Array[] = []
      const responseLimit = data.method === 'POST' && requested.pathname === '/v1/ai/voice/synthesize' ? 1400000 : 1048576
      let size = 0
      if (reader) try { while (true) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength; if (size > responseLimit) throw new Error('Backend response is too large.'); chunks.push(part.value) } } finally { await reader.cancel().catch(() => {}) }
      const bytes = new Uint8Array(size); let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
      return { status: response.status, headers: { 'content-type': response.headers.get('content-type') || 'application/json' }, body: new TextDecoder().decode(bytes) }
    }
    throw new Error('Unsupported extension request.')
  }
  return { handle, conversationTurn }
}

/** Scoped, low-privilege content-script audio bridge: no tokens are returned to the page. */
export function trustedOrbVoiceSender(sender: chrome.runtime.MessageSender, extensionId: string): boolean {
  if (sender.id !== extensionId || sender.frameId !== 0 || !sender.tab?.id || !sender.url) return false
  try {
    const u = new URL(sender.url)
    const allowed = new Set(['amazon.in','www.amazon.in','flipkart.com','www.flipkart.com','www.myntra.com','www.ajio.com','www.nykaafashion.com','www.tatacliq.com','in.puma.com','www.nike.com','www.adidas.co.in','www.croma.com','www.reliancedigital.in','www.nykaa.com','www.ikea.com','www.bigbasket.com','www.crossword.in','www.pepperfry.com','www.urbanladder.com','hamleys.in','www.decathlon.in'])
    return u.protocol === 'https:' && !u.port && allowed.has(u.hostname) && sender.tab.url === sender.url
  } catch { return false }
}

/** The side panel and the page orb are two views of one worker-owned session. */
export function trustedAssistantSender(sender: chrome.runtime.MessageSender, extensionId: string): boolean {
  return trustedPanel(sender, extensionId) || trustedOrbVoiceSender(sender, extensionId)
}

const assistantActions = new Set([
  'orbVoiceStatus', 'orbVoiceTranscribe',
  'orbConversationStart', 'orbConversationTurn', 'orbConversationCancel', 'orbConversationTranscript',
  'orbMailStatus', 'orbMailConnect', 'orbMailDisconnect', 'orbMailAssist', 'orbMailBrowser',
  'orbShoppingResearch', 'orbShoppingResearchStatus',
  'orbShoppingResearchConsentPrepare', 'orbShoppingResearchConsentDecision',
  'orbInteractiveShopping',
])

/** Keep the privileged listener's action allowlist testable and explicit. */
export function isAssistantAction(action: unknown): action is string {
  return typeof action === 'string' && assistantActions.has(action)
}

type MailConnectionState = 'disabled' | 'configuration_error' | 'disconnected' | 'connecting' | 'connected' | 'expired_authorization' | 'invalid_authorization'
type WorkerMailConnection = { configured: boolean; connected: boolean; email: string | null; sending_enabled: false; state: MailConnectionState; error_code: string | null }

type ConversationCheckpoint = { conversation_id: string; version: number }
type TranscriptEntry = { id: string; role: 'user' | 'assistant'; text: string; version: number; created_at: number }
type StoredTranscript = { conversation_id: string; entries: TranscriptEntry[] }
const TRANSCRIPT_KEY = 'saarthiConversationTranscript'

function validCheckpoint(value: unknown): value is ConversationCheckpoint {
  const candidate = value as Partial<ConversationCheckpoint> | null
  return !!candidate && typeof candidate.conversation_id === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(candidate.conversation_id) && typeof candidate.version === 'number' && Number.isSafeInteger(candidate.version) && candidate.version >= 0
}

function validTranscriptEntry(value: unknown): value is TranscriptEntry {
  const candidate = value as Partial<TranscriptEntry> | null
  return !!candidate && typeof candidate.id === 'string' && /^[a-zA-Z0-9_.:-]{1,120}$/.test(candidate.id) && (candidate.role === 'user' || candidate.role === 'assistant') && typeof candidate.text === 'string' && candidate.text.trim().length > 0 && candidate.text.length <= 2000 && typeof candidate.version === 'number' && Number.isSafeInteger(candidate.version) && candidate.version >= 0 && typeof candidate.created_at === 'number' && Number.isSafeInteger(candidate.created_at) && candidate.created_at > 0
}

/** Browser-session-only transcript for the active durable conversation.  It
 * stores rendered user/assistant text, never tokens, raw page DOM, or audio. */
async function handleConversationTranscript(payload: unknown): Promise<unknown> {
  const data = payload as { operation?: unknown; conversation?: unknown; entry?: unknown } | null
  const operation = data?.operation
  const stored = await chrome.storage.session.get(['saarthiSharedConversation', TRANSCRIPT_KEY])
  const shared = stored.saarthiSharedConversation
  if (!validCheckpoint(shared)) return { conversation: null, entries: [] }
  const transcript = stored[TRANSCRIPT_KEY] as StoredTranscript | undefined
  if (operation === 'get') {
    return { conversation: shared, entries: transcript?.conversation_id === shared.conversation_id && Array.isArray(transcript.entries) ? transcript.entries.filter(validTranscriptEntry).slice(-40) : [] }
  }
  if (operation !== 'append' || !validCheckpoint(data?.conversation) || data.conversation.conversation_id !== shared.conversation_id || !validTranscriptEntry(data?.entry)) throw new Error('Conversation transcript is stale.')
  const entry = data.entry
  // A response cannot be recorded for a future conversation version.
  if (entry.version > shared.version) throw new Error('Conversation transcript is stale.')
  const entries = transcript?.conversation_id === shared.conversation_id && Array.isArray(transcript.entries) ? transcript.entries.filter(validTranscriptEntry) : []
  if (!entries.some((item) => item.id === entry.id)) entries.push(entry)
  entries.sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id))
  await chrome.storage.session.set({ [TRANSCRIPT_KEY]: { conversation_id: shared.conversation_id, entries: entries.slice(-40) } satisfies StoredTranscript })
  return { conversation: shared, entries: entries.slice(-40) }
}

export function mailConnectionStatusMessage(status: WorkerMailConnection): string {
  if (status.state === 'configuration_error') return 'Gmail is enabled but its server-side OAuth configuration is incomplete.'
  if (status.state === 'disabled' || !status.configured) return 'Gmail is not configured on this backend.'
  if (status.state === 'connecting') return 'Google authorization is in progress. Finish the Google consent window, then check again.'
  if (status.state === 'expired_authorization') return 'The Gmail connection expired. Reconnect Gmail to continue.'
  if (status.state === 'invalid_authorization') return 'The saved Gmail connection is invalid. Reconnect Gmail to continue.'
  if (!status.connected) return 'Gmail is not connected.'
  return status.email ? `Connected: ${status.email}` : 'Gmail is connected.'
}

/** Never surface a provider response body, OAuth detail, or credential hint. */
export function mailFailureMessage(status: number, raw: string): string {
  let code = ''
  if (raw.length <= 16384) {
    try {
      const parsed = JSON.parse(raw) as { detail?: { code?: unknown }; error?: { code?: unknown } }
      const value = parsed.detail?.code ?? parsed.error?.code
      if (typeof value === 'string' && /^[A-Z_]{3,80}$/.test(value)) code = value
    } catch { /* The HTTP class below remains a safe fallback. */ }
  }
  const messages: Record<string, string> = {
    MAIL_WRITING_UNAVAILABLE: 'The writing model is unavailable. No new draft was saved. Retry later; your selected email is retained.',
    MAIL_NOT_CONFIGURED: 'Gmail is not configured on this backend.',
    MAIL_CONFIGURATION_INVALID: 'Gmail is enabled but its server-side OAuth configuration is incomplete.',
    MAIL_NOT_CONNECTED: 'Gmail is not connected.',
    MAIL_CONNECTION_INVALID: 'The Gmail connection needs to be reconnected.',
    MAIL_TOKEN_REFRESH_FAILED: 'The Gmail connection expired. Reconnect Gmail to continue.',
    MAIL_SELECTION_REQUIRED: 'Choose one of the listed emails first.',
    MAIL_THREAD_UNAVAILABLE: 'That Gmail thread is no longer available. List or search again.',
    MAIL_API_FAILED: 'Gmail could not complete that request. Retry later.',
    MAIL_API_INVALID_RESPONSE: 'Gmail returned an unexpected response. Retry later.',
    MAIL_OAUTH_UNAVAILABLE: 'Google authorization is temporarily unavailable. Retry later.',
    MAIL_API_UNAVAILABLE: 'Gmail is temporarily unavailable. Retry later.',
  }
  if (messages[code]) return messages[code]
  if (status === 401 || status === 403) return 'Saarthi account authentication expired. Start a new session and retry.'
  if (status >= 500) return 'Gmail status is temporarily unavailable. Retry later.'
  return 'Gmail status could not be checked.'
}

/** Only a small backend error-code allowlist reaches the user; never relay server text. */
export function localVoiceFailureMessage(status: number, raw: string): string {
  let code = ''
  if (raw.length <= 16384) {
    try {
      const parsed = JSON.parse(raw) as { error?: { code?: unknown } }
      if (typeof parsed.error?.code === 'string' && /^[A-Z_]{3,80}$/.test(parsed.error.code)) code = parsed.error.code
    } catch {}
  }
  const messages: Record<string, string> = {
    LOCAL_VOICE_STATUS_UNAVAILABLE: 'Local Whisper readiness is unavailable. Check the local model setup and backend logs.',
    LOCAL_TRANSCRIPTION_UNAVAILABLE: 'Local Whisper transcription is unavailable. Check the local model setup.',
    LOCAL_TRANSCRIPTION_FAILED: 'Local Whisper transcription failed locally. Check the backend logs before retrying.',
  }
  return messages[code] || `Local Whisper API returned HTTP ${status}`
}

/** Translate only stable runtime codes; backend internals never reach the panel. */
export function runtimeFailureMessage(status: number, raw: string): string {
  let code = ''
  if (raw.length <= 65536) {
    try {
      const parsed = JSON.parse(raw) as { error?: { code?: unknown } }
      if (typeof parsed.error?.code === 'string' && /^[A-Z_]{3,80}$/.test(parsed.error.code)) code = parsed.error.code
    } catch { /* HTTP fallback below is intentionally generic. */ }
  }
  const messages: Record<string, string> = {
    RUNTIME_PLAN_INVALID: 'Saarthi could not prepare that store research. No site was opened. Please choose a supported site again.',
    RUNTIME_UNAVAILABLE: 'Saarthi is temporarily unavailable. No site was opened; retry this turn.',
    STALE_CONVERSATION_VERSION: 'That conversation turn is outdated. Please retry.',
    RATE_LIMITED: 'Saarthi is busy right now. Please retry later.',
  }
  return messages[code] || `Local AI runtime returned HTTP ${status}`
}

// The Side Panel's initial Gmail status check and Brain startup can happen at
// the same time. Serializing first-time registration prevents them from
// creating two local users, one of which would not own the Gmail connection.
let workerAuthRegistration: Promise<string> | null = null
async function ensureWorkerAuthToken(register: () => Promise<string>) {
  const stored = (await chrome.storage.session.get('authToken')).authToken
  if (typeof stored === 'string' && stored.length >= 20) return stored
  if (!workerAuthRegistration) {
    workerAuthRegistration = (async () => {
      const current = (await chrome.storage.session.get('authToken')).authToken
      if (typeof current === 'string' && current.length >= 20) return current
      const token = await register()
      if (!token || token.length < 20) throw new Error('Local account registration did not return a valid token')
      await chrome.storage.session.set({ authToken: token })
      return token
    })()
  }
  const pending = workerAuthRegistration
  try { return await pending }
  finally { if (workerAuthRegistration === pending) workerAuthRegistration = null }
}

async function handleOrbVoice(action: string, payload: unknown): Promise<unknown> {
  const base = 'http://127.0.0.1:8000'
  // Existing auth token is scoped to the trusted worker; no token crosses to content scripts.
  const token = await ensureWorkerAuthToken(async () => {
    const registration = await fetch(base+'/v1/auth/register', {method:'POST',headers:{'content-type':'application/json','accept':'application/json'},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000)})
    if (!registration.ok) throw new Error('Local account registration failed (HTTP '+registration.status+')')
    return (await registration.json() as {access_token?: string}).access_token || ''
  })
  const path = action === 'orbVoiceStatus' ? '/v1/ai/voice/status' : '/v1/ai/voice/transcribe'
  let body: string | undefined
  if (action === 'orbVoiceTranscribe') {
    const data = payload as {audio_base64?:unknown;content_type?:unknown} | null
    if (!data || typeof data.audio_base64 !== 'string' || data.audio_base64.length < 60 || data.audio_base64.length > 230000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.audio_base64) ||
      !['audio/webm','audio/wav','audio/ogg'].includes(data.content_type as string)) throw new Error('Invalid or oversized voice recording')
    body = JSON.stringify({audio_base64:data.audio_base64,content_type:data.content_type})
  }
  const response = await fetch(base+path, {method:body?'POST':'GET', headers:{'content-type':'application/json','accept':'application/json','authorization':'Bearer '+token},body,credentials:'omit',redirect:'error',signal:AbortSignal.timeout(120000)})
  if (response.status===401) {await chrome.storage.session.remove('authToken');throw new Error('Local voice authentication expired; retry')}
  if (!response.ok) throw new Error(localVoiceFailureMessage(response.status, await response.text()))
  if (Number(response.headers.get('content-length'))>16384) throw new Error('Unexpected large voice response')
  const text=await response.text()
  if (text.length>16384) throw new Error('Voice response too long')
  const value=JSON.parse(text) as {text?:unknown}
  if (action==='orbVoiceTranscribe' && (typeof value.text!=='string'||value.text.length>6000)) throw new Error('Invalid Whisper response')
  return value
}

/** The orb can only advance the same authenticated durable runtime used by the panel.
 * Content scripts never receive bearer tokens or provider credentials. */
async function handleOrbConversation(action: string, payload: unknown): Promise<unknown> {
  if (action === 'orbConversationTranscript') return handleConversationTranscript(payload)
  const base = 'http://127.0.0.1:8000'
  const fetchRuntime = async (path: string, init: RequestInit, stage: 'registration' | 'runtime') => {
    try {
      return await fetch(base + path, init)
    } catch (error) {
      const timeout = error instanceof DOMException && error.name === 'TimeoutError'
      console.warn('[Saarthi runtime bridge] transport_failure', {
        stage,
        category: timeout ? 'timeout' : 'network',
      })
      throw new Error(timeout
        ? 'Local AI runtime timed out. No shopping response was received; retry once the backend is ready.'
        : 'Cannot reach the local AI runtime. Check that the backend is running on 127.0.0.1:8000.')
    }
  }
  const token = await ensureWorkerAuthToken(async () => {
    const registration = await fetchRuntime('/v1/auth/register', {
      method: 'POST', headers: {'content-type': 'application/json', accept: 'application/json'},
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000),
    }, 'registration')
    if (!registration.ok) throw new Error('Local account registration failed (HTTP ' + registration.status + ')')
    const data = await registration.json() as {access_token?: string}
    return data.access_token || ''
  })
  const request = async (path: string, method: 'GET' | 'POST', body?: unknown) => {
    const response = await fetchRuntime(path, {
      method,
      headers: {'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + token},
      body: body === undefined ? undefined : JSON.stringify(body), credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(120000),
    }, 'runtime')
    if (response.status === 401) { await chrome.storage.session.remove('authToken'); throw new Error('Local AI authentication expired; start again') }
    const raw = await response.text()
    if (raw.length > 65536) throw new Error('AI runtime response is too large')
    if (!response.ok) {
      throw new Error(runtimeFailureMessage(response.status, raw))
    }
    try { return JSON.parse(raw) as Record<string, unknown> } catch { throw new Error('Local AI runtime returned invalid JSON') }
  }
  if (action === 'orbConversationStart') {
    console.info('[Saarthi voice bridge] runtime_start_request')
    const capabilities = await request('/v1/ai/capabilities', 'GET')
    const provider = capabilities.provider
    if (!['mock', 'chat', 'local'].includes(provider as string)) throw new Error('AI runtime provider is unavailable')
    const shared = (await chrome.storage.session.get('saarthiSharedConversation')).saarthiSharedConversation
    if (validCheckpoint(shared)) {
      try {
        const existing = await request('/v1/ai/conversations/' + encodeURIComponent(shared.conversation_id), 'GET')
        if (typeof existing.conversation_id === 'string' && Number.isSafeInteger(existing.version) && existing.status !== 'cancelled') {
          console.info('[Saarthi voice bridge] runtime_resumed', { version: existing.version })
          return existing
        }
      } catch { /* A stale checkpoint is replaced only by a newly created session below. */ }
      await chrome.storage.session.remove(['saarthiSharedConversation', TRANSCRIPT_KEY])
    }
    const created = await request('/v1/sessions', 'POST', {})
    if (typeof created.id !== 'string') throw new Error('AI session creation returned invalid data')
    const reply = await request('/v1/ai/sessions/' + encodeURIComponent(created.id) + '/conversation', 'POST', {language: 'en'})
    if (typeof reply.conversation_id !== 'string' || !Number.isSafeInteger(reply.version)) throw new Error('AI conversation start returned invalid data')
    console.info('[Saarthi voice bridge] runtime_started', {provider, version: reply.version})
    await chrome.storage.session.set({ saarthiSharedConversation: { conversation_id: reply.conversation_id, version: reply.version }, [TRANSCRIPT_KEY]: { conversation_id: reply.conversation_id, entries: [] } satisfies StoredTranscript })
    return {...reply, provider}
  }
  const data = payload as {text?: unknown; conversation?: {conversation_id?: unknown; version?: unknown}} | null
  const conversationId = data?.conversation?.conversation_id
  const version = data?.conversation?.version
  if (typeof conversationId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(conversationId) || !Number.isSafeInteger(version) || (version as number) < 0) throw new Error('Voice conversation is stale; start a new conversation')
  if (action === 'orbConversationTurn') {
    const text = typeof data?.text === 'string' ? data.text.trim() : ''
    if (!text || text.length > 2000) throw new Error('Voice transcript is invalid')
    const eventId = crypto.randomUUID ? crypto.randomUUID() : 'voice-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10)
    console.info('[Saarthi voice bridge] runtime_turn_request', {event_id: eventId, expected_version: version})
    const reply = await request('/v1/ai/conversations/' + encodeURIComponent(conversationId) + '/events', 'POST', {event_id: eventId, expected_version: version, kind: 'text', message: text})
    if (typeof reply.conversation_id !== 'string' || !Number.isSafeInteger(reply.version)) throw new Error('AI conversation turn returned invalid data')
    await chrome.storage.session.set({ saarthiSharedConversation: { conversation_id: reply.conversation_id, version: reply.version } })
    console.info('[Saarthi voice bridge] runtime_turn_reply', {event_id: eventId, version: reply.version, status: reply.status})
    return reply
  }
  if (action === 'orbConversationCancel') {
    const eventId = crypto.randomUUID ? crypto.randomUUID() : 'voice-cancel-' + Date.now()
    const reply = await request('/v1/ai/conversations/' + encodeURIComponent(conversationId) + '/events', 'POST', {event_id: eventId, expected_version: version, kind: 'cancel', message: 'Voice conversation stopped'})
    await chrome.storage.session.remove('saarthiSharedConversation')
    return reply
  }
  throw new Error('Unsupported voice conversation request')
}

/** Mail commands/settings are accepted only from the trusted assistant; Gmail OAuth tokens stay server-side. */
async function handleOrbMail(action: string, payload: unknown): Promise<unknown> {
  if (!['orbMailStatus', 'orbMailConnect', 'orbMailDisconnect', 'orbMailAssist'].includes(action)) throw new Error('Unsupported Mail request')
  const base = 'http://127.0.0.1:8000'
  const backendFetch = async (path: string, init: RequestInit, label: string) => {
    try { return await fetch(base + path, init) }
    catch (error) {
      const timeout = error instanceof DOMException && error.name === 'TimeoutError'
      console.warn('[Saarthi mail bridge] transport_failure', { label, category: timeout ? 'timeout' : 'network' })
      throw new Error(timeout ? 'Gmail request timed out before the local backend replied.' : 'Cannot reach the local AI backend for Gmail. Check that it is running on 127.0.0.1:8000.')
    }
  }
  const token = await ensureWorkerAuthToken(async () => {
    const registration = await backendFetch('/v1/auth/register', { method: 'POST', headers: {'content-type':'application/json',accept:'application/json'}, credentials:'omit', redirect:'error', signal:AbortSignal.timeout(15000) }, 'registration')
    if (!registration.ok) throw new Error('Local account registration failed (HTTP ' + registration.status + ')')
    const data = await registration.json() as {access_token?: string}
    return data.access_token || ''
  })
  const request = async (path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown) => backendFetch(path, {
    method, headers:{'content-type':'application/json',accept:'application/json',authorization:'Bearer ' + token},
    body: body === undefined ? undefined : JSON.stringify(body), credentials:'omit', redirect:'error', signal:AbortSignal.timeout(120000),
  }, 'mail')
  if (action === 'orbMailStatus') {
    const response = await request('/v1/mail/connect', 'GET')
    const raw = await response.text()
    if (raw.length > 16384) throw new Error('Gmail status response is too large')
    if (!response.ok) throw new Error(mailFailureMessage(response.status, raw))
    let value: { configured?: unknown; connected?: unknown; email?: unknown; sending_enabled?: unknown; state?: unknown; error_code?: unknown }
    try { value = JSON.parse(raw) as typeof value } catch { throw new Error('Gmail status response was invalid') }
    const states = new Set<MailConnectionState>(['disabled','configuration_error','disconnected','connecting','connected','expired_authorization','invalid_authorization'])
    if (typeof value.configured !== 'boolean' || typeof value.connected !== 'boolean' || (value.email !== null && typeof value.email !== 'string') || value.sending_enabled !== false || typeof value.state !== 'string' || !states.has(value.state as MailConnectionState) || (value.error_code !== null && typeof value.error_code !== 'string')) throw new Error('Gmail status response was invalid')
    const status: WorkerMailConnection = { configured: value.configured, connected: value.connected, email: value.email as string | null, sending_enabled: false, state: value.state as MailConnectionState, error_code: value.error_code as string | null }
    return status
  }
  if (action === 'orbMailConnect') {
    const response = await request('/v1/mail/connect', 'POST')
    const raw = await response.text()
    if (raw.length > 16384) throw new Error('Gmail connection response is too large')
    if (!response.ok) throw new Error(mailFailureMessage(response.status, raw))
    let value: { authorization_url?: unknown }
    try { value = JSON.parse(raw) as typeof value } catch { throw new Error('Gmail connection response was invalid') }
    if (typeof value.authorization_url !== 'string' || !/^https:\/\/accounts\.google\.com\//.test(value.authorization_url) || value.authorization_url.length > 4096) throw new Error('Gmail connection response was invalid')
    return { authorization_url: value.authorization_url }
  }
  if (action === 'orbMailDisconnect') {
    const response = await request('/v1/mail/connect', 'DELETE')
    const raw = await response.text()
    if (raw.length > 16384) throw new Error('Gmail disconnect response is too large')
    if (!response.ok) throw new Error(mailFailureMessage(response.status, raw))
    return { disconnected: true }
  }
  const data = payload as {message?: unknown; compose_id?: unknown; compose_browser_verified?: unknown} | null
  const message = typeof data?.message === 'string' ? data.message.trim() : ''
  if (!message || message.length > 2000) throw new Error('Mail request is invalid')
  const previous = (await chrome.storage.session.get('mailSkillVersion')).mailSkillVersion
  const expected_version = Number.isSafeInteger(previous) && (previous as number) >= 0 ? previous : undefined
  const request_id = crypto.randomUUID ? crypto.randomUUID() : 'mail-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10)
  const mailSession = (await chrome.storage.session.get(GMAIL_BROWSER_SESSION_KEY))[GMAIL_BROWSER_SESSION_KEY] as GmailBrowserSession | undefined
  const composeId = typeof data?.compose_id === 'string' ? data.compose_id : mailSession?.active_composer?.compose_id
  const composeBrowserVerified = data?.compose_browser_verified === true
  const response = await request('/v1/mail/assist', 'POST', {request_id,message,expected_version, ...(composeId ? {compose_id: composeId} : {}), ...(composeBrowserVerified ? {compose_browser_verified: true} : {})})
  const raw = await response.text()
  if (raw.length > 131072) throw new Error('Mail response is too large')
  if (!response.ok) {
    throw new Error(mailFailureMessage(response.status, raw))
  }
  const reply = JSON.parse(raw) as {version?: unknown}
  if (!Number.isSafeInteger(reply.version) || (reply.version as number) < 0) throw new Error('Mail service returned invalid context')
  await chrome.storage.session.set({mailSkillVersion: reply.version})
  console.info('[Saarthi mail bridge] receipt-backed reply', {request_id, version: reply.version})
  return reply
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  const controller = createExtensionController(chrome)
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message && isAssistantAction(message.action)) {
      if (!trustedAssistantSender(sender, chrome.runtime.id)) { respond({ok:false,error:'Untrusted assistant sender.'}); return false }
      if (message.action === 'orbConversationCancel') void controller.handle('researchCancel', null)
      const handler = message.action === 'orbShoppingResearch' ? () => controller.handle('research', message.payload) : message.action === 'orbShoppingResearchConsentPrepare' ? () => controller.handle('researchConsentPrepare', message.payload) : message.action === 'orbShoppingResearchConsentDecision' ? () => controller.handle('researchConsentDecision', message.payload) : message.action === 'orbShoppingResearchStatus' ? () => controller.handle('researchStatus', null) : message.action === 'orbInteractiveShopping' ? () => controller.handle('interactiveShopping', message.payload) : message.action === 'orbMailBrowser' ? () => controller.handle('gmailBrowser', message.payload) : message.action.startsWith('orbMail') ? handleOrbMail : message.action.startsWith('orbConversation') ? handleOrbConversation : handleOrbVoice
      const operation = () => handler(message.action, message.payload)
      void (message.action === 'orbConversationTurn' ? controller.conversationTurn(operation) : operation()).then(value=>respond({ok:true,value}), (error:Error)=>respond({ok:false,error:error.message||'Local voice request failed'}))
      return true
    }
    if (!trustedPanel(sender, chrome.runtime.id) || !message || typeof message.action !== 'string') { respond({ ok: false, error: 'Untrusted extension sender.' }); return false }
    void controller.handle(message.action, message.payload).then((value) => respond({ ok: true, value }), (error: Error) => respond({ ok: false, error: error.message || 'Extension request failed.' }))
    return true
  })
}
