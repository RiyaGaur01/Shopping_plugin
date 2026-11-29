import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function dialogueCore() {
  const sandbox: { globalThis?: unknown; SaarthiDialogueCore?: any } = {}
  sandbox.globalThis = sandbox
  vm.runInNewContext(readFileSync(new URL('../extension/shoppingDialogueCore.js', import.meta.url), 'utf8'), sandbox)
  return sandbox.SaarthiDialogueCore
}

test('voice requirement guardrails retain confirmed budget and accept spoken colour corrections', () => {
  const core = dialogueCore()
  let state = core.newSession()
  let turn = core.applyVoiceTurn(state, 'Mujhe shaadi ke liye teen hazaar ke andar two-piece dress chahiye.')
  state = turn.session
  assert.equal(state.budget, null)
  assert.equal(state.budgetCandidate, 3000)
  assert.equal(state.budgetState, 'inferred_pending_confirmation')
  assert.equal(state.occasion, 'wedding')
  assert.equal(state.twoPiece, true)
  assert.match(core.withoutUnconfirmedBudget('Mujhe teen hazaar ke andar dress chahiye.'), /budget pending confirmation/i)
  assert.doesNotMatch(core.withoutUnconfirmedBudget('Mujhe teen hazaar ke andar dress chahiye.'), /teen hazaar/i)

  turn = core.applyVoiceTurn(state, 'Teen hazaar, tees hazaar nahi.')
  state = turn.session
  assert.equal(turn.confirmedBudget, 3000)
  assert.equal(state.budget, 3000)
  assert.equal(state.budgetCandidate, null)
  assert.equal(state.budgetState, 'confirmed')

  state = core.applyVoiceTurn(state, 'Lehenga.').session
  assert.equal(state.budget, 3000)
  assert.equal(state.outfit, 'lehenga-choli')
  assert.match(core.prepareSessionQuestion(state), /colour/i)
  assert.doesNotMatch(core.prepareSessionQuestion(state), /kis type ka product/i)

  state = core.applyVoiceTurn(state, 'Pink.').session
  assert.equal(state.colour, 'pink')
  state = core.applyVoiceTurn(state, 'Nahi, blue kar do.').session
  assert.equal(state.budget, 3000)
  assert.equal(state.colour, 'blue')

  state = core.applyVoiceTurn(state, 'Budget 5000 kar do.').session
  assert.equal(state.budget, 3000)
  assert.equal(state.budgetCandidate, 5000)
})

test('₹3,000 and ₹30,000 remain pending until the spoken confirmation resolves them', () => {
  const core = dialogueCore()
  let state = core.applyVoiceTurn(core.newSession(), 'Budget 30000 ke andar dress chahiye.').session
  assert.equal(state.budget, null)
  assert.equal(state.budgetCandidate, 30000)
  state = core.applyVoiceTurn(state, 'Nahi, teen hazaar.').session
  assert.equal(state.budget, null)
  assert.equal(state.budgetCandidate, 3000)
  const finalTurn = core.applyVoiceTurn(state, 'Teen hazaar, tees hazaar nahi.')
  assert.equal(finalTurn.confirmedBudget, 3000)
  assert.equal(finalTurn.session.budget, 3000)
})

test('short explicit fashion answers survive the conservative local-ASR confidence gate', () => {
  const core = dialogueCore()
  assert.equal(core.shouldAcceptVoiceTranscript('Lehenga', 0.3), true)
  assert.equal(core.shouldAcceptVoiceTranscript('Two-piece dress', 0.3), true)
  assert.equal(core.shouldAcceptVoiceTranscript('Blue colour', 0.3), true)
  assert.equal(core.shouldAcceptVoiceTranscript('unrelated noise', 0.3), false)
})

test('voice acceptance diagnostics distinguish a quiet explicit answer from noise without changing the threshold', () => {
  const core = dialogueCore()
  assert.deepEqual(
    {...core.evaluateVoiceTranscript('Teen hazaar', 0.24)},
    {accepted: false, reason: 'explicit_answer_below_conservative_floor', directShoppingAnswer: true},
  )
  assert.deepEqual(
    {...core.evaluateVoiceTranscript('Teen hazaar', 0.25)},
    {accepted: true, reason: 'explicit_answer_conservative_floor_met', directShoppingAnswer: true},
  )
  assert.deepEqual(
    {...core.evaluateVoiceTranscript('', 0.9)},
    {accepted: false, reason: 'empty_transcript', directShoppingAnswer: false},
  )
})

