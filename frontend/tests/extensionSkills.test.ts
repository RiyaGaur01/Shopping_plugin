import assert from 'node:assert/strict'
import test from 'node:test'

import { extensionSkills, SkillRegistry } from '../extension/skills.ts'

test('product skill registry exposes the bounded receipt-backed Shopping integration', () => {
  const shopping = extensionSkills.get('shopping')
  const mail = extensionSkills.get('mail')
  assert.equal(shopping?.availability, 'available')
  assert.deepEqual(shopping?.requiredPermissions, ['active_tab', 'shopping_runtime'])
  assert.equal(mail?.availability, 'available')
  assert.deepEqual(mail?.requiredPermissions, ['mail_oauth'])
  assert.equal(extensionSkills.list().length, 2)
})

test('skill registration rejects duplicate and capability-free declarations', () => {
  const registry = new SkillRegistry()
  assert.throws(() => registry.register({
    id: 'shopping', label: 'Shopping', availability: 'contract_only',
    requiredPermissions: [], capabilities: [],
  }), /capabilities/)
  registry.register({
    id: 'shopping', label: 'Shopping', availability: 'contract_only',
    requiredPermissions: ['active_tab'], capabilities: ['propose_task'],
  })
  assert.throws(() => registry.register({
    id: 'shopping', label: 'Again', availability: 'contract_only',
    requiredPermissions: [], capabilities: ['observe_result'],
  }), /already registered/)
})
