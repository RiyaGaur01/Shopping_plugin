import { useEffect, useRef, useState, type FormEvent } from 'react'
import { SaarthiAvatar } from '../src/components/saarthi/SaarthiAvatar'
import { apiClient, type MailConnectionStatus, type MailSkillReply } from '../src/services/apiClient'
import { VoiceConversation, VOICE_GREETING, createLocalVoiceIO, type VoiceState } from '../src/services/voiceConversation'
import type { RuntimeReply } from '../src/types/assistant'
import type { AgentRunState } from '../src/types/agentEvents'
import { AssistantTurns } from '../src/services/assistantTurns'

type ConversationRef = { conversation_id: string; version: number }
type TranscriptMessage = { id: string; role: 'user' | 'assistant'; text: string; version: number; created_at: number }
type TranscriptSnapshot = { conversation: ConversationRef | null; entries: TranscriptMessage[] }
type Consent = { consent_id: string; research_origin: string; research_origins?: string[]; conversation_id: string; version: number }
type Activity = { kind?: string; detail?: string }
type MailConnectReply = { authorization_url: string }
type GmailBrowserReply = { status: 'opened' | 'thread_opened' | 'composer_opened' | 'scrolled' | 'cancelled'; message: string; tab_id: number; compose_id?: string }
type InteractiveShoppingReply = { handled: boolean; status?: string; message?: string; activity?: Activity[]; reply?: RuntimeReply; interactive_results?: ObservedShoppingResult[] }
type ObservedShoppingResult = { result_id: string; title: string | null; price: string | null; currency: string | null }

const shoppingCue = /\b(?:amazon|myntra|flipkart|tatacliq|ajio|nykaa|shopping|shop|buy|lehenga|sneakers?|shoes?|headphones?|purse|handbag)\b/i
// Once the user starts a Mail task, short natural continuations (for example
// “I'll respond tomorrow”) stay in that bounded skill unless they explicitly
// introduce shopping. This prevents a pending reply from falling into Brain's
// shopping route merely because it omits the word “email”.
const browserCommand = (text: string) => /^(?:please\s+)?(?:scroll\b|show me more products\b|show (?:the|its) description\b|read (?:the|its) description\b|tell me about this product\b|what is (?:its|the) price\b|go back\b|go forward\b|go to (?:the )?previous page\b|back to results\b|refresh (?:this |the )?page\b|reload (?:this |the )?page\b|next page\b|previous page\b|open (?:the )?(?:first|second|third|fourth|fifth|[1-5](?:st|nd|rd|th)?)\s+(?:option|product|item)\b|show me (?:the )?(?:first|second|third|fourth|fifth|[1-5](?:st|nd|rd|th)?)\s+(?:option|product|item)\b|add\b.*\b(?:cart|basket)\b|put\b.*\bbasket\b)/i.test(text.trim())
const mailCommand = (text: string, continuing = false) => /\b(?:gmail|email|emails|inbox|mail|draft|reply|summari[sz]e|summary)\b/i.test(text) || (continuing && !shoppingCue.test(text) && !browserCommand(text))
const newMailCompose = (text: string) => /\b(?:compose|write|create|draft)\s+(?:(?:a|an|new)\s+)?(?:e-?mail|mail)\b/i.test(text) && !/\b(?:reply|forward)\b/i.test(text)
const reopenMailDraft = (text: string) => /\b(?:open|show|display)\s+(?:(?:my|the)\s+)?(?:draft|draft email|email draft|email you just wrote|the email you just wrote)\b/i.test(text)
const supportedStore = (url: string) => /https:\/\/(?:www\.)?(?:amazon\.in|flipkart\.com|myntra\.com|ajio\.com|tatacliq\.com|nykaafashion\.com)\b/i.test(url)
const internalPage = (url: string) => /^(?:chrome|edge):\/\//i.test(url)

async function rpc<T>(action: string, payload?: unknown): Promise<T> {
  const response = await chrome.runtime.sendMessage({ action, payload })
  if (!response?.ok) throw new Error(response?.error || 'The Saarthi worker is unavailable.')
  return response.value as T
}

function runtimeRef(reply: RuntimeReply): ConversationRef {
  return { conversation_id: reply.conversation_id, version: reply.version }
}

function mailStatusMessage(status: MailConnectionStatus): string {
  if (status.state === 'configuration_error') return 'Gmail is enabled but its server-side OAuth configuration is incomplete.'
  if (status.state === 'disabled' || !status.configured) return 'Gmail is not configured on this backend.'
  if (status.state === 'connecting') return 'Google authorization is in progress. Finish the Google consent window, then check again.'
  if (status.state === 'expired_authorization') return 'The Gmail connection expired. Reconnect Gmail to continue.'
  if (status.state === 'invalid_authorization') return 'The saved Gmail connection is invalid. Reconnect Gmail to continue.'
  if (status.connected) return `Connected: ${status.email || 'Gmail account'}`
  return 'Gmail is not connected.'
}