test('pending budgets accept natural affirmations but reject unrelated low-confidence ASR text', () => {
  const core = dialogueCore()
  for (const reply of ['haan', 'haan ji', 'hnn', 'yes', 'yup', 'theek hai', 'sahi hai', 'bilkul', 'exactly', 'Sahiyamount.']) {
    const pending = core.applyVoiceTurn(core.newSession(), 'teen hazaar ke andar outfit').session
    const judged = core.evaluateVoiceTranscript(reply, 0.347, pending)
    assert.equal(judged.accepted, true, reply)
    const turn = core.applyVoiceTurn(pending, reply)
    assert.equal(turn.confirmedBudget, 3000, reply)
    assert.equal(turn.session.budget, 3000, reply)
  }
  const pending = core.applyVoiceTurn(core.newSession(), 'teen hazaar ke andar outfit').session
  const unrelated = core.evaluateVoiceTranscript('はぁ', 0.498, pending)
  assert.equal(unrelated.accepted, false)
  assert.equal(unrelated.reason, 'confidence_below_threshold')
})

test('negative budget replies request a correction while spoken corrections remain pending', () => {
  const core = dialogueCore()
  let state = core.applyVoiceTurn(core.newSession(), 'tees hazaar ke andar outfit').session
  const rejected = core.applyVoiceTurn(state, 'nahi, galat')
  assert.equal(rejected.budgetRejected, true)
  assert.equal(rejected.session.budget, null)
  assert.equal(rejected.session.budgetCandidate, 30000)
  assert.match(core.prepareSessionQuestion(rejected.session), /sahi budget amount/i)

  state = core.applyVoiceTurn(rejected.session, 'nahi, teen hazaar').session
  assert.equal(state.budget, null)
  assert.equal(state.budgetCandidate, 3000)
  assert.equal(state.budgetState, 'inferred_pending_confirmation')
  assert.equal(core.applyVoiceTurn(state, 'haan ji').session.budget, 3000)
})

test('production voice acceptance confirms a pending budget for Hindi and Hinglish affirmations at observed confidence', () => {
  const core = dialogueCore(), confidence = 0.5333495577962756
  for (const reply of ['हाँ जी', 'हां जी', 'ji haan', 'sahi hai']) {
    const pending = core.applyVoiceTurn(core.newSession(), 'teen hazaar ke andar dress').session
    const production = core.acceptVoiceTurn(pending, reply, confidence)
    assert.equal(production.acceptance.accepted, true, reply)
    assert.equal(production.acceptance.reason, 'explicit_answer_conservative_floor_met', reply)
    assert.equal(production.turn.session.budget, 3000, reply)
    assert.equal(production.turn.session.budgetCandidate, null, reply)
  }
})

test('production voice acceptance keeps unknown, unrelated and conflicting corrections safe', () => {
  const core = dialogueCore(), confidence = 0.5333495577962756
  const pending = core.applyVoiceTurn(core.newSession(), 'teen hazaar ke andar dress').session
  const unknown = core.acceptVoiceTurn(pending, 'はぁ', confidence)
  assert.equal(unknown.acceptance.accepted, false)
  assert.equal(unknown.turn, null)
  const noPending = core.acceptVoiceTurn(core.newSession(), 'haan ji', confidence)
  assert.equal(noPending.acceptance.accepted, false)
  assert.equal(noPending.turn, null)
  const correction = core.acceptVoiceTurn(pending, 'nahi, paanch hazaar', confidence)
  assert.equal(correction.acceptance.accepted, true)
  assert.equal(correction.turn.confirmedBudget, null)
  assert.equal(correction.turn.session.budget, null)
  assert.equal(correction.turn.session.budgetCandidate, 5000)
  assert.equal(correction.turn.session.budgetState, 'inferred_pending_confirmation')
})

test('developer typed shopping input confirms one explicit numeric budget and retains the complete request', () => {
  const core = dialogueCore()
  const result = core.applyTypedTurn(core.newSession(), 'Mujhe ₹3,000 ke andar blue lehenga chahiye.')
  assert.equal(result.typedExplicitBudget, true)
  assert.equal(result.confirmedBudget, 3000)
  assert.equal(result.session.budget, 3000)
  assert.equal(result.session.budgetCandidate, null)
  assert.equal(result.session.budgetState, 'confirmed')
  assert.equal(result.session.outfit, 'lehenga-choli')
  assert.equal(result.session.category, 'outfit')
  assert.equal(result.session.colour, 'blue')
})

