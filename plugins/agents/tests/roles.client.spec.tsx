// @vitest-environment jsdom
/** Render the role slot in the shared form so locking, validation and focus are observable. */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { OwnerOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  SubagentCardProps, SubagentLimitsCardState, SubagentModelSelectionCardState,
} from '@deepseek-ai/dsh-client-ui-settings-subagent/client'
import { SubagentCard } from '@deepseek-ai/dsh-client-ui-settings-subagent/src/client/SubagentCard.tsx'
import { en as cardCopy } from '@deepseek-ai/dsh-client-ui-settings-subagent/src/client/locales.ts'
import { SubagentRoleFields } from '../src/client/SubagentRoleFields.tsx'
import { roleCopy } from '../src/client/locales/roles.ts'
import type { SubagentRoleState } from '../src/client/subagent-role-editor.ts'

afterEach(cleanup)

const en = { ...cardCopy, ...roleCopy.en }
const t = (key: keyof typeof en) => en[key]

function renderSubagent(limitState: Partial<SubagentLimitsCardState> = {}, roleState: Partial<SubagentRoleState> = {}) {
  const settled = { available: true, writable: true, dirty: false, invalid: false, saving: false, failed: false }
  const limits = createSnapshotStore<SubagentLimitsCardState>({
    ...settled,
    maxDepth: { text: '3', overridden: false, invalid: false },
    maxActiveSubagents: { text: '8', overridden: false, invalid: false },
    ...limitState,
  })
  const models = createSnapshotStore<SubagentModelSelectionCardState & SubagentRoleState>({
    ...settled, enabled: false, candidates: [], defaultCandidates: [], defaultKey: undefined,
    catalogStatus: 'idle', catalogPartial: false, conflicted: false, missingAllowedModel: false,
    roles: [], roleModels: [], ...roleState,
  })
  const roleActions = {
    add: vi.fn<() => number | undefined>(), remove: vi.fn(), edit: vi.fn(),
    toggle: vi.fn(), selectModel: vi.fn(), selectEffort: vi.fn(),
  }
  const useRoleDraft = bindSnapshotSelector(models)
  const props = {
    view: 'page', t, save: vi.fn(), discard: vi.fn(),
    useSubagentLimitsCard: bindSnapshotSelector(limits),
    useSubagentModelSelectionCard: bindSnapshotSelector(models),
    renderSlot: (_key: string, owner: OwnerOf<'settings.subagent.model-fields'>) => {
      const fields = { ...owner, t, roleActions, useRoleDraft } as Parameters<typeof SubagentRoleFields>[0]
      return <SubagentRoleFields {...fields} />
    },
  } as SubagentCardProps
  render(<SubagentCard {...props} />)
  return { limits, models, actions: { roleActions } }
}

