/* Saarthi Phase 3/4: deterministic requirement guardrails used alongside the backend runtime. */
((root) => {
  'use strict';
  const toAscii = (s) => String(s).replace(/[०-९]/g, c => String('०१२३४५६७८९'.indexOf(c)));
  const num = (raw) => {
    const s = toAscii(raw).replace(/[₹,\s]/g, '');
    const n = Number(s);
    return Number.isSafeInteger(n) && n > 0 && n <= 100000000 ? n : null;
  };
  const budgetWords = [
    [/\b(?:teen|tin)\s+(?:hazaar|hazar|thousand)\b|तीन\s+ह[ज़जज़]ार/gu, 3000],
    [/\b(?:tees|tis)\s+(?:hazaar|hazar|thousand)\b|तीस\s+ह[ज़जज़]ार/gu, 30000],
    [/\b(?:ek|aik)\s+(?:hazaar|hazar|thousand)\b|एक\s+ह[ज़जज़]ार/gu, 1000],
    [/\b(?:do)\s+(?:hazaar|hazar|thousand)\b|दो\s+ह[ज़जज़]ार/gu, 2000],
    [/\b(?:paanch|panch)\s+(?:hazaar|hazar|thousand)\b|पाँच\s+ह[ज़जज़]ार|पांच\s+ह[ज़जज़]ार/gu, 5000]
  ];
  function budgetMentions(text) {
    const s = toAscii(text).toLowerCase();
    const found = [];
    for (const match of s.matchAll(/(?:₹|rs\.?\s*|inr\s*|rup(?:ees|aye)?\s*|रुप(?:ये|ए)\s*)?([0-9][0-9,]{1,9})\s*(हज़ार|हजार|हज़ार|hazaar|hazar|thousand|k\b)?/gi)) {
      const base = num(match[1]);
      const amount = base === null ? null : base * (match[2] ? 1000 : 1);
      if (amount !== null && amount <= 100000000) found.push({ amount, index: match.index, end: match.index + match[0].length, raw: match[0] });
    }
    for (const [pattern, amount] of budgetWords) for (const match of s.matchAll(pattern)) found.push({ amount, index: match.index, end: match.index + match[0].length, raw: match[0] });
    return found.sort((a, b) => a.index - b.index || a.end - b.end);
  }
  function extractBudget(text) {
    return budgetMentions(text)[0]?.amount ?? null;
  }
  function extractRequirements(text) {
    const s = String(text || '').trim();
    if (s.length > 6000) throw new Error('Request is too long');
    const l = s.toLowerCase();
    const colours = [...l.matchAll(/pink|पिंक|गुलाबी|blue|ब्लू|नीला|नीली|red|रेड|लाल|green|ग्रीन|हरा|हरी/gi)];
    const lastColour = colours.length ? colours[colours.length - 1][0] : null;
    const colour = lastColour ? (/pink|पिंक|गुलाबी/i.test(lastColour) ? 'pink' : /blue|ब्लू|नीला|नीली/i.test(lastColour) ? 'blue' : /red|रेड|लाल/i.test(lastColour) ? 'red' : 'green') : null;
    return Object.freeze({
      original: s,
      budgetCandidate: extractBudget(s),
      occasion: /shaadi|shadi|wedding|शादी|वेडिंग/i.test(l) ? 'wedding' : null,
      category: /dress|outfit|ड्रेस|लहंगा|lehenga|sharara|शरारा/i.test(l) ? 'outfit' : null,
      twoPiece: /two[ -]?piece|2[ -]?piece|टू\s*पीस|टूपी[सस्ट]+|दो\s*पीस|टू\s*पीस्ट/i.test(l),
      outfit: /lehenga[ -]?choli|लहंगा[ -]?चोली|लहंगा|lehenga/i.test(l) ? 'lehenga-choli' : /sharara|शरारा/i.test(l) ? 'sharara' : null,
      colour
    });
  }
  function newSession() {
    return {
      budget: null, budgetCandidate: null, budgetState: 'unknown', occasion: null, category: null,
      twoPiece: false, outfit: null, colour: null, original: ''
    };
  }
  function mergeSession(current, incoming) {
    const next = { ...current };
    if (incoming.original) next.original = incoming.original;
    for (const key of ['occasion', 'category', 'outfit', 'colour']) {
      if (incoming[key] !== null && incoming[key] !== undefined) next[key] = incoming[key];
    }
    if (incoming.twoPiece) next.twoPiece = true;
    // Amount recognition is not confirmation. ASR can confuse teen/tees and must
    // never replace (or establish) a durable budget without a spoken confirmation.
    if (incoming.budgetCandidate !== null && incoming.budgetCandidate !== undefined) {
      if (incoming.budgetCandidate !== next.budget) {
        next.budgetCandidate = incoming.budgetCandidate;
        next.budgetState = 'inferred_pending_confirmation';
      }
    }
    return next;
  }
  // Keep Unicode marks: Devanagari vowels/nukta/nasal marks are not letters,
  // and stripping them changed "हाँ जी" into non-matching fragments.
  const normalizedReply = (text) => String(text || '').normalize('NFKC').toLowerCase().replace(/[\u200c\u200d]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  const compactReply = (text) => normalizedReply(text).replace(/\s+/g, '');
  function classifyVoiceReply(text, context = null) {
    const words = normalizedReply(text), compact = compactReply(text), mentions = budgetMentions(text);
    // Core affirmation tokens (must match entire normalised string for compact phrases)
    const positiveCore = /^(?:haan|han|hnn|ha|ji|haan\s+ji|ji\s+haan|yes|yeah|yup|ok|okay|theek\s+hai|thik\s+hai|sahi\s+hai|correct|bilkul|exactly|हाँ|हां|जी|हाँ\s+जी|हां\s+जी|जी\s+हाँ|जी\s+हां|ठीक\s*है|सही\s*है|बिल्कुल)$/.test(words) ||
      /^(?:haanji|jihaan|theekhai|thikhai|sahihai|sahiyamount)$/.test(compact);
    // Extended: affirmation token at start, optionally followed by budget-confirmation words but NO numbers
    const positiveExtended = !mentions.length && /^(?:haan|han|ji|yes|ok|okay|theek|thik|sahi|bilkul|हाँ|हां|जी|ठीक|सही)\b/.test(words) &&
      /\b(?:budget|amount|theek\s*hai|thik\s*hai|sahi\s*hai|sahi\s*amount|bilkul\s*sahi|correct|haan|ji)\b/.test(words);
    const positive = positiveCore || positiveExtended;
    const negative = /^(?:nahi|nahin|no|nope|galat|नहीं|नही|गलत)(?:\s|$)/.test(words) || /^(?:nahi|nahin|nope|galat|नहीं|नही|गलत)$/.test(compact);
    // A rejection is meaningful only in a pending confirmation context. A
    // spoken replacement is a correction, never an automatic confirmation.
    if (context?.budgetCandidate !== null && context?.budgetCandidate !== undefined) {
      if (mentions.length && negative) return Object.freeze({ kind: 'correction', normalized: words });
      if (positive && !mentions.length) return Object.freeze({ kind: 'affirmation', normalized: words });
      if (negative && !mentions.length) return Object.freeze({ kind: 'rejection', normalized: words });
    }
    return Object.freeze({ kind: 'unrelated', normalized: words });
  }
  const negatedAfter = (text, mention) => /^(?:\s*[,.;:-]?\s*)(?:nahi|nahin|no|नहीं|नही)\b/i.test(text.slice(mention.end));
  function confirmPendingBudget(current, text, replyIntent = classifyVoiceReply(text, current)) {
    const candidate = current?.budgetCandidate;
    if (candidate === null || candidate === undefined) return null;
    const mentions = budgetMentions(text);
    const candidateStated = mentions.some((entry) => entry.amount === candidate && !negatedAfter(text, entry));
    const differentRejected = mentions.some((entry) => entry.amount !== candidate && negatedAfter(text, entry));
    if ((replyIntent.kind === 'affirmation' && !mentions.length) || (candidateStated && differentRejected)) return candidate;
    return null;
  }
  function applyVoiceTurn(current, text) {
    const incoming = extractRequirements(text);
    const before = current || newSession();
    const replyIntent = classifyVoiceReply(text, before);
    const confirmedBudget = confirmPendingBudget(before, text, replyIntent);
    let next = before;
    if (confirmedBudget !== null) next = { ...mergeSession(before, { ...incoming, budgetCandidate: null }), budget: confirmedBudget, budgetCandidate: null, budgetState: 'confirmed' };
    else {
      next = mergeSession(before, incoming);
      if (replyIntent.kind === 'rejection' && incoming.budgetCandidate === null) next = { ...next, budgetState: 'inferred_rejected_needs_correction' };
    }
    return Object.freeze({ session: next, incoming, replyIntent, confirmedBudget, budgetRejected: replyIntent.kind === 'rejection' && confirmedBudget === null, budgetPending: next.budgetCandidate !== null });
  }
  function applyTypedTurn(current, text) {
    const before = current || newSession();
    const incoming = extractRequirements(text);
    const mentions = budgetMentions(text);
    // Typed ₹/INR amounts are not subject to ASR's teen/tees ambiguity. Keep
    // multiple amounts, word-only amounts, and corrections on the existing
    // pending-confirmation path rather than silently choosing one.
    const explicitAmount = /(?:₹\s*|\b(?:inr|rs\.?)\s*)[0-9][0-9,]*/i.test(toAscii(text));
    if (explicitAmount && mentions.length === 1 && incoming.budgetCandidate !== null) {
      const next = { ...mergeSession(before, { ...incoming, budgetCandidate: null }), budget: incoming.budgetCandidate, budgetCandidate: null, budgetState: 'confirmed' };
      return Object.freeze({ session: next, incoming, replyIntent: Object.freeze({ kind: 'typed_explicit_budget', normalized: normalizedReply(text) }), confirmedBudget: incoming.budgetCandidate, budgetRejected: false, budgetPending: false, typedExplicitBudget: true });
    }
    return Object.freeze({ ...applyVoiceTurn(before, text), typedExplicitBudget: false });
  }
  function withoutUnconfirmedBudget(text) {
    let clean = String(text || '');
    // Preserve product/occasion words for the runtime, but never let a pending
    // number become a server-side requirement before the user confirms it.
    for (const mention of [...budgetMentions(clean)].sort((a, b) => b.index - a.index)) {
      clean = clean.slice(0, mention.index) + 'budget pending confirmation' + clean.slice(mention.end);
    }
    return clean.replace(/\bbudget pending confirmation\s*(?:ke\s+andar|under|below|tak|se\s+kam)?/gi, 'budget pending confirmation').trim();
  }
  function evaluateVoiceTranscript(text, confidence, context = null) {
    const transcript = String(text || '').trim();
    if (!transcript) return Object.freeze({ accepted: false, reason: 'empty_transcript', directShoppingAnswer: false });
    if (transcript.length > 2000) return Object.freeze({ accepted: false, reason: 'transcript_too_long', directShoppingAnswer: false });
    const incoming = extractRequirements(transcript);
    const replyIntent = classifyVoiceReply(transcript, context);
    const directShoppingAnswer = incoming.budgetCandidate !== null || incoming.occasion !== null ||
      incoming.category !== null || incoming.outfit !== null || incoming.colour !== null || incoming.twoPiece ||
      replyIntent.kind !== 'unrelated';
    if (!Number.isFinite(confidence)) return Object.freeze({ accepted: directShoppingAnswer, reason: directShoppingAnswer ? 'explicit_answer_without_confidence' : 'missing_confidence_without_explicit_answer', directShoppingAnswer });
    // A single fashion word often receives a lower sequence score from local ASR.
    // Keep its conservative floor, but do not discard an explicit known answer.
    if (confidence >= 0.55) return Object.freeze({ accepted: true, reason: 'confidence_threshold_met', directShoppingAnswer });
    if (directShoppingAnswer && confidence >= 0.25) return Object.freeze({ accepted: true, reason: 'explicit_answer_conservative_floor_met', directShoppingAnswer });
    return Object.freeze({ accepted: false, reason: directShoppingAnswer ? 'explicit_answer_below_conservative_floor' : 'confidence_below_threshold', directShoppingAnswer });
  }
  function shouldAcceptVoiceTranscript(text, confidence, context = null) {
    return evaluateVoiceTranscript(text, confidence, context).accepted;
  }
  function acceptVoiceTurn(current, text, confidence) {
    const acceptance = evaluateVoiceTranscript(text, confidence, current);
    if (!acceptance.accepted) return Object.freeze({ acceptance, turn: null });
    return Object.freeze({ acceptance, turn: applyVoiceTurn(current, text) });
  }
  function prepareSessionQuestion(session) {
    if (session.budgetCandidate !== null && session.budgetState === 'inferred_rejected_needs_correction') return 'Theek hai. Sahi budget amount kya hai? Jaise teen hazaar bol sakte hain.';
    if (session.budgetCandidate !== null) return `Maine budget ₹${session.budgetCandidate.toLocaleString('en-IN')} suna hai. Kya ye sahi hai? Haan ji boliye, ya sahi amount bolkar correction kijiye.`;
    if (session.budget === null) return 'Aapka budget kitna hai? Number mein bata sakte hain.';
    if (session.category === 'outfit' && session.occasion === 'wedding' && !session.outfit) return 'Shaadi ke liye lehenga-choli pasand hai ya sharara set?';
    if (session.category === 'outfit' && !session.colour) return 'Aapko kaunsa colour pasand hai?';
    if (!session.category) return 'Aap kis type ka product dhoondh rahe hain?';
    return 'Aapki shopping requirements taiyaar hain. Options dekhne ke liye haan boliye, ya koi correction bataiye.';
  }
  function prepareQuestion(request) {
    if (!request.original) return 'Please record or type your shopping request.';
    if (request.budgetCandidate !== null) return `Maine budget ₹${request.budgetCandidate.toLocaleString('en-IN')} suna hai. Kya ye sahi hai?`;
    return 'Aapka budget kitna hai? Number mein bata sakte hain.';
  }
  function followUp(request) {
    if (request.category === 'outfit' && request.occasion === 'wedding') return 'Shaadi ke outfit mein lehenga-choli pasand hai ya sharara set?';
    if (request.category === 'outfit') return 'Kis occasion ke liye outfit chahiye?';
    return 'Aap kis type ka product dhoondh rahe hain?';
  }
  root.SaarthiDialogueCore = Object.freeze({ toAscii, budgetMentions, extractBudget, extractRequirements, prepareQuestion, followUp, newSession, mergeSession, classifyVoiceReply, confirmPendingBudget, applyVoiceTurn, applyTypedTurn, acceptVoiceTurn, withoutUnconfirmedBudget, prepareSessionQuestion, shouldAcceptVoiceTranscript, evaluateVoiceTranscript });
})(globalThis);
