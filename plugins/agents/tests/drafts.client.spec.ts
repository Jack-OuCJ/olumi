/** Custom role changes must settle together with the model draft. */

import { describe, expect, it, vi } from 'vitest'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import { RemoteError, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { SubagentModelSelectionCardController } from '@deepseek-ai/dsh-client-ui-settings-subagent/src/client/subagent-model-selection-card-controller.ts'
import { SubagentRoleEditor, type SubagentRoleSettings } from '../src/client/subagent-role-editor.ts'

describe('custom role drafts', () => {
  const role = { id: 'review', description: 'Review changes', instructions: 'Read the diff.', enabled: true, permission: 'inherit' as const }
  const fast = { provider: 'alpha', model: 'fast' }
  const deep = { provider: 'beta', model: 'deep' }
  const groups: ModelProviderGroup[] = [
    { id: 'alpha', name: 'Alpha', models: [{ id: 'fast', name: 'Fast', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } }] },
    { id: 'beta', name: 'Beta', models: [{ id: 'deep', name: 'Deep' }] },
  ]

  function ready(
    settings: Partial<SubagentRoleSettings> = {},
    catalog = vi.fn().mockResolvedValue({ ok: true, value: { groups, failures: [] } }),
  ) {
    const host = stubConfigForm<SubagentRoleSettings>()
    host.publish({ status: 'ready', writable: true, revision: 3, value: { enabled: false, allowedModels: [fast], ...settings }, user: {} })
    host.mutate.mockImplementation((ops) => {
      const value = { ...host.scope.getSnapshot().value! }
      for (const op of ops) {
        if (op.op !== 'set') throw new Error('Unexpected removal')
        Reflect.set(value, op.path[0]!, op.value)
      }
      host.publish({ value })
      return Promise.resolve(true)
    })
    const controller = new SubagentModelSelectionCardController(host.scope, { remote: { models: { catalog } } } as never)
    const { draft, dispose } = controller.register(form => new SubagentRoleEditor(form))
    const face = { ...controller.inject(), roleActions: draft.actions() }
    const state = () => ({ ...draft.store.getSnapshot(), ...face.hooks.subagentModelSelectionCard.getSnapshot() })
    return { host, controller, dispose, face, actions: face.roleActions, state }
  }

  it('saves allowlist and role changes in one fenced mutation, then only rewrites roles for a role-only edit', async () => {
    const { host, face, state, actions } = ready()
    await vi.waitFor(() => { expect(state().roleModels).toHaveLength(2) })
    const key = actions.add()!
    actions.edit(key, { id: role.id, description: role.description, instructions: role.instructions, permission: 'read-only' })
    actions.toggle(key)
    face.toggleEnabled()
    expect(state().roleModels.map(item => item.key)).toEqual(['alpha\0fast'])
    actions.selectModel(key, undefined)
    actions.selectModel(key, 'beta\0deep')
    expect(state().roles[0]?.role.model).toBeUndefined()
    actions.selectModel(key, 'alpha\0fast')
    actions.selectEffort(key, 'missing')
    expect(state().roles[0]?.role.model).toEqual(fast)
    actions.selectEffort(key, 'low')
    actions.selectModel(key, 'alpha\0fast')
    const saved = { ...role, enabled: false, permission: 'read-only', model: { ...fast, reasoningEffort: 'low' } }
    face.save()
    await vi.waitFor(() => { expect(state().dirty).toBe(false) })
    expect(host.mutate).toHaveBeenCalledExactlyOnceWith([
      { op: 'set', path: ['enabled'], value: true },
      { op: 'set', path: ['allowedModels'], value: [fast] },
      { op: 'set', path: ['roles'], value: [saved] },
    ], 3)
    expect(state().roles[0]).toMatchObject({ key, role: saved })

    actions.selectEffort(key, undefined)
    expect(state().roles[0]?.role.model).toEqual(fast)
    actions.selectModel(key, undefined)
    actions.selectEffort(key, 'low')
    actions.edit(key, { id: 'reviewer' })
    face.save()
    await vi.waitFor(() => { expect(state().dirty).toBe(false) })
    expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['roles'], value: [
      { ...role, id: 'reviewer', enabled: false, permission: 'read-only' },
    ] }], 3)
    expect(state().roles[0]?.key).toBe(key)

    actions.remove(key)
    face.save()
    await vi.waitFor(() => { expect(state().dirty).toBe(false) })
    expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['roles'], value: [] }], 3)
  })

  it('retains excluded, disappeared, and temporarily unverified bindings with different feedback', async () => {
    const later = Promise.withResolvers<never>()
    const modelCatalog = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: { groups, failures: [] } })
      .mockImplementationOnce(() => later.promise)
      .mockResolvedValueOnce({ ok: true, value: {
        groups: [groups[1]], failures: [{ id: 'alpha', name: 'Alpha', message: 'offline' }],
      } })
      .mockResolvedValueOnce({ ok: true, value: { groups: [], failures: [] } })
    const roles = [{ ...role, model: { ...fast, reasoningEffort: 'old' } }, { ...role, id: 'research', model: deep }]
    const { controller, face, state, host } = ready({ roles }, modelCatalog)
    const status = () => state().roles.map(row => row.bindingStatus)
    expect(status()).toEqual(['unverified', 'unverified'])
    await vi.waitFor(() => { expect(status()).toEqual(['unavailable', undefined]) })
    face.toggleEnabled()
    expect(status()).toEqual(['unavailable', 'unavailable'])
    face.toggleEnabled()
    controller.refreshCatalog()
    expect(status()).toEqual(['unverified', 'unverified'])
    later.resolve({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) } as never)
    await vi.waitFor(() => { expect(state().catalogStatus).toBe('error') })
    expect(status()).toEqual(['unverified', 'unverified'])
    face.retryCatalog()
    await vi.waitFor(() => { expect(status()).toEqual(['unverified', undefined]) })
    controller.refreshCatalog()
    await vi.waitFor(() => { expect(status()).toEqual(['unavailable', 'unavailable']) })
    expect(state().roleModels).toEqual([])
    expect(state().roles.map(row => row.role)).toEqual(roles)
    expect(state().invalid).toBe(false)
    face.roleActions.edit(state().roles[1]!.key, { description: 'Research changes' })
    face.save()
    await vi.waitFor(() => { expect(state().dirty).toBe(false) })
    expect(host.scope.getSnapshot().value?.roles?.map(role => role.model)).toEqual(roles.map(role => role.model))
  })

  it('keeps externally saved duplicate rows separately editable so a user can repair them', async () => {
    const duplicate = { ...role, description: 'A second definition', enabled: false }
    const { host, face, state, actions } = ready({ roles: [role, duplicate] })
    expect(state().roles.map(row => row.errors.id)).toEqual(['duplicate', 'duplicate'])
    const [first, second] = state().roles
    expect(first?.key).not.toBe(second?.key)
    if (second === undefined) throw new Error('second role missing')
    actions.remove(second.key)
    expect(state().roles.map(row => row.role)).toEqual([role])
    expect(state().invalid).toBe(false)
    face.save()
    await vi.waitFor(() => { expect(state().dirty).toBe(false) })
    expect(host.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['roles'], value: [role] }], 3)
  })

  it('keeps a rejected role edit for retry and retires its actions after unload', async () => {
    const { host, state, actions, face, dispose, controller } = ready({ roles: [role] })
    const key = state().roles[0]!.key
    host.mutate.mockResolvedValueOnce(false)
    actions.edit(key, { permission: 'read-only' })
    face.save()
    await vi.waitFor(() => { expect(state()).toMatchObject({ failed: true, dirty: true, saving: false }) })
    expect(state().roles[0]?.role.permission).toBe('read-only')
    face.save()
    await vi.waitFor(() => { expect(state()).toMatchObject({ failed: false, dirty: false, saving: false }) })
    expect(host.mutate).toHaveBeenCalledTimes(2)
    expect(host.scope.getSnapshot().value?.roles).toEqual([{ ...role, permission: 'read-only' }])
    actions.remove(key)
    dispose()
    const next = controller.register(form => new SubagentRoleEditor(form))
    expect(actions.add()).toBeUndefined()
    actions.remove(key)
    face.save()
    expect(host.mutate).toHaveBeenCalledTimes(2)
    expect(next.draft.store.getSnapshot().roles[0]?.role.permission).toBe('read-only')
    next.dispose()
  })

  it.each([false, true])('reports a rejected role save across editor unload (remount: %s)', async (remount) => {
    const pending = Promise.withResolvers<boolean>()
    const { host, controller, face, actions, state, dispose } = ready({ roles: [role] })
    host.mutate.mockReturnValueOnce(pending.promise)
    actions.edit(state().roles[0]!.key, { permission: 'read-only' })
    face.save()
    expect(state().saving).toBe(true)
    dispose()
    const next = remount ? controller.register(form => new SubagentRoleEditor(form)) : undefined
    pending.resolve(false)
    await vi.waitFor(() => { expect(state()).toMatchObject({ saving: false, failed: true }) })
    expect(host.scope.getSnapshot().value?.roles).toEqual([role])
    if (next) expect(next.draft.store.getSnapshot().roles[0]?.role).toEqual(role)
    next?.dispose()
  })

  it('uses the refreshed revision after a rejected save reads back matching roles', async () => {
    const { host, state, actions, face } = ready({ roles: [role] })
    const updated = { ...role, description: 'Updated by another client' }
    host.mutate.mockImplementationOnce(async () => {
      host.publish({ revision: 4, value: { enabled: false, allowedModels: [fast], roles: [updated] } })
      return false
    })
    actions.edit(state().roles[0]!.key, { description: updated.description })
    face.save()
    await vi.waitFor(() => { expect(state()).toMatchObject({ saving: false, failed: true, dirty: false }) })
    face.toggleEnabled()
    face.save()
    expect(host.mutate).toHaveBeenCalledTimes(2)
    expect(host.mutate.mock.lastCall?.[1]).toBe(4)
    await vi.waitFor(() => { expect(state()).toMatchObject({ saving: false, failed: false, dirty: false }) })
  })

  it('drops a pending draft and stale row keys on a connection reset', async () => {
    const pending = Promise.withResolvers<boolean>()
    const { host, controller, face, state, actions } = ready({ roles: [role] })
    host.mutate.mockReturnValueOnce(pending.promise)
    const key = state().roles[0]!.key
    actions.edit(key, { instructions: 'Old host' })
    face.save()
    expect(state().saving).toBe(true)
    controller.resetConnection()
    const replacement = { ...role, instructions: 'New host' }
    host.publish({ value: { enabled: false, allowedModels: [fast], roles: [replacement] } })
    pending.resolve(false)
    await pending.promise
    actions.remove(key)
    expect(state().roles.map(row => row.role)).toEqual([replacement])
    expect(state()).toMatchObject({ failed: false, dirty: false, saving: false })
  })

  it('blocks invalid and stale edits and preserves valid roles when the limit is reached', async () => {
    const roles = Array.from({ length: 31 }, (_, index) => ({ ...role, id: `review-${index}` }))
    const { host, face, actions, state } = ready({ roles })
    const key = actions.add()!
    expect(actions.add()).toBeUndefined()
    actions.edit(key, { id: 'Review', description: ' ', instructions: 'x'.repeat(16_001) })
    expect(state().roles.at(-1)?.errors).toEqual({ id: 'format', description: true, instructions: true })
    actions.edit(key, { id: 'review-0', description: 'x'.repeat(513), instructions: ' ' })
    expect(state().roles.at(-1)?.errors).toEqual({ id: 'duplicate', description: true, instructions: true })
    face.save()
    expect(host.mutate).not.toHaveBeenCalled()
    expect(state()).toMatchObject({ dirty: true, invalid: true, missingAllowedModel: false })

    actions.edit(key, { id: `r${'x'.repeat(31)}`, description: 'x'.repeat(512), instructions: 'x'.repeat(16_000) })
    expect(state().invalid).toBe(false)
    host.publish({ revision: 4 })
    expect(state().conflicted).toBe(true)
    face.save()
    expect(host.mutate).not.toHaveBeenCalled()
    face.discard()
    expect(state().roles.map(row => row.role)).toEqual(roles)
    expect(state()).toMatchObject({ dirty: false, invalid: false, conflicted: false })
    actions.remove(key)
    actions.edit(key, { id: 'discarded' })
    expect(state().dirty).toBe(false)

    host.publish({ writable: false })
    expect(actions.add()).toBeUndefined()
    actions.edit(state().roles[0]!.key, { id: 'not-editable' })
    actions.remove(state().roles[0]!.key)
    expect(state().roles.map(row => row.role)).toEqual(roles)
  })
})
