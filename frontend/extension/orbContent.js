/* Saarthi Phase 3/4: opt-in, half-duplex voice shopping conversation. */
(() => {
  'use strict';
  const HOST_ID = 'saarthi-floating-orb-root-v1';
  if (document.getElementById(HOST_ID) || !document.body || !globalThis.chrome?.runtime?.id) return;

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'all:initial;position:fixed;bottom:20px;right:20px;z-index:2147483647;pointer-events:none;';
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    :host{all:initial}*,*::before,*::after{box-sizing:border-box}.wrap{font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;color:#f4faff;pointer-events:auto}.orb{width:58px;height:58px;border:1px solid #79dfff;border-radius:50%;background:radial-gradient(circle at 32% 25%,#43d8ff,#156fc9 58%,#0e254f);color:#fff;box-shadow:0 4px 24px #13bdec88;display:grid;place-items:center;font-size:25px;margin-left:auto;cursor:pointer}.orb.active{animation:pulse 1.25s ease-in-out infinite}@keyframes pulse{50%{box-shadow:0 4px 28px #40f4a7cc,0 0 0 7px #40f4a722}}.panel{width:min(365px,calc(100vw - 36px));max-height:min(580px,calc(100vh - 100px));overflow:auto;background:#071522;border:1px solid #2c526b;border-radius:17px;box-shadow:0 10px 50px #0009;margin-bottom:12px;padding:16px;line-height:1.45}.hidden{display:none!important}.header{display:flex;justify-content:space-between;align-items:center;gap:12px}.title{font-size:17px;font-weight:750}.muted,.voice-state{font-size:12px;color:#b7d4e4}.status{background:#16304a;border:1px solid #365b76;border-radius:20px;padding:3px 9px;color:#93d9fa;font-size:11px}.mic-indicator{display:block;margin-top:8px;border:1px solid #486e81;border-radius:8px;padding:6px 8px;font-size:12px;color:#b7d4e4}.mic-indicator.active{border-color:#37d893;background:#123e39;color:#baffdc;font-weight:700}.close,.voice-controls button{font:inherit;cursor:pointer;color:#f3faff;background:#173951;border:1px solid #486e81;border-radius:8px;padding:7px 9px}.close{background:#152b3a}.voice-controls{display:flex;flex-wrap:wrap;gap:6px;margin-top:9px}.voice-controls button:disabled{opacity:.45;cursor:not-allowed}.section{background:#0f2637;border:1px solid #21475e;border-radius:12px;margin-top:13px;padding:12px}.section strong{display:block;margin-bottom:5px}.voice-state{display:block;margin-top:8px}.events{margin:8px 0 0;padding-left:18px;font-size:12px;color:#b7d4e4;max-height:160px;overflow:auto}.events li{margin-bottom:5px}.diagnostics summary{cursor:pointer;color:#93d9fa;font-weight:700}.hint{width:265px;max-width:calc(100vw - 36px);background:#fff;color:#12314a;border-radius:12px;padding:13px;margin:0 0 10px auto;box-shadow:0 5px 24px #0005}.hint button{background:#0b6bb3;color:#fff;border:0;border-radius:7px;padding:7px 12px;margin-top:8px}.orb:focus-visible,button:focus-visible{outline:3px solid #fff;outline-offset:3px}`;
  shadow.appendChild(style);
  const make = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
  const button = (text) => { const node = make('button', '', text); node.type = 'button'; return node; };
  const wrap = make('div', 'wrap');
  const panel = make('section', 'panel hidden'); panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Saarthi shopping conversation');
  const header = make('div', 'header'); const heading = make('div'); heading.append(make('div', 'title', '✦ Saarthi'), make('div', 'muted', 'Shopping assistant • natural voice conversation'));
  const close = button('Minimize'); close.className = 'close'; header.append(heading, close); panel.append(header);
  const privacy = make('div', 'section'); privacy.append(make('strong', '', 'Activation & privacy'), make('div', 'muted', 'Click the orb to begin. The microphone stays off until then. Saarthi records one turn at a time, stops the mic before speaking, and sends completed turns only to your local Whisper backend.'));
  const badge = make('div', 'status'); badge.style.cssText = 'display:inline-block;margin-top:10px;'; privacy.append(badge); panel.append(privacy);
  const voice = make('div', 'section'); voice.append(make('strong', '', 'Voice session'), make('div', 'muted', 'Speak naturally. Saarthi listens until you finish, transcribes, updates the authenticated conversation, replies, then listens again.'));
  const controls = make('div', 'voice-controls'); const endSession = button('End session'); endSession.disabled = true; controls.append(endSession);
  const micIndicator = make('div', 'mic-indicator', '○ Microphone off'); micIndicator.setAttribute('role', 'status'); micIndicator.setAttribute('aria-live', 'polite');
  const voiceState = make('span', 'voice-state', 'Microphone off'); voiceState.setAttribute('role', 'status'); voice.append(controls, micIndicator, voiceState); panel.append(voice);
  const wake = make('div', 'section'); wake.append(make('strong', '', 'Optional wake word'), make('div', 'muted', '“Hey Saarthi” monitoring is off by default. It can only run after you explicitly enable it for this page, using a packaged local detector; it never uses Whisper or sends continuous audio to the backend.'));
  const wakeControls = make('div', 'voice-controls'); const wakeToggle = button('Enable “Hey Saarthi”'); const wakeState = make('div', 'voice-state', 'Wake-word monitoring is off.'); wakeControls.append(wakeToggle); wake.append(wakeControls, wakeState); panel.append(wake);
  const requirements = make('div', 'section'); requirements.append(make('strong', '', 'Shopping requirements'), make('div', 'muted', 'Requirements shown here are inferred from your current spoken turn and retained for the visible session. Budget changes stay pending until you confirm them by voice.'));
  const requirementState = make('div', 'voice-state', 'No requirements heard yet.'); requirements.append(requirementState); panel.append(requirements);
  const task = make('div', 'section'); task.append(make('strong', '', 'Task status'), make('div', 'muted', 'Saarthi shows proposals, observed actions and verified results separately.')); const taskState = make('div', 'voice-state', 'No active task.'); const resultState = make('div', 'voice-state', 'No verified browser result yet.'); task.append(taskState, resultState); panel.append(task);
  const researchConsent = make('div', 'section hidden'); const researchConsentTitle = make('strong', '', 'Approve store research'); researchConsent.append(researchConsentTitle); const researchConsentState = make('div', 'muted', 'Saarthi will inspect public listings and prices only on the selected store. It will not sign in, add items to cart, purchase, or inspect another tab.'); const researchControls = make('div', 'voice-controls'); const allowResearch = button('Allow research'); const denyResearch = button('Cancel'); const retryResearch = button('Retry approval'); retryResearch.classList.add('hidden'); researchControls.append(allowResearch, denyResearch, retryResearch); researchConsent.append(researchConsentState, researchControls); panel.append(researchConsent);
  const activity = make('div', 'section'); activity.append(make('strong', '', 'Session activity')); const productEvents = make('ol', 'events'); productEvents.setAttribute('aria-live', 'polite'); activity.append(productEvents); panel.append(activity);
  const diagnostics = make('details', 'section diagnostics hidden'); diagnostics.append(make('summary', '', 'Developer diagnostics')); const diagnosticControls = make('div', 'voice-controls'); const statusCheck = button('Check Whisper readiness'); diagnosticControls.append(statusCheck); const typedInput = make('textarea', 'voice-state'); typedInput.rows = 3; typedInput.maxLength = 2000; typedInput.placeholder = 'Developer-only typed shopping input, e.g. Mujhe ₹3,000 ke andar blue lehenga chahiye.'; typedInput.setAttribute('aria-label', 'Developer typed shopping input'); typedInput.style.cssText = 'display:block;width:100%;margin-top:9px;padding:7px;resize:vertical;'; const typedSubmit = button('Run typed shopping turn'); typedSubmit.title = 'Uses the authenticated conversation and Brain runtime; microphone remains off.'; const transcript = make('div', 'voice-state', 'Latest transcript: —'); transcript.setAttribute('aria-live', 'polite'); const events = make('ol', 'events'); diagnostics.append(diagnosticControls, typedInput, typedSubmit, transcript, events); panel.append(diagnostics);
  const hint = make('div', 'hint hidden'); hint.append(make('strong', '', 'Meet Saarthi!'), make('span', '', 'Shopping help chahiye? Saarthi ko bolne ke liye orb par click kijiye.'), document.createElement('br')); const dismiss = button('Got it'); hint.append(dismiss);
  const orb = button('✦'); orb.className = 'orb'; orb.title = 'Open Saarthi'; orb.setAttribute('aria-label', 'Open Saarthi shopping assistant'); orb.setAttribute('aria-expanded', 'false'); wrap.append(hint, panel, orb); shadow.appendChild(wrap); document.body.appendChild(host);

  const dialogue = globalThis.SaarthiDialogueCore;
  const audioVad = () => globalThis.SaarthiAudioVad && typeof globalThis.SaarthiAudioVad.create === 'function' ? globalThis.SaarthiAudioVad : null;
  let isOpen = false, conversationActive = false, taskActive = false, activationStarting = false, typedSubmitting = false, sessionMode = null, state = 'SLEEPING', epoch = 0, stream = null, recorder = null, analyser = null, audioContext = null, meterTimer = null, turnTimer = null, idleSaver = null, chunks = [], speaking = null, backendConversation = null, backendProvider = null, session = dialogue?.newSession?.() || null, turnNumber = 0, runtimeFailures = 0, wakeStream = null, wakeDetector = null, wakeMonitoring = false, wakeStarting = false, lastWakeAt = 0, developerDiagnostics = false, pendingResearch = null, researchFailure = null, researchWatchdog = null, mailFollowupPending = false;
  // Leave base64 headroom below the worker's bounded JSON voice envelope.
  // Keep hard resource bounds. Speech classification itself is a local
  // noise-floor-aware RMS VAD from audioVad.js, not a fixed amplitude gate.
  const MAX_AUDIO_BYTES = 170000, MAX_TURN_MS = 20000, NO_SPEECH_MS = 3500, SILENCE_MS = 950, MIN_SPEECH_MS = 300, RESEARCH_WATCHDOG_MS = 120000;
  const log = (message) => { const item = make('li', '', new Date().toLocaleTimeString() + ' — ' + message); events.prepend(item); while (events.children.length > 16) events.lastChild.remove(); };
  const report = (kind, message) => { const item = make('li', '', kind + ': ' + message); productEvents.prepend(item); while (productEvents.children.length > 12) productEvents.lastChild.remove(); };
  // Developer diagnostics are transient and intentionally omit raw audio and
  // transcript text. Product-mode activity is reported through `report` only.
  const trace = (event, detail = {}) => { if (!developerDiagnostics) return; const safe = JSON.stringify(detail).slice(0, 420); log(event + ' ' + safe); try { console.info('[Saarthi voice]', event, detail); } catch { } };
  const transition = (next, detail = {}) => { const previous = state; state = next; trace('voice_state', { from: previous, to: next, ...detail }); };
  const armIdleSaver = () => { if (idleSaver !== null) { clearTimeout(idleSaver); idleSaver = null; } if (!isOpen || conversationActive || taskActive || wakeMonitoring || wakeStarting) return; idleSaver = setTimeout(() => { idleSaver = null; if (!conversationActive && !taskActive && !wakeMonitoring && !wakeStarting && isOpen) { transition('SLEEPING', { reason: 'idle_saver_45s' }); report('Session', 'Idle saver returned Saarthi to rest. Microphone remains off.'); isOpen = false; panel.classList.add('hidden'); orb.setAttribute('aria-expanded', 'false'); } }, 45000); };
  const updateMicIndicator = () => {
    const active = !!stream || !!wakeStream;
    const label = wakeMonitoring ? '● Microphone active — listening for “Hey Saarthi”' : stream ? '● Microphone active — listening' : '○ Microphone off';
    micIndicator.textContent = label; micIndicator.classList.toggle('active', active); orb.classList.toggle('active', active); orb.setAttribute('aria-label', active ? 'Saarthi microphone active' : 'Activate Saarthi');
  };
  const display = () => { badge.textContent = 'Status: ' + state; panel.classList.toggle('hidden', !isOpen); orb.setAttribute('aria-expanded', String(isOpen)); researchConsent.classList.toggle('hidden', !pendingResearch && !researchFailure); allowResearch.disabled = !pendingResearch; denyResearch.disabled = !pendingResearch && !researchFailure; retryResearch.classList.toggle('hidden', !researchFailure); retryResearch.disabled = !researchFailure; endSession.disabled = !conversationActive && !taskActive && !activationStarting && !wakeMonitoring && !wakeStarting && !pendingResearch; wakeToggle.disabled = conversationActive || taskActive || activationStarting || wakeStarting || !!pendingResearch; wakeToggle.textContent = wakeMonitoring ? 'Disable “Hey Saarthi”' : 'Enable “Hey Saarthi”'; typedInput.disabled = typedSubmitting || conversationActive && sessionMode === 'voice' || taskActive || activationStarting || !!pendingResearch; typedSubmit.disabled = typedInput.disabled; updateMicIndicator(); armIdleSaver(); };
  const safeError = (error) => String(error?.message || error || 'Unexpected error').replace(/[\r\n]+/g, ' ').slice(0, 160);
  const uncertainVoicePrompt = () => session?.budgetCandidate !== null
    ? 'Agar budget sahi hai to haan ji boliye. Nahi to sahi amount, jaise teen hazaar, bol dijiye.'
    : 'Maaf kijiye, short jawab saaf nahi suna. Ek baar phir dheere se bolenge?';
  const clearTimer = (timer) => { if (timer !== null) clearTimeout(timer); return null; };
  const stopTracks = () => { if (stream) { stream.getTracks().forEach((track) => track.stop()); stream = null; } if (audioContext) { audioContext.close().catch(() => { }); audioContext = null; } analyser = null; updateMicIndicator(); };
  const stopRecording = () => { if (meterTimer !== null) { clearInterval(meterTimer); meterTimer = null; } turnTimer = clearTimer(turnTimer); if (recorder?.state === 'recording') recorder.stop(); else stopTracks(); };
  const stopSpeaking = () => { if (speaking) { speaking.onend = null; speaking.onerror = null; speaking = null; } if (globalThis.speechSynthesis) globalThis.speechSynthesis.cancel(); };
  /* Future packaged detector contract: create({phrase, stream, onDetected}) -> {start?, stop?}.
     The content script runs in Chrome's isolated world, so a retailer page cannot supply this capability. */
  const localWakeDetector = () => globalThis.SaarthiLocalWakeWord && typeof globalThis.SaarthiLocalWakeWord.create === 'function' ? globalThis.SaarthiLocalWakeWord : null;
  const stopWakeWord = (reason = 'Wake-word monitoring disabled.', forget = false) => {
    wakeStarting = false; wakeMonitoring = false;
    try { wakeDetector?.stop?.(); } catch { } wakeDetector = null;
    if (wakeStream) { wakeStream.getTracks().forEach((track) => track.stop()); wakeStream = null; }
    if (forget) { try { chrome.storage.local.set({ saarthi_wake_word_enabled_v1: false }); } catch { } }
    wakeState.textContent = reason; updateMicIndicator(); display();
  };
  const onWakeDetected = () => {
    const now = Date.now();
    if (!wakeMonitoring || conversationActive || speaking || now - lastWakeAt < 2500) return;
    lastWakeAt = now; stopWakeWord('Wake word heard. Starting your voice session.');
    isOpen = true; void begin('wake_word');
  };
  const startWakeWord = async () => {
    if (wakeMonitoring || wakeStarting || conversationActive || taskActive) return;
    const detectorFactory = localWakeDetector();
    if (!detectorFactory) { wakeState.textContent = 'Wake-word monitoring is unavailable in this build. Microphone remains off.'; report('Decision', 'No packaged local wake-word detector is installed; monitoring was not started.'); display(); return; }
    if (!navigator.mediaDevices?.getUserMedia) { wakeState.textContent = 'Wake-word monitoring needs microphone permission.'; display(); return; }
    wakeStarting = true; wakeState.textContent = 'Requesting microphone permission for local wake-word monitoring…'; display();
    try {
      const acquired = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      if (conversationActive || taskActive || !wakeStarting) { acquired.getTracks().forEach((track) => track.stop()); return; }
      const detector = await detectorFactory.create({ phrase: 'hey saarthi', stream: acquired, onDetected: onWakeDetected });
      if (conversationActive || taskActive || !wakeStarting) { try { detector?.stop?.(); } catch { } acquired.getTracks().forEach((track) => track.stop()); return; }
      if (!detector || typeof detector !== 'object') throw new Error('Packaged wake-word detector did not start.');
      wakeStream = acquired; wakeDetector = detector; wakeMonitoring = true; wakeStarting = false;
      try { chrome.storage.local.set({ saarthi_wake_word_enabled_v1: true }); } catch { }
      await detector.start?.();
      if (!wakeMonitoring || wakeDetector !== detector) return;
      wakeState.textContent = 'Microphone active — listening locally for “Hey Saarthi”.'; report('Session', 'Wake-word monitoring started for this page.'); display();
    } catch (error) {
      stopWakeWord('Wake-word monitoring was not started: ' + safeError(error)); report('Error', 'Wake-word microphone permission or local detector was unavailable.');
    }
  };
  const stopConversation = (reason = 'Stopped by user') => { const current = backendConversation; if (researchWatchdog !== null) { clearTimeout(researchWatchdog); researchWatchdog = null; } pendingResearch = null; researchFailure = null; backendConversation = null; sessionMode = null; epoch++; activationStarting = false; conversationActive = false; stopRecording(); stopTracks(); stopSpeaking(); transition(isOpen ? 'ACTIVE' : 'SLEEPING', { reason, conversation_version: current?.version ?? null }); voiceState.textContent = 'Microphone off'; report('Session', reason + '. Microphone released.'); taskActive = !!current; taskState.textContent = current ? 'Cancellation requested; waiting for the runtime response.' : 'No active task.'; display(); if (current) void send('orbConversationCancel', { conversation: current }).then(() => { taskActive = false; taskState.textContent = 'Conversation cancelled.'; trace('runtime_cancelled', { version: current.version }); display(); }, () => { taskActive = false; taskState.textContent = 'Cancellation could not be confirmed; check the runtime before continuing.'; trace('runtime_cancel_unconfirmed', { version: current.version }); display(); }); };
  const updateRequirements = (text, acceptedTurn = null, source = 'voice') => {
    if (!dialogue?.applyVoiceTurn) return { runtimeText: text, guardRequired: false };
    const before = { budget: session?.budget ?? null, inferred_budget: session?.budgetCandidate ?? null, budget_state: session?.budgetState ?? 'unknown', occasion: session?.occasion ?? null, outfit: session?.outfit ?? session?.category ?? null, colour: session?.colour ?? null, two_piece: !!session?.twoPiece };
    // Pass the existing session into applyVoiceTurn/applyTypedTurn so mergeSession
    // inside shoppingDialogueCore can preserve all previously confirmed fields.
    const result = acceptedTurn || (source === 'typed'
      ? dialogue.applyTypedTurn?.(session, text) || dialogue.applyVoiceTurn(session, text)
      : dialogue.applyVoiceTurn(session, text));
    session = result.session;
    if (result.confirmedBudget !== null) log(result.typedExplicitBudget ? 'Budget confirmed from explicit typed input' : 'Budget confirmed by voice');
    const money = (n) => n === null ? 'not set' : '₹' + n.toLocaleString('en-IN');
    const pending = session.budgetCandidate !== null ? ' (voice confirmation needed before replacement)' : '';
    requirementState.textContent = `Budget: ${money(session.budget)}${pending} · Occasion: ${session.occasion || '—'} · Outfit: ${session.outfit || session.category || '—'} · Colour: ${session.colour || '—'} · Style: ${session.twoPiece ? 'two-piece' : '—'}`;
    trace('constraints_changed', { before, after: { budget: session.budget, inferred_budget: session.budgetCandidate, budget_state: session.budgetState, occasion: session.occasion, outfit: session.outfit || session.category, colour: session.colour, two_piece: session.twoPiece } });
    const runtimeText = result.typedExplicitBudget ? text : result.confirmedBudget !== null ? `My confirmed shopping budget is INR ${result.confirmedBudget}.` : result.budgetPending ? dialogue.withoutUnconfirmedBudget(text) : text;
    return { runtimeText, replyIntent: result.replyIntent?.kind || 'unrelated', guardRequired: result.budgetPending || !session.category || (session.category === 'outfit' && session.occasion === 'wedding' && !session.outfit) || (session.category === 'outfit' && !session.colour) };
  };
  const renderRuntime = (reply) => {
    const status = typeof reply?.status === 'string' ? reply.status : 'unknown';
    const workIds = Array.isArray(reply?.work_ids) ? reply.work_ids.filter((id) => typeof id === 'string') : [];
    const hasResearchPlan = reply?.brain?.plan?.status === 'proposed' && Array.isArray(reply?.brain?.plan?.steps) && reply.brain.plan.steps.some((step) => step?.kind === 'research_market');
    taskActive = ['working', 'awaiting_browser'].includes(status) || workIds.length > 0 && !hasResearchPlan;
    taskState.textContent = hasResearchPlan && workIds.length ? 'Research proposal is awaiting your approval. No store page has been inspected.' : taskActive ? 'Task in progress. Saarthi is waiting for observed browser evidence.' : 'No active browser task.';
    const receipts = Array.isArray(reply?.brain?.evidence?.research_receipt_ids) ? reply.brain.evidence.research_receipt_ids.length : 0;
    const message = typeof reply?.message === 'string' ? reply.message.replace(/\s+/g, ' ').trim().slice(0, 360) : '';
    resultState.textContent = receipts ? `Verified runtime receipts reported: ${receipts}. ${message || 'Receipt-backed result available.'}` : message ? `Runtime reply (no verified browser result yet): ${message}` : 'No verified browser result reported.';
    report('Decision', taskActive ? 'The assistant updated a task that needs observed browser evidence.' : 'The assistant updated the conversation.');
    const latest = Array.isArray(reply?.brain?.activity) ? reply.brain.activity.at(-1) : null;
    if (latest?.kind === 'plan_proposed' && !workIds.length && !receipts) report('Decision', 'A research plan was proposed; it has not executed.');
    else if (latest?.kind === 'model_reply') report('Decision', 'A validated clarification was selected for this reply.');
    else if (latest?.kind === 'failure') report('Error', 'The runtime reported a safe fallback or failure; no action was claimed.');
    if (workIds.length) report('Observed action', `${workIds.length} runtime task dispatch${workIds.length === 1 ? '' : 'es'} await verified receipts.`);
    if (receipts) report('Verified step', `${receipts} runtime receipt${receipts === 1 ? '' : 's'} reported.`);
  };
  const isMailCommand = (text) => /\b(?:recent|latest|new|search|read|open|reply|draft|cancel|compose|write|create)\b.{0,50}\b(?:emails?|mail)\b|\b(?:reply|draft)\s+to\s+(?:the\s+)?(?:first|second|third|1st|2nd|3rd)\b/i.test(text) || mailFollowupPending && !/\b(?:amazon|myntra|flipkart|tatacliq|ajio|nykaa|shopping|shop|buy|lehenga|sneakers?|shoes?|headphones?|purse|handbag)\b/i.test(text);
  const renderMailReply = (reply) => {
    const result = reply?.result;
    const count = Array.isArray(result?.emails) ? result.emails.length : 0;
    taskActive = false;
    taskState.textContent = `Mail status: ${reply?.status || 'unknown'}. ${result?.receipt_id ? 'Receipt-backed result recorded.' : 'No Gmail tool receipt recorded.'}`;
    resultState.textContent = result?.draft_id ? 'Verified Gmail draft receipt reported. Sending remains disabled.' : result?.receipt_id ? `Verified Gmail receipt reported${count ? ` for ${count} message${count === 1 ? '' : 's'}` : ''}.` : 'No verified Gmail result reported.';
    for (const item of Array.isArray(reply?.activity) ? reply.activity : []) report(item.kind === 'error' ? 'Error' : item.kind === 'receipt' ? 'Verified step' : 'Decision', String(item.detail).slice(0, 240));
    display();
  };
  const renderResearchReply = (research) => {
    const reply = research?.reply;
    const activity = Array.isArray(research?.activity) ? research.activity : [];
    for (const item of activity) {
      const kind = item?.kind === 'verified' ? 'Verified step' : item?.kind === 'failed' ? 'Error' : item?.kind === 'executed' ? 'Observed action' : 'Decision';
      if (typeof item?.detail === 'string') report(kind, item.detail.slice(0, 240));
    }
    if (typeof research?.note === 'string' && research.note) report('Decision', research.note.slice(0, 240));
    if (reply) renderRuntime(reply);
  };
  const send = (action, payload) => new Promise((resolve, reject) => { try { chrome.runtime.sendMessage({ action, payload }, (result) => { const last = chrome.runtime.lastError; if (last) reject(new Error(last.message)); else if (!result?.ok) reject(new Error(result?.error || 'Voice bridge failed')); else resolve(result.value); }); } catch (error) { reject(error); } });
  const clearResearchWatchdog = () => { if (researchWatchdog !== null) { clearTimeout(researchWatchdog); researchWatchdog = null; } };
  const requestResearchConsent = async (conversation, capturedEpoch, source) => {
    taskActive = false; pendingResearch = null; researchFailure = null; transition('AWAITING_CONSENT', { source, conversation_version: conversation?.version ?? null }); voiceState.textContent = 'Store research needs your approval. No page has been inspected.'; taskState.textContent = 'Awaiting research approval.'; report('Decision', 'Review the selected-store research scope, then choose Allow research or Cancel.'); display();
    try {
      const prepared = await send('orbShoppingResearchConsentPrepare', { conversation });
      if (capturedEpoch !== epoch || !conversationActive) return null;
      if (prepared?.status !== 'awaiting_consent' || !prepared?.consent?.consent_id) throw new Error('Research consent could not be prepared.');
      pendingResearch = { conversation, consent: prepared.consent, source, capturedEpoch };
      const selectedStore = typeof prepared?.consent?.research_origin === 'string' ? new URL(prepared.consent.research_origin).hostname : 'the selected store';
      researchConsentTitle.textContent = 'Approve ' + selectedStore + ' research';
      researchConsentState.textContent = `Saarthi will inspect public ${selectedStore} listings and prices (${prepared.work_count || 0} bounded work item${prepared.work_count === 1 ? '' : 's'}). It will not sign in, add items to cart, purchase, or inspect another tab.`;
      display();
      return prepared;
    } catch (error) {
      if (capturedEpoch !== epoch || !conversationActive) return null;
      const message = safeError(error); taskActive = false; researchFailure = { conversation, source, capturedEpoch }; transition('ACTIVE', { research_consent_error: message }); voiceState.textContent = 'Research approval could not be prepared: ' + message; taskState.textContent = 'Research was not started.'; report('Error', 'Research approval failed before any store page was inspected.'); display(); return null;
    }
  };
  const runApprovedResearch = async () => {
    const pending = pendingResearch;
    if (!pending || !conversationActive || pending.capturedEpoch !== epoch) return;
    allowResearch.disabled = true; denyResearch.disabled = true; voiceState.textContent = 'Recording your store research approval…'; display();
    try {
      const decision = await send('orbShoppingResearchConsentDecision', { consent_id: pending.consent.consent_id, allow: true });
      if (decision?.status !== 'approved') throw new Error('Research approval was not accepted.');
      if (pending.capturedEpoch !== epoch || !conversationActive) return;
      const selectedStore = new URL(pending.consent.research_origin).hostname;
      pendingResearch = null; researchFailure = null; taskActive = true; transition('RESEARCHING', { source: pending.source }); voiceState.textContent = 'Researching the approved ' + selectedStore + ' plan. Only observed actions will be shown.'; taskState.textContent = 'Research in progress; waiting for observed browser evidence.'; report('Decision', 'Research approval recorded for this exact selected-store plan and source tab.'); display();
      clearResearchWatchdog(); researchWatchdog = setTimeout(() => { if (taskActive && state === 'RESEARCHING') { report('Error', 'Research exceeded the two-minute safety limit; remaining browser work was cancelled.'); voiceState.textContent = 'Research timed out before a verified result. You can start a fresh request.'; stopConversation('Research timed out; pending work cancelled'); } }, RESEARCH_WATCHDOG_MS);
      const research = await send('orbShoppingResearch', { authorized: true, consent_id: pending.consent.consent_id, conversation: pending.conversation });
      if (pending.capturedEpoch !== epoch || !conversationActive) return;
      clearResearchWatchdog(); if (research?.reply?.conversation_id && Number.isSafeInteger(research.reply.version)) backendConversation = { conversation_id: research.reply.conversation_id, version: research.reply.version }; trace('shopping_research_reply', { source: pending.source, status: research?.reply?.status || 'unknown', activity: Array.isArray(research?.activity) ? research.activity.length : 0 }); renderResearchReply(research);
      taskActive = false; transition('ACTIVE', { research_complete: true }); taskState.textContent = Array.isArray(research?.reply?.work_ids) && research.reply.work_ids.length ? 'Research stopped with remaining unverified work. Review the result or start a fresh request.' : 'Research run finished. Verified results, if any, are shown above.'; display();
      if (pending.source === 'voice') speakThenListen(research?.reply?.speech_text || research?.reply?.message || 'Research run finished. Check the visible results.', pending.capturedEpoch);
    } catch (error) {
      if (pending.capturedEpoch !== epoch || !conversationActive) return;
      clearResearchWatchdog(); const message = safeError(error); pendingResearch = null; taskActive = false; researchFailure = { conversation: pending.conversation, source: pending.source, capturedEpoch: pending.capturedEpoch }; transition('ACTIVE', { research_error: message }); voiceState.textContent = 'Research was not completed: ' + message; taskState.textContent = 'Research stopped without a verified result.'; report('Error', 'Research stopped before a verified receipt: ' + message); display();
    }
  };
  const declineResearch = async () => {
    const pending = pendingResearch, failed = researchFailure, current = pending || failed;
    if (!current) return;
    clearResearchWatchdog(); pendingResearch = null; researchFailure = null; taskActive = false; transition('ACTIVE', { research_cancelled: true }); voiceState.textContent = 'Research cancelled. No store page was inspected.'; taskState.textContent = 'Research cancelled before browser work.'; report('Decision', 'Research approval was cancelled; no store page was inspected.'); display();
    try {
      if (pending) await send('orbShoppingResearchConsentDecision', { consent_id: pending.consent.consent_id, allow: false });
      const cancelled = await send('orbConversationCancel', { conversation: current.conversation });
      if (cancelled?.conversation_id && Number.isSafeInteger(cancelled.version)) backendConversation = { conversation_id: cancelled.conversation_id, version: cancelled.version };
    } catch (error) { report('Error', 'Cancellation could not be confirmed; no browser research was started.'); trace('research_cancel_unconfirmed', { error: safeError(error) }); }
    display();
  };
  const retryResearchConsent = () => { const failed = researchFailure; if (!failed || !conversationActive || failed.capturedEpoch !== epoch) return; void requestResearchConsent(failed.conversation, failed.capturedEpoch, failed.source); };
  const speakThenListen = (text, capturedEpoch) => {
    if (capturedEpoch !== epoch || !conversationActive) return;
    const reply = String(text || 'Aage kya dekhna chahenge?').slice(0, 1800);
    if (!globalThis.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') { voiceState.textContent = 'Browser speech is unavailable; visible reply: ' + reply; log('Browser speaker unavailable; continuing to next turn'); report('Error', 'Browser speech is unavailable; the reply remains visible.'); setTimeout(() => listen(capturedEpoch), 350); return; }
    stopRecording(); stopTracks(); transition('SPEAKING', { reply_characters: reply.length }); voiceState.textContent = 'Saarthi is speaking. Microphone paused to avoid feedback.'; display();
    const speechStartedAt = performance.now(); const utterance = new SpeechSynthesisUtterance(reply); utterance.lang = /[\u0900-\u097F]/.test(reply) ? 'hi-IN' : 'en-IN'; utterance.rate = 0.95; speaking = utterance;
    const resume = () => { if (speaking !== utterance) return; speaking = null; trace('voice_timing', { stage: 'tts_complete', tts_ms: Math.round(performance.now() - speechStartedAt), listen_handoff_ms: 400 }); setTimeout(() => listen(capturedEpoch), 400); };
    utterance.onend = resume; utterance.onerror = () => { log('Chrome speech failed; continuing to next turn'); resume(); };
    try { globalThis.speechSynthesis.cancel(); globalThis.speechSynthesis.speak(utterance); } catch (error) { log('Chrome speaker rejected: ' + safeError(error)); resume(); }
  };
  const submitShoppingTurn = async (text, capturedEpoch, acceptedTurn = null, source = 'voice') => {
    const requirementUpdate = updateRequirements(text, acceptedTurn, source); trace('transcript_accepted', { turn_id: 'typed' === source ? 'typed-turn-' + (++turnNumber) : 'voice-turn-' + turnNumber, source, runtime_text_redacted: requirementUpdate.runtimeText !== text, budget_reply_intent: requirementUpdate.replyIntent || null });
    const runtimeStartedAt = performance.now(); transition('THINKING', { source, conversation_version: backendConversation?.version ?? null }); voiceState.textContent = source === 'typed' ? 'Developer typed input is running through the authenticated shopping runtime. Microphone remains off.' : 'Updating your authenticated shopping conversation…'; display();
    let reply;
    try { reply = await send('orbConversationTurn', { text: requirementUpdate.runtimeText, conversation: backendConversation }); }
    catch (error) { const message = safeError(error); runtimeFailures++; trace('runtime_failed', { source, failures: runtimeFailures, runtime_round_trip_ms: Math.round(performance.now() - runtimeStartedAt), error: message }); report('Error', 'Shopping runtime did not return a reply.'); voiceState.textContent = 'Shopping service unavailable: ' + message; if (source === 'voice' && runtimeFailures < 2) speakThenListen('Shopping service se reply nahi mila. Kripya ek baar phir bolenge?', capturedEpoch); else { report('Decision', 'No browser research was started.'); display(); } return null; }
    if (capturedEpoch !== epoch || !conversationActive) return null;
    backendConversation = { conversation_id: reply.conversation_id, version: reply.version }; runtimeFailures = 0; trace('runtime_reply', { source, request_id: reply.event_id || null, status: reply.status || 'unknown', version: reply.version, runtime_round_trip_ms: Math.round(performance.now() - runtimeStartedAt) }); renderRuntime(reply);
    if (reply.requirements && typeof reply.requirements === 'object') trace('runtime_constraints', { source, category: reply.requirements.category || null, budget: reply.requirements.budget ?? null, occasion: reply.requirements.occasion || reply.requirements.use_case || null, colour: reply.requirements.colour || null, style: reply.requirements.style || null });
    const hasResearchPlan = reply?.brain?.plan?.status === 'proposed' && Array.isArray(reply?.brain?.plan?.steps) && reply.brain.plan.steps.some((step) => step?.kind === 'research_market');
    if (!hasResearchPlan && session?.category && session?.budget !== null) report('Decision', 'Optional refinements such as embroidery, fabric, occasion or style can narrow results; they are not required before an explicitly authorized search.');
    if (hasResearchPlan && Array.isArray(reply?.work_ids) && reply.work_ids.length) {
      await requestResearchConsent(backendConversation, capturedEpoch, source);
      return reply;
    }
    const guardedFollowUp = dialogue?.prepareSessionQuestion?.(session);
    if (source === 'voice') {
      if (guardedFollowUp && requirementUpdate.guardRequired) { log(backendProvider === 'mock' ? 'Using declared deterministic requirement guardrail; mock is not presented as an LLM' : 'Using confirmation guardrail before the next runtime reply'); speakThenListen(guardedFollowUp, capturedEpoch); }
      else speakThenListen(reply.speech_text || reply.message, capturedEpoch);
    } else {
      voiceState.textContent = guardedFollowUp && requirementUpdate.guardRequired ? 'Developer typed turn completed. Optional or required refinement is shown in the runtime reply.' : 'Developer typed turn completed. Microphone remains off.';
      report('Decision', 'Developer typed input used the same authenticated runtime and Brain path as voice.'); display();
    }
    return reply;
  };
  const processTurn = async (audio, capturedEpoch, capture = {}) => {
    if (capturedEpoch !== epoch || !conversationActive) return;
    const turnId = 'voice-turn-' + (++turnNumber), transcriptionStartedAt = performance.now(); transition('TRANSCRIBING', { turn_id: turnId, bytes: audio.size, mime: audio.type, capture_wall_ms: capture.capture_wall_ms ?? null, speech_after_capture_ms: capture.speech_after_capture_ms ?? null }); voiceState.textContent = 'Transcribing this turn locally…'; display();
    try {
      const type = audio.type.split(';')[0]; if (!['audio/webm', 'audio/ogg', 'audio/wav'].includes(type)) throw new Error('Unsupported microphone format: ' + type);
      const bytes = new Uint8Array(await audio.arrayBuffer()); let raw = ''; for (let index = 0; index < bytes.length; index += 8192) raw += String.fromCharCode(...bytes.subarray(index, index + 8192));
      let whisper;
      try { trace('whisper_request', { turn_id: turnId }); whisper = await send('orbVoiceTranscribe', { audio_base64: btoa(raw), content_type: type }); }
      catch (error) { const message = safeError(error); transcript.textContent = 'Latest transcript: transcription failed'; trace('whisper_failed', { turn_id: turnId, stt_round_trip_ms: Math.round(performance.now() - transcriptionStartedAt), error: message }); report('Error', 'Transcription failed; Saarthi requested another turn.'); speakThenListen('Maaf kijiye, transcription fail ho gayi. Ek baar phir bolenge?', capturedEpoch); return; }
      if (capturedEpoch !== epoch || !conversationActive) return;
      const text = typeof whisper?.text === 'string' ? whisper.text.trim() : ''; const confidence = Number(whisper?.confidence);
      const productionVoiceTurn = dialogue?.acceptVoiceTurn?.(session, text, confidence) || null;
      const acceptance = productionVoiceTurn?.acceptance || dialogue?.evaluateVoiceTranscript?.(text, confidence, session) || { accepted: dialogue?.shouldAcceptVoiceTranscript?.(text, confidence, session), reason: 'legacy_dialogue_core' };
      const sttTiming = { stt_round_trip_ms: Math.round(performance.now() - transcriptionStartedAt), backend_processing_ms: Number.isFinite(Number(whisper?.processing_ms)) ? Number(whisper.processing_ms) : null, backend_decode_ms: Number.isFinite(Number(whisper?.decode_ms)) ? Number(whisper.decode_ms) : null, backend_model_load_ms: Number.isFinite(Number(whisper?.model_load_ms)) ? Number(whisper.model_load_ms) : null };
      trace('whisper_result', { turn_id: turnId, transcript_characters: text.length, confidence: Number.isFinite(confidence) ? confidence : null, language: typeof whisper?.language === 'string' ? whisper.language : 'unknown', duration_seconds: Number.isFinite(Number(whisper?.duration_seconds)) ? Number(whisper.duration_seconds) : null, ...sttTiming });
      if (!acceptance.accepted) { transcript.textContent = 'Latest transcript: unclear speech'; trace('transcript_rejected', { turn_id: turnId, reason: acceptance.reason, ...sttTiming }); report('Decision', 'The turn was unclear, so no shopping requirement was changed.'); speakThenListen(uncertainVoicePrompt(), capturedEpoch); return; }
      transcript.textContent = developerDiagnostics ? 'Latest transcript (this page only): ' + text.slice(0, 240) : 'Latest transcript: hidden outside developer diagnostics.';
      if (isMailCommand(text)) {
        transition('THINKING', { turn_id: turnId, skill: 'mail' }); voiceState.textContent = 'Running the authenticated Mail skill…'; report('Decision', 'Bounded Mail intent routed through the authenticated backend.'); display();
        try {
          const mailReply = await send('orbMailAssist', { message: text }); if (capturedEpoch !== epoch || !conversationActive) return;
          mailFollowupPending = mailReply?.status === 'needs_input';
          let replyText = mailReply?.message || 'Mail request completed.';
          const result = mailReply?.result;
          if (result?.draft_id && result?.draft_message_id && result?.draft_preview && result?.subject) {
            try {
              const connection = await send('orbMailStatus');
              if (!connection?.connected || !connection.email) throw new Error('Gmail is not connected.');
              const sessionItems = result.thread_id ? [{ message_id: result.draft_message_id, thread_id: result.thread_id, subject: result.subject }] : [];
              await send('orbMailBrowser', { operation: 'open_inbox', expected_email: connection.email, items: sessionItems });
              const visible = await send('orbMailBrowser', { operation: 'open_draft', expected_email: connection.email, thread_id: result.thread_id || null, draft_id: result.draft_id, draft_message_id: result.draft_message_id, expected_body: result.draft_preview, expected_recipient: result.recipient, expected_subject: result.subject });
              if (visible?.status !== 'composer_opened') throw new Error('Gmail did not verify the saved draft composer.');
              replyText += result.recipient ? ' The saved unsent draft is open; its recipient, subject, and body were verified.' : ' The saved unsent draft is open with an empty recipient field; its subject and body were verified. What email address should I use?';
            } catch (error) {
              replyText += ' Draft saved through Gmail API, but could not open it visibly.';
              trace('mail_draft_visible_open_failed', { turn_id: turnId, category: safeError(error) });
            }
          }
          trace('mail_reply', { turn_id: turnId, status: mailReply?.status || 'unknown', receipt: !!mailReply?.result?.receipt_id }); renderMailReply(mailReply); speakThenListen(replyText, capturedEpoch);
        }
        catch (error) { if (capturedEpoch !== epoch || !conversationActive) return; const message = safeError(error); report('Error', message === 'MAIL_NOT_CONNECTED' ? 'Gmail is not connected. Use Mail account settings to connect it.' : 'Mail request could not be completed.'); voiceState.textContent = message === 'MAIL_NOT_CONNECTED' ? 'Gmail is not connected. Open Mail account settings to connect it.' : 'Mail service unavailable: ' + message; speakThenListen(voiceState.textContent, capturedEpoch); }
        return;
      }
      await submitShoppingTurn(text, capturedEpoch, productionVoiceTurn?.turn || null, 'voice');
    } catch (error) {
      if (capturedEpoch !== epoch || !conversationActive) return;
      const message = safeError(error); voiceState.textContent = 'Turn failed: ' + message; trace('turn_failed', { turn_id, error: message }); stopConversation('Conversation paused after unexpected turn failure');
    }
  };
  const listen = async (capturedEpoch) => {
    if (capturedEpoch !== epoch || !conversationActive || sessionMode !== 'voice') return;
    stopSpeaking(); stopRecording(); stopTracks();
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || !globalThis.AudioContext) { voiceState.textContent = 'Microphone recording is unavailable in this browser.'; stopConversation('Required microphone API unavailable'); return; }
    const captureStartedAt = performance.now(); transition('LISTENING', { next_turn: turnNumber + 1 }); voiceState.textContent = 'Listening… speak naturally. Saarthi will stop after a short silence.'; display();
    try {
      const acquired = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      if (capturedEpoch !== epoch || !conversationActive) { acquired.getTracks().forEach((track) => track.stop()); return; }
      stream = acquired; const track = acquired.getAudioTracks()[0]; trace('voice_timing', { stage: 'microphone_ready', microphone_acquisition_ms: Math.round(performance.now() - captureStartedAt), track_enabled: !!track?.enabled, track_muted: !!track?.muted, track_ready_state: track?.readyState || 'missing' }); updateMicIndicator(); report('Observed action', 'Microphone capture started for this voice turn.'); audioContext = new AudioContext();
      try { await audioContext.resume(); if (audioContext.state !== 'running') throw new Error('AUDIO_CONTEXT_NOT_RUNNING'); } catch (error) { trace('vad_initialization_failed', { reason: safeError(error), audio_context_state: audioContext.state }); report('Error', 'Audio analysis could not start. Microphone was released.'); stopConversation('Audio analysis unavailable'); return; }
      analyser = audioContext.createAnalyser(); analyser.fftSize = 1024; audioContext.createMediaStreamSource(acquired).connect(analyser); const settings = track?.getSettings?.() || {}, vad = audioVad()?.create();
      if (!vad) { trace('vad_initialization_failed', { reason: 'PACKAGED_VAD_UNAVAILABLE' }); report('Error', 'Local speech detector is unavailable. Microphone was released.'); stopConversation('Local speech detector unavailable'); return; }
      trace('audio_input', { audio_context_state: audioContext.state, sample_rate: audioContext.sampleRate, analyser_fft_size: analyser.fftSize, channel_count: settings.channelCount || null, echo_cancellation: settings.echoCancellation === true, noise_suppression: settings.noiseSuppression === true, auto_gain_control: settings.autoGainControl === true, vad_configuration: vad.configuration });
      chunks = []; let bytes = 0, heardAt = null, speechStartedAt = null, peakRms = 0, lastVad = null, settled = false;
      const finish = () => { if (settled) return; settled = true; stopRecording(); };
      recorder = new MediaRecorder(acquired); recorder.addEventListener('dataavailable', (event) => { if (!event.data?.size) return; bytes += event.data.size; if (bytes <= MAX_AUDIO_BYTES) chunks.push(event.data); else { log('Turn exceeded local Whisper size limit'); finish(); } });
      recorder.addEventListener('error', () => { if (capturedEpoch === epoch) { voiceState.textContent = 'Microphone recording failed.'; stopConversation('Recording error'); } });
      recorder.addEventListener('stop', () => { const complete = new Blob(chunks, { type: recorder?.mimeType || 'audio/webm' }), captureEndedAt = performance.now(), capture = { capture_wall_ms: Math.round(captureEndedAt - captureStartedAt), speech_after_capture_ms: speechStartedAt === null ? null : Math.max(0, Math.round(speechStartedAt - captureStartedAt)), speech_to_capture_end_ms: speechStartedAt === null ? null : Math.max(0, Math.round(captureEndedAt - speechStartedAt)), peak_rms: Number(peakRms.toFixed(4)), level_metric: 'normalized_rms', vad_kind: lastVad?.kind || 'no_samples', vad_threshold: Number.isFinite(lastVad?.threshold) ? Number(lastVad.threshold.toFixed(4)) : null, vad_noise_floor: Number.isFinite(lastVad?.noise_floor) ? Number(lastVad.noise_floor.toFixed(4)) : null }; stopTracks(); if (capturedEpoch !== epoch || !conversationActive) return; if (heardAt === null || speechStartedAt === null || captureEndedAt - speechStartedAt < MIN_SPEECH_MS || complete.size < 44) { trace('capture_empty', { bytes: complete.size, heard: heardAt !== null, ...capture }); if (heardAt === null) { report('Decision', 'No speech was detected before the bounded listen timeout.'); speakThenListen(uncertainVoicePrompt(), capturedEpoch); } else setTimeout(() => listen(capturedEpoch), 350); return; } trace('capture_complete', { bytes: complete.size, mime: complete.type, ...capture }); processTurn(complete, capturedEpoch, capture); }, { once: true });
      recorder.start(250); const sample = new Uint8Array(analyser.fftSize);
      meterTimer = setInterval(() => { if (!analyser || settled) return; analyser.getByteTimeDomainData(sample); let sum = 0; for (const value of sample) { const normalized = (value - 128) / 128; sum += normalized * normalized; } const level = Math.sqrt(sum / sample.length); peakRms = Math.max(peakRms, level); lastVad = vad.observe(level); if (lastVad.kind === 'speech') { if (speechStartedAt === null) speechStartedAt = performance.now(); heardAt = performance.now(); voiceState.textContent = 'Listening… speech detected.'; } else if (heardAt === null && performance.now() - captureStartedAt >= NO_SPEECH_MS) { trace('capture_no_speech_timeout', { no_speech_ms: NO_SPEECH_MS, peak_rms: Number(peakRms.toFixed(4)), level_metric: 'normalized_rms', vad_kind: lastVad.kind, vad_threshold: Number(lastVad.threshold.toFixed(4)), vad_noise_floor: Number(lastVad.noise_floor.toFixed(4)) }); finish(); } else if (heardAt !== null && performance.now() - heardAt >= SILENCE_MS) finish(); }, 100);
      turnTimer = setTimeout(finish, MAX_TURN_MS);
    } catch (error) { if (capturedEpoch === epoch && conversationActive) { report('Error', 'Microphone permission is unavailable.'); voiceState.textContent = 'Microphone permission unavailable: ' + safeError(error); stopConversation('Microphone permission denied or unavailable'); } }
  };
  const begin = async (activation = 'click', mode = 'voice') => {
    if (conversationActive || taskActive || activationStarting) return;
    if (wakeMonitoring || wakeStarting || wakeStream) stopWakeWord('Wake-word monitoring paused for the active voice session.');
    activationStarting = true; const capturedEpoch = ++epoch; transition('STARTING', { epoch: capturedEpoch, activation, mode }); report('Session', mode === 'typed' ? 'Developer typed fallback requested. Microphone remains off.' : activation === 'wake_word' ? 'Wake word activated a voice session.' : 'Voice activation requested. Microphone remains off while checks run.'); voiceState.textContent = mode === 'typed' ? 'Starting the authenticated shopping runtime…' : 'Checking local voice and authenticated AI runtime…'; display();
    try {
      if (mode === 'voice') { const status = await send('orbVoiceStatus'); if (!status?.transcription_ready) throw new Error('Local Whisper is not ready. Configure AI_LOCAL_VOICE_ENABLED and its model path.'); }
      const started = await send('orbConversationStart'); if (capturedEpoch !== epoch) { activationStarting = false; return; }
      backendConversation = { conversation_id: started.conversation_id, version: started.version }; activationStarting = false; conversationActive = true; sessionMode = mode; taskActive = false; taskState.textContent = mode === 'typed' ? 'Developer typed conversation active. No browser task is running.' : 'Voice conversation active. No browser task is running.'; report('Session', mode === 'typed' ? 'Developer typed conversation started through the authenticated runtime. Microphone remains off.' : 'Voice conversation started. Microphone will activate for one turn at a time.');
      const provider = started.provider || 'unknown'; backendProvider = provider; trace('runtime_started', { provider, version: started.version });
      if (provider === 'mock') trace('mock_mode', { message: 'Deterministic mock mode; no real LLM is connected.' });
      if (mode === 'voice') { report('Saarthi', "Hello, I'm Saarthi. How may I help you?"); speakThenListen("Hello, I'm Saarthi. How may I help you?", capturedEpoch); } else { voiceState.textContent = 'Developer typed session ready. Microphone remains off.'; display(); }
    } catch (error) { activationStarting = false; transition('ACTIVE', { start_error: safeError(error) }); voiceState.textContent = 'Cannot start: ' + safeError(error); display(); }
  };
  const submitTypedTurn = async () => {
    const text = typedInput.value.trim();
    if (!text || typedSubmitting) return;
    if (conversationActive && sessionMode !== 'typed') { report('Decision', 'End the active voice session before using developer typed input.'); return; }
    typedSubmitting = true; display();
    try {
      if (!conversationActive) await begin('developer_typed', 'typed');
      if (!conversationActive || sessionMode !== 'typed' || !backendConversation) return;
      const typedTurn = dialogue?.applyTypedTurn?.(session, text) || dialogue?.applyVoiceTurn?.(session, text) || null;
      await submitShoppingTurn(text, epoch, typedTurn, 'typed');
      typedInput.value = '';
    } catch (error) { const message = safeError(error); voiceState.textContent = 'Developer typed turn failed: ' + message; report('Error', 'Developer typed input was not sent to research.'); trace('typed_turn_failed', { error: message }); }
    finally { typedSubmitting = false; display(); }
  };
  const finishSession = () => {
    if (wakeMonitoring || wakeStarting || wakeStream) stopWakeWord('Wake-word monitoring disabled. Microphone released.', true);
    if (conversationActive || taskActive || backendConversation || activationStarting) stopConversation('Session ended by user');
    else { voiceState.textContent = 'Microphone off'; report('Session', 'No active session. Microphone is off.'); display(); }
  };
  endSession.addEventListener('click', finishSession);
  allowResearch.addEventListener('click', () => { void runApprovedResearch(); });
  denyResearch.addEventListener('click', () => { void declineResearch(); });
  retryResearch.addEventListener('click', retryResearchConsent);
  wakeToggle.addEventListener('click', () => { if (wakeMonitoring || wakeStarting || wakeStream) stopWakeWord('Wake-word monitoring disabled. Microphone released.', true); else void startWakeWord(); });
  typedSubmit.addEventListener('click', () => { void submitTypedTurn(); });
  statusCheck.addEventListener('click', async () => { statusCheck.disabled = true; voiceState.textContent = 'Checking local Whisper…'; try { const status = await send('orbVoiceStatus'); voiceState.textContent = status?.transcription_ready ? 'Whisper ready. Click the orb to begin.' : 'Whisper not ready; configure the local backend.'; log('Whisper readiness: ' + (status?.transcription_ready ? 'ready' : 'not ready')); } catch (error) { voiceState.textContent = 'Whisper check failed: ' + safeError(error); log('Whisper readiness failed'); } finally { statusCheck.disabled = false; } });
  const open = () => { isOpen = true; transition('ACTIVE', { opened: true, dialogue_core: !!dialogue }); display(); };
  const minimize = () => { if (wakeMonitoring || wakeStarting || wakeStream) stopWakeWord('Wake-word monitoring stopped because Saarthi was minimized.'); stopConversation('Assistant minimized; microphone released'); isOpen = false; state = 'SLEEPING'; display(); orb.focus(); };
  orb.addEventListener('click', () => { if (!isOpen) open(); if (!conversationActive && !taskActive && !activationStarting) void begin('click'); }); close.addEventListener('click', minimize); dismiss.addEventListener('click', () => { hint.classList.add('hidden'); try { chrome.storage.local.set({ saarthi_onboarding_seen_v1: true }); } catch { } });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (wakeMonitoring || wakeStarting || wakeStream) stopWakeWord('Wake-word monitoring stopped on a hidden tab.'); if (conversationActive) stopConversation('Hidden tab; microphone released'); } }); window.addEventListener('pagehide', () => { if (wakeMonitoring || wakeStarting || wakeStream) stopWakeWord('Wake-word monitoring stopped because the page unloaded.'); if (taskActive) { epoch++; activationStarting = false; conversationActive = false; sessionMode = null; backendConversation = null; stopRecording(); stopTracks(); stopSpeaking(); return; } stopConversation('Page unloaded; microphone released'); }, { once: true });
  try { chrome.storage.local.get(['saarthi_onboarding_seen_v1', 'saarthi_developer_diagnostics_v1', 'saarthi_wake_word_enabled_v1'], (data) => { developerDiagnostics = !chrome.runtime.lastError && data?.saarthi_developer_diagnostics_v1 === true; if (!chrome.runtime.lastError && !data?.saarthi_onboarding_seen_v1) hint.classList.remove('hidden'); if (developerDiagnostics) diagnostics.classList.remove('hidden'); if (!chrome.runtime.lastError && data?.saarthi_wake_word_enabled_v1 === true) wakeState.textContent = 'Wake word is selected but not monitoring. Enable it explicitly for this page.'; }); } catch { }
  void send('orbShoppingResearchStatus', {}).then((saved) => {
    if (!saved || typeof saved !== 'object') return;
    const status = typeof saved.status === 'string' ? saved.status : 'unknown';
    taskActive = status === 'executing' || status === 'partial';
    taskState.textContent = `Research status: ${status}. ${taskActive ? 'Visible browser work may still await receipts.' : 'No active browser research.'}`;
    if (typeof saved.message === 'string') resultState.textContent = saved.message.slice(0, 300);
    for (const item of Array.isArray(saved.activity) ? saved.activity : []) if (typeof item?.detail === 'string') report(item.kind === 'verified' ? 'Verified step' : item.kind === 'failed' ? 'Error' : item.kind === 'executed' ? 'Observed action' : 'Decision', item.detail.slice(0, 240));
    display();
  }).catch(() => { });
  display();
})();
