// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
  Button, Combobox, ContextPicker, Dialog, EmptyState, Feedback, Input, Select, SettingsRow, StatusIndicator,
} from '../src/client/components/index.ts'
import { ComposerLayout, SettingsGroup, SettingsLayout } from '../src/client/layouts/index.ts'

afterEach(cleanup)

const options = [{ value: 'auto', label: 'Default' }, { value: 'maple', label: 'Maple Mono' }]

it('dismisses the portal before its dialog and restores each opener without committing', () => {
  const change = vi.fn()
  function Form() {
    const [open, setOpen] = useState(false)
    const close = () => { setOpen(false) }
    return <>
      <Button onClick={() => { setOpen(true) }}>Edit</Button>
      <Dialog open={open} title="Preferences" actions={<Button onClick={close}>Cancel</Button>} onClose={close}>
        <Select label="Font" options={options} value="auto" onChange={change} />
      </Dialog>
    </>
  }
  render(<Form />)
  const opener = screen.getByText('Edit')
  opener.focus()
  fireEvent.click(opener)
  const trigger = screen.getByRole('button', { name: /Font/ })
  expect(document.activeElement).toBe(trigger)
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  expect(screen.getByRole('dialog').contains(screen.getByRole('menu'))).toBe(false)
  fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(opener)
  expect(change).not.toHaveBeenCalled()
})

it('keeps IME confirmation out of form submission and lets the user recover from an empty search', () => {
  const submit = vi.fn()
  const change = vi.fn()
  render(<form onSubmit={submit}>
    <Combobox label="Font" value="auto" options={options} emptyLabel="No matches" onChange={change} />
  </form>)
  const button = screen.getByRole('button', { name: /Font/ })
  fireEvent.click(button)
  const input = screen.getByRole('searchbox', { name: 'Font' })
  fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: 'ma' } })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.compositionEnd(input)
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.keyUp(input, { key: 'Enter' })
  fireEvent.change(input, { target: { value: '字' } })
  expect(screen.getByRole('status').textContent).toBe('No matches')
  expect(document.activeElement).toBe(input)
  expect(change).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: 'ｍaple' } })
  expect(screen.getByRole('menuitem').textContent).toBe('Maple Mono')
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(change.mock.calls).toEqual([['maple']])
  expect(submit).not.toHaveBeenCalled()
  expect(button.textContent).toContain('Default')
})

it('offers manual input without enumeration and does not bypass a disabled choice', () => {
  const change = vi.fn()
  render(<Combobox label="Font" value="Default" options={[{ value: 'blocked', label: 'Blocked', disabled: true }]}
    emptyLabel="No matches" allowCustom onChange={change} />)
  fireEvent.click(screen.getByRole('button'))
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: 'Blocked' } })
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(change).not.toHaveBeenCalled()
  fireEvent.change(search, { target: { value: '  手写字体 ' } })
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(change.mock.calls).toEqual([['手写字体']])
})

it('switches context once without sending or losing the composer draft; disabling closes the popup', () => {
  const change = vi.fn()
  const send = vi.fn()
  function Composer({ busy }: { busy: boolean }) {
    const context = <ContextPicker label="Folder" value="a" disabled={busy} onChange={change}
      options={[{ value: 'a', label: 'Work' }, { value: 'b', label: 'Personal' }]} />
    return <ComposerLayout context={context} send={<Button onClick={send}>Send</Button>} model="Model">
      <textarea aria-label="Message" />
    </ComposerLayout>
  }
  const view = render(<Composer busy={false} />)
  const draft = screen.getByRole('textbox')
  fireEvent.change(draft, { target: { value: 'In progress' } })
  const trigger = screen.getByRole('button', { name: /Folder/ })
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Personal' }))
  expect(change.mock.calls).toEqual([['b']])
  fireEvent.click(trigger)
  view.rerender(<Composer busy />)
  expect(screen.queryByRole('menu')).toBeNull()
  view.rerender(<Composer busy={false} />)
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.getByDisplayValue('In progress')).toBe(draft)
  expect(send).not.toHaveBeenCalled()
})

it('keeps the field and the recovery action together without losing the failed value', () => {
  const retry = vi.fn()
  function Settings({ busy }: { busy: boolean }) {
    return <SettingsLayout title="Appearance">
      <SettingsGroup title="Fonts">
        <SettingsRow label="Code" description="Code only" error="Cannot save">
          <Input aria-label="Code" defaultValue="Maple" />
          <Feedback title="Offline" action={{ label: 'Retry', onClick: retry, disabled: busy }} />
          {busy && <StatusIndicator label="Saving" state="ongoing" />}
        </SettingsRow>
      </SettingsGroup>
    </SettingsLayout>
  }
  const view = render(<Settings busy={false} />)
  const row = screen.getByRole('group', { name: 'Code' })
  expect(row.contains(screen.getByText('Cannot save'))).toBe(true)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Maple Mono' } })
  fireEvent.click(screen.getByText('Retry'))
  view.rerender(<Settings busy />)
  fireEvent.click(screen.getByText('Retry'))
  expect(retry).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('status').textContent).toBe('Saving')
  expect(screen.getByDisplayValue('Maple Mono')).toBeTruthy()
  view.rerender(<EmptyState title="No fonts" action={{ label: 'Refresh', onClick: retry }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(retry).toHaveBeenCalledTimes(2)
})