test('developer typed shopping input preserves ambiguity instead of choosing between two amounts', () => {
  const core = dialogueCore()
  const result = core.applyTypedTurn(core.newSession(), 'Mujhe ₹3,000, ₹30,000 nahi, ke andar lehenga chahiye.')
  assert.equal(result.typedExplicitBudget, false)
  assert.equal(result.session.budget, null)
  assert.equal(result.session.budgetCandidate, 3000)
  assert.equal(result.session.budgetState, 'inferred_pending_confirmation')
})


test('multi-turn: wedding outfit → budget pending → confirmed → pink lehenga-choli → revised to blue', () => {
  // Regression for the repeated-budget-question bug:
  // After budget is confirmed, subsequent turns must NOT reset it.
  const core = dialogueCore()

  // Turn 1: wedding two-piece dress — no budget yet
  let state = core.applyVoiceTurn(core.newSession(), 'Mujhe shaadi ke liye two-piece dress chahiye.').session
  assert.equal(state.occasion, 'wedding')
  assert.equal(state.twoPiece, true)
  assert.equal(state.budget, null, 'No budget yet after turn 1')
  assert.equal(state.budgetCandidate, null, 'No budget candidate after turn 1')

  // Turn 2: "Budget teen hazaar hai." — budget heard, stays pending (ASR ambiguity)
  state = core.applyVoiceTurn(state, 'Budget teen hazaar hai.').session
  assert.equal(state.budget, null, 'Budget not confirmed yet')
  assert.equal(state.budgetCandidate, 3000, 'Budget candidate 3000 set')
  assert.equal(state.budgetState, 'inferred_pending_confirmation')
  assert.equal(state.occasion, 'wedding', 'Occasion preserved after turn 2')

  // Turn 3: "Haan, budget sahi hai." — user confirms Rs 3000
  const confirmTurn = core.applyVoiceTurn(state, 'Haan, budget sahi hai.')
  state = confirmTurn.session
  assert.equal(confirmTurn.confirmedBudget, 3000, 'Budget confirmed by voice')
  assert.equal(state.budget, 3000, 'Budget is now confirmed')
  assert.equal(state.budgetCandidate, null, 'No pending candidate after confirmation')
  assert.equal(state.budgetState, 'confirmed')
  assert.equal(state.occasion, 'wedding', 'Occasion preserved after turn 3')

  // Turn 4: "Pink lehenga-choli chahiye." — outfit + colour; budget must NOT reset
  state = core.applyVoiceTurn(state, 'Pink lehenga-choli chahiye.').session
  assert.equal(state.budget, 3000, 'Budget preserved after turn 4 (regression check)')
  assert.equal(state.budgetCandidate, null, 'Budget candidate stays null after turn 4')
  assert.equal(state.outfit, 'lehenga-choli', 'Outfit set to lehenga-choli')
  assert.equal(state.colour, 'pink', 'Colour set to pink')
  assert.equal(state.occasion, 'wedding', 'Occasion preserved after turn 4')

  // Turn 5: "Nahi, pink ki jagah blue chahiye." — colour revised, budget preserved
  state = core.applyVoiceTurn(state, 'Nahi, pink ki jagah blue chahiye.').session
  assert.equal(state.budget, 3000, 'Budget preserved after colour correction (turn 5)')
  assert.equal(state.colour, 'blue', 'Colour revised to blue')
  assert.equal(state.outfit, 'lehenga-choli', 'Outfit preserved after turn 5')
  assert.equal(state.occasion, 'wedding', 'Occasion preserved after turn 5')

  // Final state: budget 3000, occasion wedding, outfit lehenga-choli, colour blue
  assert.equal(state.budget, 3000)
  assert.equal(state.occasion, 'wedding')
  assert.equal(state.outfit, 'lehenga-choli')
  assert.equal(state.colour, 'blue')
})

test('budget is NOT re-asked when already confirmed and unrelated constraint is added', () => {
  // prepareSessionQuestion must not emit a budget prompt when session.budget is confirmed
  const core = dialogueCore()
  let state = core.newSession()
  state = core.applyVoiceTurn(state, 'teen hazaar ke andar outfit').session
  state = core.applyVoiceTurn(state, 'haan ji').session   // confirm budget
  assert.equal(state.budget, 3000)
  // Add colour on a new turn — budget question must not reappear
  state = core.applyVoiceTurn(state, 'Pink colour chahiye.').session
  assert.equal(state.budget, 3000, 'Budget preserved after colour turn')
  const question = core.prepareSessionQuestion(state)
  assert.doesNotMatch(question, /budget.*kitna|aapka budget/i, 'Budget must not be re-asked when already confirmed')
})