/** The worker re-reads and validates the durable Brain plan before consent.
 * The panel must not hide an otherwise actionable proposal merely because an
 * optional presentation field was omitted from a reply. */
function needsResearchConsent(reply: Pick<RuntimeReply, 'status' | 'work_ids' | 'research_scope'>): boolean {
  if (reply.status !== 'ready_for_search' || reply.work_ids.length === 0) return false
  if (reply.research_scope === 'selected_store') return reply.work_ids.length === 1
  return reply.research_scope === 'cross_store_comparison' && reply.work_ids.length >= 2 && reply.work_ids.length <= 4
}

export function SidePanelAssistant() {
  const [reply, setReply] = useState<RuntimeReply | null>(null)
  const [messages, setMessages] = useState<TranscriptMessage[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('Ready. Type or use the orb to begin.')
  const [context, setContext] = useState('Checking the active tab…')
  const [consent, setConsent] = useState<Consent | null>(null)
  const [activity, setActivity] = useState<Activity[]>([])
  const [observedResults, setObservedResults] = useState<ObservedShoppingResult[]>([])
  const [voiceState, setVoiceState] = useState<VoiceState>({ enabled: false, phase: 'idle', transcript: '', message: 'Microphone is off.' })
  const [mail, setMail] = useState<MailConnectionStatus | null>(null)
  const [mailStatus, setMailStatus] = useState('')
  const [mailReply, setMailReply] = useState<MailSkillReply | null>(null)
  const [mailBusy, setMailBusy] = useState(false)
  const voice = useRef<VoiceConversation | null>(null)
  const voiceStarting = useRef(false)
  const current = useRef<ConversationRef | null>(null)
  const mounted = useRef(true)
  const mailConversationActive = useRef(false)
  const turns = useRef(new AssistantTurns())
  const sessionEpoch = useRef(0)
  const submitLatest = useRef<(text: string) => Promise<string>>(async () => '')
  const [domain, setDomain] = useState<'shopping' | 'mail'>('shopping')
  const switchDomain = (next: 'shopping' | 'mail') => {
    mailConversationActive.current = next === 'mail'
    setDomain(next)
    if (current.current) void chrome.storage.session.set({ saarthiPanelTask: { conversation_id: current.current.conversation_id, domain: next } })
  }
  const allowResearchButton = useRef<HTMLButtonElement | null>(null)

  const addMessage = (conversation: ConversationRef, entry: Omit<TranscriptMessage, 'version' | 'created_at'> & Partial<Pick<TranscriptMessage, 'version' | 'created_at'>>) => {
    const next: TranscriptMessage = { ...entry, version: entry.version ?? conversation.version, created_at: entry.created_at ?? Date.now() }
    setMessages((items) => items.some((item) => item.id === next.id) ? items : [...items, next].sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id)).slice(-40))
    void rpc('orbConversationTranscript', { operation: 'append', conversation, entry: next }).catch(() => {
      // The conversation itself remains durable; transcript storage is a
      // privacy-scoped UI aid and must not turn a completed turn into an error.
    })
  }

  const saveRuntime = (next: RuntimeReply, { showMessage = true }: { showMessage?: boolean } = {}) => {
    current.current = runtimeRef(next)
    setReply(next)
    const text = next.speech_text || next.message
    if (showMessage && text) addMessage(runtimeRef(next), { id: `assistant:${next.conversation_id}:${next.version}`, role: 'assistant', text })
    setStatus(needsResearchConsent(next) ? 'Research proposal ready. Review its scope before allowing it.' : next.message || 'Reply ready.')
  }

  const begin = async ({ showGreeting = true }: { showGreeting?: boolean } = {}) => {
    const epoch = sessionEpoch.current
    const next = await rpc<RuntimeReply>('orbConversationStart')
    if (!mounted.current || epoch !== sessionEpoch.current) throw new Error('Session ended before startup completed.')
    // Voice starts an empty session, but a typed substantive turn starts the
    // same backend session internally and must not insert a greeting after it.
    if (mounted.current) saveRuntime(next, { showMessage: showGreeting })
    return next
  }

  const prepareConsent = async (next: RuntimeReply) => {
    if (!needsResearchConsent(next)) return
    setActivity([{ kind: 'requested', detail: 'Research proposal received. Preparing the selected-store approval.' }])
    const prepared = await rpc<{ status: string; consent: Consent; work_count: number }>('orbShoppingResearchConsentPrepare', { conversation: runtimeRef(next) })
    if (prepared.status !== 'awaiting_consent') throw new Error('Research consent could not be prepared.')
    setConsent(prepared.consent)
    setActivity([
      { kind: 'requested', detail: 'Research proposal received for the selected store.' },
      { kind: 'requested', detail: 'Consent prepared. No browser page has been read.' },
    ])
    const approvedStores = (prepared.consent.research_origins?.length ? prepared.consent.research_origins : [prepared.consent.research_origin]).map((origin) => new URL(origin).hostname).join(' and ')
    setStatus(`Approval required before Saarthi opens ${approvedStores}. No page content has been inspected.`)
  }

  const syncMailBrowser = async (result: NonNullable<MailSkillReply['result']>, live: () => boolean = () => true) => {
    let connection = mail
    if (!connection?.connected || !connection.email) {
      connection = await rpc<MailConnectionStatus>('orbMailStatus')
      setMail(connection)
    }
    if (!live()) return null
    if (!connection.connected || !connection.email) throw new Error(mailStatusMessage(connection))
    if (result.tool === 'list_recent_emails' || result.tool === 'search_emails') {
      setStatus('Opening Gmail in Chrome…')
      const browser = await rpc<GmailBrowserReply>('orbMailBrowser', { operation: 'open_inbox', expected_email: connection.email, items: result.emails.map((email) => ({ message_id: email.message_id, thread_id: email.thread_id, subject: email.subject })) })
      setActivity((items) => [...items, { kind: 'executed', detail: browser.message }].slice(-24))
      return browser
    }
    if (result.tool === 'read_email_thread' && result.thread_id) {
      setStatus('Opening the selected Gmail thread in Chrome…')
      const browser = await rpc<GmailBrowserReply>('orbMailBrowser', { operation: 'open_thread', expected_email: connection.email, thread_id: result.thread_id })
      setActivity((items) => [...items, { kind: 'verified', detail: browser.message }].slice(-24))
      return browser
    }
    if ((result.tool === 'create_draft' || result.tool === 'update_draft') && result.draft_id && result.draft_message_id && result.draft_preview && result.subject) {
      setStatus('Opening the saved unsent Gmail draft for visible verification…')
      // A new-message draft has no Gmail thread yet. Establish the verified
      // account/browser session first; the subsequent opener still matches
      // only the exact API-returned draft message identity.
      if (!result.thread_id) await rpc<GmailBrowserReply>('orbMailBrowser', { operation: 'open_inbox', expected_email: connection.email!, items: [] })
      const browser = await rpc<GmailBrowserReply>('orbMailBrowser', { operation: 'open_draft', expected_email: connection.email, thread_id: result.thread_id, draft_id: result.draft_id, draft_message_id: result.draft_message_id, expected_body: result.draft_preview, expected_recipient: result.recipient, expected_subject: result.subject })
      setActivity((items) => [...items, { kind: 'verified', detail: browser.message }].slice(-24))
      return browser
    }
    return null
  }

  const submit = async (raw: string): Promise<string> => {
    const text = raw.trim()
    if (!text) return ''
    const ticket = turns.current.begin()
    if (ticket === null) return ''
    const live = () => mounted.current && turns.current.current(ticket)
    setBusy(true); setDraft('')
    try {
      // Establish/resume the shared durable conversation before recording the
      // visible user turn, so a panel remount cannot attach it to another run.
      const active = current.current || await begin({ showGreeting: false })
      if (!live()) return ''
      addMessage(active, { id: `user:${crypto.randomUUID ? crypto.randomUUID() : Date.now()}`, role: 'user', text })
      const activeTab = browserCommand(text) ? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0] : undefined
      const retailerNavigation = !!activeTab?.url && supportedStore(activeTab.url) && browserCommand(text)
      if (mailConversationActive.current && !retailerNavigation && /^\s*(?:scroll|scroll down|go down)\b/i.test(text) && !shoppingCue.test(text) && domain === 'mail') {
        const connection = mail?.connected && mail.email ? mail : await rpc<MailConnectionStatus>('orbMailStatus')
        if (!live()) return ''
        if (!connection.connected || !connection.email) throw new Error(mailStatusMessage(connection))
        const browser = await rpc<GmailBrowserReply>('orbMailBrowser', { operation: 'scroll', expected_email: connection.email })
        if (!live()) return ''
        setStatus(browser.message)
        setActivity((items) => [...items, { kind: 'executed', detail: browser.message }].slice(-24))
        addMessage(active, { id: `assistant:mail-scroll:${Date.now()}`, role: 'assistant', text: browser.message })
        return browser.message
      }
      if (!retailerNavigation && mailCommand(text, mailConversationActive.current)) {
        switchDomain('mail')
        if (reopenMailDraft(text)) {
          const connection = mail?.connected && mail.email ? mail : await rpc<MailConnectionStatus>('orbMailStatus')
          if (!live()) return ''
          setMail(connection)
          if (!connection.connected || !connection.email) throw new Error(mailStatusMessage(connection))
          const browser = await rpc<GmailBrowserReply>('orbMailBrowser', { operation: 'open_last_draft', expected_email: connection.email })
          if (!live()) return ''
          mailConversationActive.current = true
          setStatus(browser.message)
          setActivity((items) => [...items, { kind: 'verified', detail: browser.message }].slice(-24))
          addMessage(active, { id: `assistant:mail-open-draft:${Date.now()}`, role: 'assistant', text: browser.message })
          return browser.message
        }
        // Verify the connected Gmail account in the visible browser before
        // sending any new draft content to the Gmail API. This opens/focuses
        // Gmail without reading the inbox; the exact saved draft is opened
        // after the API returns its provider identities.
        if (newMailCompose(text)) {
          const connection = mail?.connected && mail.email ? mail : await rpc<MailConnectionStatus>('orbMailStatus')
          if (!live()) return ''
          setMail(connection)
          if (!connection.connected || !connection.email) throw new Error(mailStatusMessage(connection))
          setStatus('Verifying the connected Gmail account in Chrome…')
          const opened = await rpc<GmailBrowserReply>('orbMailBrowser', { operation: 'open_inbox', expected_email: connection.email, items: [] })
          if (!live()) return ''
          setActivity((items) => [...items, { kind: 'verified', detail: opened.message }].slice(-24))
        }
        const result = await rpc<MailSkillReply>('orbMailAssist', { message: text })
        if (!live()) return ''
        mailConversationActive.current = result.status !== 'cancelled'
        setMailReply(result)
        let message = result.message || result.result?.message || 'Mail request completed.'
        if (result.compose_preview) {
          const preview = result.compose_preview
          const connection = mail?.connected && mail.email ? mail : await rpc<MailConnectionStatus>('orbMailStatus')
          if (!live()) return ''
          setMail(connection)
          if (!connection.connected || !connection.email) throw new Error(mailStatusMessage(connection))
          setStatus(preview.action === 'recipient' ? 'Adding the confirmed address in Gmail…' : 'Opening Gmail Compose and entering the message…')
          setActivity((items) => [...items, { kind: 'requested', detail: preview.action === 'recipient' ? 'Entering the confirmed recipient in the verified composer.' : 'Opening a fresh Gmail composer and visibly entering the subject and message.' }].slice(-24))
          const browser = await rpc<GmailBrowserReply>('orbMailBrowser', {
            operation: preview.action === 'recipient' ? 'compose_recipient' : 'compose_new',
            expected_email: connection.email,
            compose_id: preview.compose_id,
            recipient_name: preview.recipient_name,
            recipient: preview.recipient ?? null,
            subject: preview.subject,
            body: preview.body,
          })
          if (!live()) return ''
          if (preview.action === 'recipient' || preview.recipient) {
            await rpc<MailSkillReply>('orbMailAssist', { message: 'Visible Gmail composer verified.', compose_id: preview.compose_id, compose_browser_verified: true })
            if (!live()) return ''
            message = 'The email is prepared in the visible Gmail composer. It remains unsent.'
          } else {
            const name = preview.recipient_name?.trim() || 'the recipient'
            message = `I've prepared the email. What is ${name}'s email address?`
          }
          setStatus(browser.message)
          setActivity((items) => [...items, { kind: 'verified', detail: browser.message }].slice(-24))
          addMessage(active, { id: `assistant:mail-compose:${preview.compose_id}`, role: 'assistant', text: message })
          return message
        }
        addMessage(active, { id: `assistant:mail:${Date.now()}`, role: 'assistant', text: message })
        if (result.result) {
          try {
            const browser = await syncMailBrowser(result.result, live)
            if (!live()) return ''
            setStatus(browser?.message || message)
            if ((result.result.tool === 'create_draft' || result.result.tool === 'update_draft') && result.result.draft_id) {
              message += browser?.status === 'composer_opened'
                ? ` Gmail composer is open; its ${result.result.recipient ? 'recipient' : 'empty To field'}, subject, and message were verified.`
                : ' The Gmail API draft exists, but visible composer verification is incomplete.'
            }
          } catch (browserError) {
            if (!live()) return ''
            const browserMessage = browserError instanceof Error ? browserError.message : 'Gmail browser control could not be completed.'
            setActivity((items) => [...items, { kind: 'failed', detail: browserMessage }].slice(-24))
            setStatus(`${message} Gmail browser status: ${browserMessage}`)
            if ((result.result.tool === 'create_draft' || result.result.tool === 'update_draft') && result.result.draft_id) message += ' Draft saved through Gmail API, but could not open it visibly.'
          }
        } else setStatus(message)
        return message
      }
      switchDomain('shopping')
      const browserTurn = await rpc<InteractiveShoppingReply>('orbInteractiveShopping', { message: text })
      if (!live()) return ''
      if (browserTurn.handled) {
        const message = browserTurn.message || 'Browser action could not be completed.'
        if (Array.isArray(browserTurn.activity)) setActivity(browserTurn.activity)
        if (Array.isArray(browserTurn.interactive_results)) setObservedResults(browserTurn.interactive_results.slice(0, 5))
        if (browserTurn.reply) {
          saveRuntime(browserTurn.reply)
          await prepareConsent(browserTurn.reply)
          return browserTurn.reply.speech_text || message
        }
        addMessage(active, { id: `assistant:browser:${Date.now()}`, role: 'assistant', text: message })
        setStatus(message)
        return message
      }
      const next = await rpc<RuntimeReply>('orbConversationTurn', { text, conversation: active })
      if (!live()) return ''
      saveRuntime(next)
      await prepareConsent(next)
      return next.speech_text || next.message
    } catch (error) {
      if (!live()) return ''
      const message = error instanceof Error ? error.message : 'Saarthi could not process that request.'
      setStatus(message)
      const active = current.current
      if (active) addMessage(active, { id: `assistant:error:${Date.now()}`, role: 'assistant', text: message })
      return message
    } finally { if (live()) { turns.current.finish(ticket); setBusy(false) } }
  }
  useEffect(() => { submitLatest.current = submit })

  const endSession = async () => {
    sessionEpoch.current++
    voice.current?.stop(false)
    void rpc('orbMailBrowser', { operation: 'cancel_compose' }).catch(() => {})
    turns.current.cancel(); setBusy(false)
    const active = current.current
    setConsent(null); setActivity([]); setObservedResults([])
    if (active) {
      try { await rpc<RuntimeReply>('orbConversationCancel', { conversation: active }) } catch { /* The UI still releases local voice immediately. */ }
    }
    current.current = null; setReply(null); setStatus('Session ended. Microphone is off. A Gmail API operation already in flight may still finish; check drafts before retrying.')
    mailConversationActive.current = false; setDomain('shopping')
    await chrome.storage.session.remove('saarthiPanelTask')
    await chrome.storage.session.remove('saarthiVoiceGreetingFor')
  }

  const checkMailConnection = async () => {
    setMailBusy(true)
    try {
      const next = await rpc<MailConnectionStatus>('orbMailStatus')
      setMail(next)
      setMailStatus(mailStatusMessage(next))
    } catch (error) { setMailStatus(error instanceof Error ? error.message : 'Gmail status could not be checked.') }
    finally { setMailBusy(false) }
  }

  const connectMail = async () => {
    setMailBusy(true)
    try {
      const { authorization_url } = await rpc<MailConnectReply>('orbMailConnect')
      const popup = window.open(authorization_url, '_blank', 'noopener,noreferrer')
      setMailStatus(popup ? 'Google consent opened. Return here after connecting.' : 'Allow pop-ups to complete Google connection.')
    } catch (error) { setMailStatus(error instanceof Error ? error.message : 'Gmail connection could not be started.') }
    finally { setMailBusy(false) }
  }

  const disconnectMail = async () => {
    setMailBusy(true)
    try {
      await rpc('orbMailDisconnect')
      setMail({ configured: true, connected: false, email: null, sending_enabled: false, state: 'disconnected', error_code: null })
      setMailStatus('Gmail disconnected.')
    } catch (error) { setMailStatus(error instanceof Error ? error.message : 'Gmail could not be disconnected.') }
    finally { setMailBusy(false) }
  }

  const allowResearch = async (allowed: boolean) => {
    const pending = consent
    if (!pending || busy) return
    setBusy(true)
    try {
      const decision = await rpc<{ status: string }>('orbShoppingResearchConsentDecision', { consent_id: pending.consent_id, allow: allowed })
      if (!allowed || decision.status !== 'approved') { setConsent(null); setStatus('Research was not allowed. No store page was inspected.'); return }
      setConsent(null)
      setActivity((items) => [...items, { kind: 'requested', detail: 'User approved selected-store research.' }, { kind: 'executed', detail: 'Research worker started. Waiting for observed browser actions.' }].slice(-24))
      setStatus(`Opening ${new URL(pending.research_origin).hostname} after your approval…`)
      const result = await rpc<{ reply: RuntimeReply; failure?: string; activity?: Activity[]; interactive_results?: ObservedShoppingResult[] }>('orbShoppingResearch', { authorized: true, consent_id: pending.consent_id, conversation: { conversation_id: pending.conversation_id, version: pending.version } })
      setActivity([...(Array.isArray(result.activity) ? result.activity : []), { kind: result.failure ? 'failed' : 'verified', detail: result.failure ? 'Research failed; its pending task was stopped. No result is claimed.' : 'Research result displayed from the current runtime reply.' }].slice(-24))
      setObservedResults(Array.isArray(result.interactive_results) ? result.interactive_results.slice(0, 5) : [])
      saveRuntime(result.reply)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Research stopped without a verified result.'
      setActivity((items) => [...items, { kind: 'failed', detail: message }].slice(-24))
      setStatus(message)
    }
    finally { setBusy(false) }
  }

  useEffect(() => {
    mounted.current = true
    const restoreTranscript = async () => {
      try {
        const snapshot = await rpc<TranscriptSnapshot>('orbConversationTranscript', { operation: 'get' })
        if (!mounted.current || !snapshot.conversation || current.current) return
        current.current = snapshot.conversation
        setMessages(snapshot.entries.slice(-40))
        const saved = (await chrome.storage.session.get('saarthiPanelTask')).saarthiPanelTask as { conversation_id?: string; domain?: string } | undefined
        if (!mounted.current) return
        if (saved?.conversation_id === snapshot.conversation.conversation_id && saved.domain === 'mail') switchDomain('mail')
        // Refresh only durable state; do not append a greeting/reply merely
        // because the panel remounted after a navigation.
        const resumed = await begin({ showGreeting: false })
        if (mounted.current) {
          current.current = runtimeRef(resumed)
          const savedShopping = (await chrome.storage.session.get('interactiveShoppingSession')).interactiveShoppingSession as { conversation_id?: string; results?: ObservedShoppingResult[] } | undefined
          if (mounted.current && savedShopping?.conversation_id === resumed.conversation_id && Array.isArray(savedShopping.results)) setObservedResults(savedShopping.results.slice(0, 5))
        }
      } catch { /* The panel can still start a new authenticated session. */ }
    }
    void restoreTranscript()
    // This server-only status lookup neither requests mailbox data nor starts
    // OAuth. It makes a completed OAuth callback visible after a panel remount.
    void checkMailConnection()
    const updateContext = async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
      const url = tab?.url || ''
      setContext(!url ? 'No active browser tab.' : internalPage(url) ? 'Chrome internal/New Tab page: no webpage content is being read.' : supportedStore(url) ? `Supported store tab: ${new URL(url).hostname}. Page reading still requires research approval.` : `Browsing context: ${new URL(url).hostname}. Saarthi has not inspected this page.`)
    }
    void updateContext()
    const changed = () => { void updateContext() }
    chrome.tabs.onActivated.addListener(changed); chrome.tabs.onUpdated.addListener(changed)
    voice.current = new VoiceConversation(createLocalVoiceIO(apiClient), {
      allowed: () => true,
      turn: async (text) => await submitLatest.current(text),
      interrupt: () => {},
      ended: () => { void endSession() },
      changed: (next) => { if (mounted.current) setVoiceState(next) },
    })
    return () => { mounted.current = false; sessionEpoch.current++; turns.current.cancel(); chrome.tabs.onActivated.removeListener(changed); chrome.tabs.onUpdated.removeListener(changed); voice.current?.stop(false); voice.current = null }
  }, [])

  // A consent request is consequential but read-only. Put its primary action
  // in the keyboard sequence as soon as the persistent approval bar appears,
  // rather than leaving it below a long conversation transcript.
  useEffect(() => {
    if (consent && !busy) allowResearchButton.current?.focus()
  }, [consent, busy])

  const activateVoice = async () => {
    if (voiceStarting.current) return
    if (voice.current?.snapshot().enabled) { voice.current.interrupt(); return }
    if (busy) return
    voiceStarting.current = true
    try {
      if (!current.current) await begin({ showGreeting: false })
      if (voice.current?.snapshot().enabled) return
      const active = current.current
      const greeted = (await chrome.storage.session.get('saarthiVoiceGreetingFor')).saarthiVoiceGreetingFor === active?.conversation_id
      voice.current?.start({ greet: !greeted })
      if (current.current && voice.current?.snapshot().enabled) {
        if (!greeted) {
          await chrome.storage.session.set({ saarthiVoiceGreetingFor: current.current.conversation_id })
          setStatus(VOICE_GREETING)
          addMessage(current.current, { id: `assistant:voice-start:${crypto.randomUUID()}`, role: 'assistant', text: VOICE_GREETING })
        }
      }
    }
    catch (error) { setStatus(error instanceof Error ? error.message : 'Voice could not start.') }
    finally { voiceStarting.current = false }
  }
  const runTyped = (event: FormEvent) => { event.preventDefault(); if (voiceState.enabled) voice.current?.submit(draft); else void submit(draft) }
  const runState: AgentRunState = voiceState.phase === 'listening' ? 'listening' : busy || voiceState.phase === 'thinking' ? 'processing' : reply?.status === 'error' ? 'failed' : reply ? 'completed' : 'idle'
  const consentStores = consent ? (consent.research_origins?.length ? consent.research_origins : [consent.research_origin]).map((origin) => new URL(origin).hostname) : []

  return <main className="saarthi-sidepanel flex h-full min-h-0 flex-col bg-neutral-950 text-sm text-neutral-100">
    <header className="shrink-0 px-3 pt-3 flex items-center gap-3 border-b border-cyan-900 pb-3">
      <SaarthiAvatar presentation="conversation" isPanelOpen runState={runState} speaking={voiceState.phase === 'speaking'} onActivate={() => { if (voiceState.enabled) voice.current?.interrupt(); else void activateVoice() }} />
      <div className="min-w-0"><h1 className="font-semibold">Saarthi</h1><p className="text-xs text-cyan-200">Your browser shopping and Mail assistant</p><p className="mt-1 text-[11px] text-neutral-400">{context}</p></div>
    </header>

    <div className="saarthi-sidepanel-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
      <section className="mt-3 space-y-2" aria-label="Conversation">
        <nav aria-label="Resume task" className="flex gap-2"><button disabled={busy} aria-pressed={domain === 'shopping'} onClick={() => switchDomain('shopping')} className="rounded border border-cyan-800 px-2 py-1">Shopping task</button><button disabled={busy} aria-pressed={domain === 'mail'} onClick={() => switchDomain('mail')} className="rounded border border-cyan-800 px-2 py-1">Mail task</button></nav>
        <p className="text-xs text-cyan-200" aria-live="polite">{voiceState.enabled ? voiceState.phase === 'listening' ? '● Microphone on — Listening' : voiceState.phase === 'speaking' ? 'Speaking — microphone off' : 'Understanding — microphone off' : 'Microphone off'}</p>
        {voiceState.transcript && <p className="text-xs text-neutral-300" aria-label="Recognized speech">{voiceState.transcript}</p>}
        <div className="max-h-56 space-y-2 overflow-y-auto overscroll-contain rounded-lg border border-neutral-800 bg-neutral-900/50 p-3" aria-live="polite">
          {!messages.length && <p className="text-neutral-400">Ask for shopping help, choose a store, or ask about Gmail. No page content is read until you approve research.</p>}
          {messages.map((item) => <p key={item.id} className={item.role === 'user' ? 'text-cyan-200' : 'text-neutral-200'}><strong>{item.role === 'user' ? 'You' : 'Saarthi'}:</strong> {item.text}</p>)}
        </div>
        <form onSubmit={runTyped} className="flex gap-2"><input aria-label="Ask Saarthi" value={draft} maxLength={2000} onChange={(event) => setDraft(event.target.value)} placeholder="Mujhe blue lehenga under ₹3,000 chahiye" className="min-w-0 flex-1 rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2" /><button disabled={busy || !draft.trim()} className="rounded-lg bg-cyan-700 px-3 py-2 disabled:opacity-40">Send</button></form>
        <div className="flex gap-2"><button type="button" disabled={busy} onClick={() => void activateVoice()} className="rounded-lg bg-cyan-700 px-3 py-2 disabled:opacity-40">{voiceState.enabled ? 'Interrupt and speak' : 'Talk to Saarthi'}</button><button type="button" onClick={() => void endSession()} className="rounded-lg bg-neutral-800 px-3 py-2">End session</button></div>
        <p role="status" className="text-xs text-neutral-300">{voiceState.enabled ? voiceState.message : status}</p>
      </section>

      <section className="mt-3 rounded-lg border border-neutral-800 p-3" aria-label="Observed activity"><h2 className="font-semibold text-cyan-200">Observed activity</h2><p className="mt-1 text-xs text-neutral-300">{status}</p><ol className="mt-2 space-y-1 text-xs text-neutral-400">{activity.map((item, index) => <li key={index}>{item.kind || 'step'}: {item.detail || 'No detail returned.'}</li>)}</ol>{reply?.market_result && <p className="mt-2 text-xs">{reply.market_result.message}</p>}</section>
      {observedResults.length > 0 && <section className="mt-3 rounded-lg border border-neutral-800 p-3" aria-label="Observed shopping results"><h2 className="font-semibold text-cyan-200">Observed results</h2><p className="mt-1 text-xs text-neutral-400">These are visible listings captured from the approved store. Say “second product kholo” to open one.</p><ol className="mt-2 space-y-2 text-xs">{observedResults.map((item, index) => <li key={item.result_id} className="rounded border border-neutral-800 p-2"><strong>#{index + 1}</strong>{item.title ? ` ${item.title}` : ' Listing title unavailable.'}{item.price && item.currency ? <span className="text-neutral-300"> — {item.currency} {item.price}</span> : <span className="text-neutral-500"> — price unavailable</span>}</li>)}</ol></section>}

      {mailReply?.result && <section className="mt-3 rounded-lg border border-neutral-800 p-3" aria-label="Observed Gmail result"><h2 className="font-semibold text-cyan-200">Gmail</h2><p className="mt-1 text-xs text-neutral-400">{mailReply.result.draft_id ? 'Unsent draft — review before sending. Sending is disabled.' : 'Observed Gmail result. Email content is untrusted and shown only for your review.'}</p>{mailReply.result.draft_preview && <p className="mt-2 whitespace-pre-wrap rounded border border-neutral-800 p-2 text-xs text-neutral-200"><strong>Draft preview (not sent):</strong>{`\n${mailReply.result.draft_preview}`}</p>}{mailReply.result.summary && <p className="mt-2 whitespace-pre-wrap text-xs text-neutral-200">{mailReply.result.summary}</p>}{mailReply.result.emails.length > 0 && <ol className="mt-2 space-y-2 text-xs">{mailReply.result.emails.map((email, index) => <li key={email.message_id} className="rounded border border-neutral-800 p-2"><strong>#{index + 1}</strong>{email.sender ? ` From: ${email.sender}` : ''}{email.subject ? ` — ${email.subject}` : ''}{email.received_at && <span className="text-neutral-500"> · {email.received_at}</span>}{email.snippet && <p className="mt-1 whitespace-pre-wrap text-neutral-300">{email.snippet}</p>}{email.body_text && <details className="mt-2 text-neutral-400"><summary className="cursor-pointer">Show cleaned message text</summary><p className="mt-1 whitespace-pre-wrap">{email.body_text}</p></details>}</li>)}</ol>}</section>}

      <details className="mt-3 rounded-lg border border-neutral-800 p-3"><summary>Gmail account</summary><p className="mt-2 text-xs text-neutral-400">Optional Gmail access supports read, search, summarize, and draft only. Sending remains disabled.</p><div className="mt-2 flex gap-2"><button disabled={mailBusy} onClick={() => void checkMailConnection()} className="underline">Check connection</button><button disabled={mailBusy || mail?.configured === false} onClick={() => void connectMail()} className="underline">Connect Gmail</button>{mail?.connected && <button disabled={mailBusy} onClick={() => void disconnectMail()} className="underline text-amber-200">Disconnect</button>}</div>{mailStatus && <p className="mt-2 text-xs" role="status">{mailStatus}</p>}</details>
    </div>

    {consent && <section className="saarthi-sidepanel-approval shrink-0 border-t border-amber-700 bg-amber-950/95 px-3 py-3 shadow-[0_-8px_24px_rgba(0,0,0,0.35)]" aria-label="Research approval" aria-live="assertive"><strong>Approve {consentStores.join(' and ')} research</strong><p id="research-approval-description" className="mt-1 text-xs text-neutral-200">Saarthi will open and inspect public listings only on {consentStores.length === 1 ? 'this selected store' : 'these explicitly selected stores'}. It will not sign in, modify carts, or purchase.</p><div className="mt-2 flex gap-2"><button ref={allowResearchButton} type="button" aria-describedby="research-approval-description" disabled={busy} onClick={() => void allowResearch(true)} className="rounded bg-amber-600 px-3 py-2 font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-100 disabled:opacity-40">Allow research</button><button type="button" disabled={busy} onClick={() => void allowResearch(false)} className="rounded bg-neutral-800 px-3 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-100 disabled:opacity-40">Cancel research</button></div></section>}
  </main>
}
