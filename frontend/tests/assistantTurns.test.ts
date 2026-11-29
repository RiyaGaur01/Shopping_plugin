import test from 'node:test'
import assert from 'node:assert/strict'
import { AssistantTurns } from '../src/services/assistantTurns.ts'

test('typed and voice turns have one synchronous owner', () => {
  const turns = new AssistantTurns()
  const typed = turns.begin()!
  assert.equal(turns.begin(), null)
  turns.finish(typed)
  assert.ok(turns.begin())
})
test('cancelled turn cannot finish or issue late actions in a replacement session', () => {
  const turns = new AssistantTurns()
  const first = turns.begin()!
  turns.cancel()
  const next = turns.begin()!
  assert.equal(turns.current(first), false)
  turns.finish(first)
  assert.equal(turns.current(next), true)
})
