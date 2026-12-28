/** Custom role drafts share the model card's revision and save lifecycle. */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SubagentModelDraftForm, SubagentModelSelectionSettings } from '@deepseek-ai/dsh-client-ui-settings-subagent/client'
import {
  MAX_SUBAGENT_ROLES, roleHasErrors, sameRoles, validateRoles, type SubagentRole, type SubagentRoleActions,
  type SubagentRoleDraft, type SubagentRoleErrors, type SubagentRoleModel, type SubagentRoleModelCandidate, type SubagentRoleRow,
} from './subagent-role-draft.ts'

type RoleCatalog = ReturnType<SubagentModelDraftForm['catalog']>

/** Host settings predating custom roles have no roles field. */
export interface SubagentRoleSettings extends SubagentModelSelectionSettings {
  roles?: readonly SubagentRole[]
}

/** Only the role slot subscribes to these rows and model choices. */
export interface SubagentRoleState {
  roles: readonly SubagentRoleRow[]
  roleModels: readonly SubagentRoleModelCandidate[]
  invalid: boolean
}

/** Per-card role identities, edits and model bindings. */
export class SubagentRoleEditor {
  private draftRoles: readonly SubagentRoleDraft[] | undefined
  private roleKeys = new Map<string, number[]>()
  private nextRoleKey = 0
  readonly store: SnapshotStore<SubagentRoleState>

  /** @param form - Live settings and shared draft operations for this card. */
  constructor(private readonly form: SubagentModelDraftForm) {
    this.store = createSnapshotStore(this.projection())
  }

  /**
   * Bind role controls to the active draft.
   * @returns Actions that recheck write access on each edit.
   */
  actions(): SubagentRoleActions {
    return {
      add: () => this.addRole(),
      remove: (key) => { this.removeRole(key) },
      edit: (key, fields) => { this.updateRole(key, role => ({ ...role, ...fields })) },
      toggle: (key) => { this.updateRole(key, role => ({ ...role, enabled: !role.enabled })) },
      selectModel: (key, modelKey) => { this.selectRoleModel(key, modelKey) },
      selectEffort: (key, effort) => { this.selectRoleEffort(key, effort) },
    }
  }

  private currentRoles(): readonly SubagentRole[] {
    const settings: SubagentRoleSettings | undefined = this.form.current()
    return (settings?.roles ?? []).map(({ model, ...role }) => {
      if (model == null) return role
      const { provider, model: modelId, reasoningEffort } = model
      return { ...role, model: { provider, model: modelId, ...reasoningEffort == null ? {} : { reasoningEffort } } }
    })
  }

  private currentRoleDrafts(): SubagentRoleDraft[] {
    const previous = this.roleKeys
    const keys = new Map<string, number[]>()
    const drafts = this.currentRoles().map((role) => {
      // Direct settings edits can contain duplicate ids; keep every occurrence editable.
      const siblings = keys.get(role.id) ?? []
      const key = previous.get(role.id)?.[siblings.length] ?? this.nextRoleKey++
      siblings.push(key)
      keys.set(role.id, siblings)
      return { key, role }
    })
    this.roleKeys = keys
    return drafts
  }

  /** Capture the saved roles when any field starts the shared draft. */
  beginDraft(): void {
    this.draftRoles = this.currentRoleDrafts()
  }

  /**
   * Compare ordered definitions.
   * @returns True when no staged change remains.
   */
  matchesHost(): boolean {
    return this.draftRoles === undefined || sameRoles(this.currentRoles(), this.draftRoles.map(draft => draft.role))
  }

  /**
   * Drop the draft.
   * @param landed - Preserve row identities only after Host acceptance.
   */
  clearDraft(landed: boolean): void {
    if (landed && this.draftRoles !== undefined) {
      this.roleKeys = new Map(this.draftRoles.map(({ key, role }) => [role.id, [key]]))
    }
    this.draftRoles = undefined
  }

  /** Forget row identities from the previous Host without reusing stale action keys. */
  resetConnection(): void {
    this.roleKeys.clear()
  }

  private addRole(): number | undefined {
    if (!this.form.writable()) return undefined
    const drafts = this.desiredRoleDrafts()
    if (drafts.length >= MAX_SUBAGENT_ROLES) return undefined
    const key = this.nextRoleKey++
    this.stageRoles([...drafts, { key, role: { id: '', description: '', instructions: '', enabled: true, permission: 'inherit' } }])
    return key
  }

  private removeRole(key: number): void {
    if (!this.form.writable()) return
    const drafts = this.desiredRoleDrafts()
    const next = drafts.filter(draft => draft.key !== key)
    if (next.length !== drafts.length) this.stageRoles(next)
  }