describe('Subagent custom role fields', () => {
  const role = { id: 'reviewer', description: 'Review changes', instructions: 'Read the diff.', enabled: true, permission: 'inherit' as const }
  const errors = { description: false, instructions: false }
  const fast = { provider: 'alpha', model: 'fast', key: 'alpha\0fast', providerName: 'Alpha', modelName: 'Fast', efforts: [{ id: 'low', name: 'Low' }] }

  it('opens a new draft, presents the full editor and keeps the edited role open after its ID changes', () => {
    const { models, actions } = renderSubagent()
    const section = within(screen.getByRole('region', { name: en.subagentRolesTitle }))
    const add = section.getByRole('button', { name: en.subagentRoleAdd })
    expect(section.getByText(en.subagentRolesEmpty)).toBeTruthy()
    fireEvent.click(add)
    expect(section.queryByRole('textbox', { name: en.subagentRoleId })).toBeNull()
    actions.roleActions.add.mockImplementation(() => {
      models.set({ ...models.getSnapshot(), dirty: true, invalid: true, roles: [
        { key: 7, role: { ...role, id: '', description: '', instructions: '' }, errors: { id: 'format', description: true, instructions: true } },
      ] })
      return 7
    })
    fireEvent.click(add)
    const id = section.getByRole('textbox', { name: en.subagentRoleId })
    expect(document.activeElement).toBe(id)
    expect(id.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
    fireEvent.change(id, { target: { value: role.id } })
    fireEvent.change(section.getByRole('textbox', { name: en.subagentRoleDescription }), { target: { value: role.description } })
    fireEvent.change(section.getByRole('textbox', { name: en.subagentRoleInstructions }), { target: { value: role.instructions } })
    expect(actions.roleActions.edit.mock.calls).toEqual([
      [7, { id: role.id }], [7, { description: role.description }], [7, { instructions: role.instructions }],
    ])
    act(() => { models.set({ ...models.getSnapshot(), invalid: false, roles: [{ key: 7, role, errors }] }) })
    expect(section.getByRole('textbox', { name: en.subagentRoleId })).toBe(id)
    const toggle = section.getByRole('switch', { name: en.subagentRoleEnable })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    expect(actions.roleActions.toggle).toHaveBeenCalledWith(7)

    const disclosure = section.getByRole('button', { name: role.id })
    fireEvent.click(disclosure)
    expect(section.queryByRole('textbox', { name: en.subagentRoleId })).toBeNull()
    expect(section.getByText(role.description)).toBeTruthy()
    fireEvent.click(disclosure)
    fireEvent.click(section.getByRole('button', { name: en.subagentRoleRemove }))
    expect(actions.roleActions.remove).toHaveBeenCalledWith(7)
    expect(document.activeElement).toBe(add)
  })

  it('presents menu choices for verified models and efforts and explains inherited permissions', () => {
    const { models, actions } = renderSubagent({}, {
      roles: [{ key: 2, role, errors }],
      roleModels: [fast, { ...fast, model: 'deep', key: 'alpha\0deep', modelName: 'Deep', efforts: [] }],
    })
    const section = within(screen.getByRole('region', { name: en.subagentRolesTitle }))
    fireEvent.click(section.getByRole('button', { name: role.id }))
    expect(section.queryByLabelText(en.subagentRoleEffort)).toBeNull()
    fireEvent.click(section.getByLabelText(en.subagentRoleModel))
    expect(screen.getByText('Alpha', { exact: true })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Deep · Alpha' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Fast · Alpha' }), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(section.getByLabelText(en.subagentRoleModel))
    fireEvent.click(screen.getByRole('menuitem', { name: en.subagentDefaultModelInherit }))
    expect(actions.roleActions.selectModel).not.toHaveBeenCalled()
    fireEvent.click(section.getByLabelText(en.subagentRoleModel))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Fast · Alpha' }))
    expect(actions.roleActions.selectModel).toHaveBeenCalledWith(2, fast.key)
    const model = { provider: fast.provider, model: fast.model }
    act(() => { models.set({ ...models.getSnapshot(), roles: [{ key: 2, role: { ...role, model }, errors }] }) })
    fireEvent.click(section.getByLabelText(en.subagentRoleEffort))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Low' }))
    expect(actions.roleActions.selectEffort).toHaveBeenCalledWith(2, 'low')
    fireEvent.click(section.getByLabelText(en.subagentRolePermission))
    fireEvent.click(screen.getByRole('menuitem', { name: en.subagentRolePermissionReadOnly }))
    expect(actions.roleActions.edit).toHaveBeenCalledWith(2, { permission: 'read-only' })
    expect(section.getByText(en.subagentRoleReadOnlyHint)).toBeTruthy()
    act(() => { models.set({ ...models.getSnapshot(), roles: [
      { key: 2, role: { ...role, permission: 'read-only', model: { ...model, reasoningEffort: 'low' } }, errors },
    ] }) })
    const effort = section.getByRole('button', { name: `${en.subagentRoleEffort} Low` })
    fireEvent.click(effort)
    fireEvent.click(screen.getByRole('menuitem', { name: en.subagentRoleEffortDefault }))
    expect(actions.roleActions.selectEffort).toHaveBeenLastCalledWith(2, undefined)
    const permission = section.getByRole('button', { name: `${en.subagentRolePermission} ${en.subagentRolePermissionReadOnly}` })
    fireEvent.click(permission)
    fireEvent.click(screen.getByRole('menuitem', { name: en.subagentRolePermissionInherit }))
    expect(actions.roleActions.edit).toHaveBeenLastCalledWith(2, { permission: 'inherit' })
    fireEvent.click(section.getByLabelText(en.subagentRoleModel))
    fireEvent.click(screen.getByRole('menuitem', { name: en.subagentDefaultModelInherit }))
    expect(actions.roleActions.selectModel).toHaveBeenLastCalledWith(2, undefined)
  })

  it('shows a retained binding and known versus unverified availability and locks all editors during save', () => {
    const row = { key: 2, role: { ...role, model: { provider: 'gone', model: 'model', reasoningEffort: 'high' } }, errors }
    const { limits, models } = renderSubagent({}, { roles: [{ ...row, bindingStatus: 'unavailable' }] })
    const section = within(screen.getByRole('region', { name: en.subagentRolesTitle }))
    expect(section.getByText(en.subagentRoleBindingUnavailable)).toBeTruthy()
    fireEvent.click(section.getByRole('button', { name: role.id }))
    expect(section.getByRole('button', { name: `${en.subagentRoleModel} gone/model` })).toBeTruthy()
    expect(section.getByRole('button', { name: `${en.subagentRoleEffort} high` })).toHaveProperty('disabled', true)
    act(() => { models.set({ ...models.getSnapshot(), roles: [{ ...row, bindingStatus: 'unverified', errors: { ...errors, id: 'duplicate' } }] }) })
    expect(section.queryByText(en.subagentRoleBindingUnavailable)).toBeNull()
    expect(section.getByText(en.subagentRoleBindingUnverified)).toBeTruthy()
    expect(section.getByText(en.subagentRoleIdDuplicate)).toBeTruthy()
    fireEvent.click(section.getByLabelText(en.subagentRolePermission))
    act(() => { limits.set({ ...limits.getSnapshot(), saving: true }) })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(section.getByLabelText(en.subagentRoleDescription)).toHaveProperty('disabled', true)
    expect(section.getByRole('button', { name: en.subagentRoleAdd })).toHaveProperty('disabled', true)
    expect(section.getByRole('button', { name: en.subagentRoleRemove })).toHaveProperty('disabled', true)
    expect(section.getByRole('switch')).toHaveProperty('disabled', true)
    fireEvent.click(section.getByRole('button', { name: role.id }))
    expect(section.getByText(en.subagentRoleInvalid)).toBeTruthy()
  })

  it('explains the role limit and moves focus to the section hint when removing a role at capacity', () => {
    const rows = Array.from({ length: 32 }, (_, key) => ({ key, role: { ...role, id: `reviewer-${key}` }, errors }))
    const { actions } = renderSubagent({}, { roles: rows })
    const section = within(screen.getByRole('region', { name: en.subagentRolesTitle }))
    expect(section.getByRole('button', { name: en.subagentRoleAdd })).toHaveProperty('disabled', true)
    expect(section.getByText(en.subagentRoleLimit)).toBeTruthy()
    fireEvent.click(section.getByRole('button', { name: 'reviewer-0' }))
    fireEvent.click(section.getByRole('button', { name: en.subagentRoleRemove }))
    expect(actions.roleActions.remove).toHaveBeenCalledWith(0)
    expect(document.activeElement).toBe(section.getByText(en.subagentRolesHint))
  })
})
