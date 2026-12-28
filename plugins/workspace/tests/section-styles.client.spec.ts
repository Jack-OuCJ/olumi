/** Section controls share the header with workspace actions. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('lets the section toggle give way to the header actions', () => {
  const css = readFileSync(new URL('../src/client/rows/Sections.module.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.sectionToggle\s*\{[^}]*\bflex:\s*1\s*;/)
})
