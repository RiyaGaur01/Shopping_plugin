/**
 * Extension-local skill contracts. Definitions are declarative: registering a
 * skill does not grant permissions, start a task, or imply an integration.
 */
export type SaarthiSkillId = 'shopping' | 'mail'
export type SkillPermission = 'active_tab' | 'shopping_runtime' | 'mail_oauth'
export type SkillCapability = 'understand_request' | 'propose_task' | 'observe_result'
export type SkillAvailability = 'available' | 'contract_only'

export interface SkillTask {
  taskId: string
  capability: SkillCapability
  userAuthorized: boolean
}

export interface SkillResult {
  skillId: SaarthiSkillId
  status: 'not_started' | 'proposed' | 'observed' | 'failed'
  message: string
  receiptId?: string
}

export interface SaarthiSkillDefinition {
  id: SaarthiSkillId
  label: string
  availability: SkillAvailability
  requiredPermissions: readonly SkillPermission[]
  capabilities: readonly SkillCapability[]
}

export class SkillRegistry {
  private readonly skills = new Map<SaarthiSkillId, SaarthiSkillDefinition>()

  register(definition: SaarthiSkillDefinition): void {
    if (this.skills.has(definition.id)) throw new Error(`Skill already registered: ${definition.id}`)
    if (!definition.capabilities.length) throw new Error(`Skill must declare capabilities: ${definition.id}`)
    this.skills.set(definition.id, Object.freeze({
      ...definition,
      requiredPermissions: Object.freeze([...definition.requiredPermissions]),
      capabilities: Object.freeze([...definition.capabilities]),
    }))
  }

  get(id: SaarthiSkillId): SaarthiSkillDefinition | undefined {
    return this.skills.get(id)
  }

  list(): readonly SaarthiSkillDefinition[] {
    return Object.freeze([...this.skills.values()])
  }
}

export const extensionSkills = new SkillRegistry()

extensionSkills.register({
  id: 'shopping',
  label: 'Shopping',
  // Bounded, receipt-backed Amazon India research runs only after the Brain
  // proposes market work and the user has explicitly authorized it.
  availability: 'available',
  requiredPermissions: ['active_tab', 'shopping_runtime'],
  capabilities: ['understand_request', 'propose_task', 'observe_result'],
})

extensionSkills.register({
  id: 'mail',
  label: 'Mail',
  // This exposes only the authenticated backend's bounded read/draft path.
  // Gmail OAuth configuration and an explicit connected account are still required.
  availability: 'available',
  requiredPermissions: ['mail_oauth'],
  capabilities: ['understand_request', 'propose_task', 'observe_result'],
})
