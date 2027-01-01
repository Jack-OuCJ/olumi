import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import type { ReplayOverrideDoc } from '@deepseek-ai/dsh-llm-replay'
import { launchWebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage } from './support.ts'

it('shows a readable composer skill but copies and invokes its literal name once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'olumi-composer-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const replayOverride = join(dir, 'replay.override.json')
  const replay: ReplayOverrideDoc = [{ kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'Acknowledged' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'Acknowledged' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ] }]
  await writeFile(replayOverride, JSON.stringify(replay))
  const app = await launchWebScaffold({ replayFixture: join(dir, 'override-only.jsonl'), replayOverride })
  onTestFinished(() => app.close())
  for (const name of ['refactoring-ui', 'motion-design']) {
    const path = join(app.workspaceCwd, 'workspace', '.agents', 'skills', name)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'SKILL.md'), `---\nname: ${name}\ndescription: Test ${name}\n---\nInstructions for ${name}.\n`)
  }
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  await page.goto(app.authenticatedUrl)
  await connectFreshWorkspace(page, app.workspaceCwd)
  const input = page.locator('[data-composer-input]').last()
  await input.fill('请用 /ref')
  await page.getByRole('option', { name: /refactoring-ui/ }).waitFor()
  expect(await input.textContent()).toBe('请用 /ref')
  await input.press('Enter')
  await page.keyboard.insertText('给出 HTML')
  const skill = input.getByRole('button', { name: 'Skill: Refactoring UI' })
  await expect.poll(() => skill.count()).toBe(1)
  expect(await skill.evaluate(el => getComputedStyle(el, '::before').content)).toContain('Refactoring UI')
  expect(await skill.evaluate(el => getComputedStyle(el, '::after').maskImage)).not.toBe('none')
  expect(await input.textContent()).toBe('请用 /refactoring-ui 给出 HTML')
  const line = await input.evaluate(el => Number.parseFloat(getComputedStyle(el).lineHeight))
  expect(await skill.evaluate(el => el.getBoundingClientRect().height)).toBeLessThanOrEqual(line + 1)
  await input.fill('前 /refactoring-ui 后')
  await skill.evaluate(el => window.getSelection()?.collapse(el.firstChild, '/refactoring-u'.length))
  await expect.poll(() => skill.evaluate(el => getComputedStyle(el, '::before').content)).toBe('none')
  await input.press('Backspace')
  expect(await input.textContent()).toBe('前 /refactoring-i 后')
  expect(await skill.count()).toBe(0)
  await input.press('ControlOrMeta+z')
  await expect.poll(() => skill.evaluate(el => getComputedStyle(el, '::before').content)).toContain('Refactoring UI')
  const draft = '请用 /refactoring-ui 和 /motion-design @src/app.ts /unknown'
  await input.fill(draft)
  await input.getByRole('button', { name: 'Skill: Motion Design' }).waitFor()
  expect(await input.getByRole('button').count()).toBe(2)
  await input.press('ControlOrMeta+a')
  await input.press('ControlOrMeta+c')
  await input.fill('')
  await input.press('ControlOrMeta+v')
  await expect.poll(() => input.textContent()).toBe(draft)
  await skill.waitFor()
  await input.fill('/refactoring-ui check')
  await skill.waitFor()
  const settled = app.whenTurnSettled()
  await input.press('Enter')
  const session = app.ctx.sessions.get(await settled)
  const events = session?.snapshotEvents().filter(event => event.type === 'user/message') ?? []
  const instructions = events.filter(event => event.data.source.kind === 'skill-invocation')
  expect(instructions).toHaveLength(1)
  const body = instructions.flatMap(event => event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []))
  expect(body.join('')).toContain('Instructions for refactoring-ui.')
  expect(events.flatMap(event => event.data.content)).toContainEqual(expect.objectContaining({ text: '/refactoring-ui check' }))
  expect(await page.locator('[data-ref-chip="skill"]').allTextContents()).toEqual(['/refactoring-ui'])
})