  private updateRole(key: number, edit: (role: SubagentRole) => SubagentRole): void {
    if (!this.form.writable()) return
    const drafts = this.desiredRoleDrafts()
    const index = drafts.findIndex(draft => draft.key === key)
    const draft = drafts[index]
    if (draft === undefined) return
    const next = edit(draft.role)
    if (next !== draft.role) this.stageRoles(drafts.with(index, { key, role: next }))
  }

  private stageRoles(drafts: readonly SubagentRoleDraft[]): void {
    this.form.beginDraft()
    this.draftRoles = drafts
    this.form.publishEdit()
  }

  private selectRoleModel(key: number, modelKey: string | undefined): void {
    this.updateRole(key, (role) => {
      if (modelKey === undefined) {
        const { model, ...inherit } = role
        return model === undefined ? role : inherit
      }
      const candidate = this.roleModels(this.form.catalog()).find(model => model.key === modelKey)
      return candidate === undefined || (role.model !== undefined && this.form.modelKey(role.model) === modelKey)
        ? role
        : { ...role, model: { provider: candidate.provider, model: candidate.model } }
    })
  }

  private selectRoleEffort(key: number, effort: string | undefined): void {
    this.updateRole(key, (role) => {
      if (role.model === undefined || role.model.reasoningEffort === effort) return role
      const { provider, model } = role.model
      const candidate = this.roleModels(this.form.catalog()).find(
        candidate => candidate.provider === provider && candidate.model === model,
      )
      if (candidate === undefined || (effort !== undefined && !candidate.efforts.some(choice => choice.id === effort))) return role
      return { ...role, model: { provider, model, ...effort === undefined ? {} : { reasoningEffort: effort } } }
    })
  }

  private desiredRoleDrafts(): readonly SubagentRoleDraft[] {
    return this.draftRoles ?? this.currentRoleDrafts()
  }

  /**
   * Validate the draft.
   * @returns Role operations for a changed, valid draft and its validation status.
   */
  prepareSave(): { operations: { op: 'set'; path: string[]; value: SubagentRole[] }[]; invalid: boolean } {
    const drafts = this.desiredRoleDrafts()
    const desiredRoles = drafts.map(draft => draft.role)
    const invalid = validateRoles(drafts).some(roleHasErrors)
    if (invalid || sameRoles(this.currentRoles(), desiredRoles)) return { operations: [], invalid }
    const value = desiredRoles.map(({ model, ...role }) => ({ ...role, ...model === undefined ? {} : { model: { ...model } } }))
    return { operations: [{ op: 'set', path: ['roles'], value }], invalid }
  }

  private roleModels({ ready, allowed, groups }: RoleCatalog): SubagentRoleModelCandidate[] {
    if (!ready) return []
    return groups.flatMap(group => group.models.flatMap((model) => {
      const route = { provider: group.id, model: model.id }
      const key = this.form.modelKey(route)
      return !allowed(key) ? [] : [{
        ...route, key, providerName: group.name, modelName: model.name, efforts: model.reasoning?.efforts ?? [],
      }]
    }))
  }

  private bindingStatus(
    binding: SubagentRoleModel | undefined,
    models: ReadonlyMap<string, SubagentRoleModelCandidate>,
    { allowed, ready, providerFailed }: RoleCatalog,
  ): SubagentRoleRow['bindingStatus'] {
    if (binding === undefined) return undefined
    const key = this.form.modelKey(binding)
    if (!allowed(key)) return 'unavailable'
    if (!ready || providerFailed(binding.provider)) return 'unverified'
    const model = models.get(key)
    return model === undefined
      || (binding.reasoningEffort !== undefined && !model.efforts.some(effort => effort.id === binding.reasoningEffort))
      ? 'unavailable'
      : undefined
  }

  /** @returns Whether the newly published rows block the shared save. */
  publish(): boolean {
    const state = this.projection()
    this.store.set(state)
    return state.invalid
  }

  private projection(): SubagentRoleState {
    const catalog = this.form.catalog()
    const roleModels = this.roleModels(catalog)
    const modelByKey = new Map(roleModels.map(model => [model.key, model]))
    const drafts = this.desiredRoleDrafts()
    const errors = validateRoles(drafts)
    const roles = drafts.map((draft, index): SubagentRoleRow => {
      const bindingStatus = this.bindingStatus(draft.role.model, modelByKey, catalog)
      const draftErrors = errors[index] as SubagentRoleErrors // validateRoles maps this same draft array.
      return { ...draft, errors: draftErrors, ...bindingStatus === undefined ? {} : { bindingStatus } }
    })
    return { roles, roleModels, invalid: errors.some(roleHasErrors) }
  }
}
