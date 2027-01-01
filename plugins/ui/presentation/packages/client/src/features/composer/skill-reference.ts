import { COMPOSER_INPUT_SELECTOR, COMPOSER_TEXT_REF_ATTRIBUTE } from '../../../../contracts/src/dom.ts'
import { setAttributeIfChanged } from '../../../../engine/src/dom.ts'
import { createCopy } from '../../core/i18n'
import COPY from './composer.copy.json'

const copy = createCopy(COPY)
const reference = `${COMPOSER_INPUT_SELECTOR} [${COMPOSER_TEXT_REF_ATTRIBUTE}]`
const label = 'data-olumi-skill'
const editing = 'data-olumi-skill-editing'
const acronyms = new Set(['ai', 'api', 'cli', 'css', 'html', 'http', 'json', 'pdf', 'sql', 'svg', 'ui', 'ux'])

function displayName(name: string) {
  return name.split('-').map((word) => {
    if (acronyms.has(word)) return word.toUpperCase()
    if (!/^[a-z][a-z0-9]*$/.test(word)) return word
    return word.charAt(0).toUpperCase() + word.slice(1)
  }).join(' ')
}

function clear(node: HTMLElement) {
  if (!node.hasAttribute(label)) return
  for (const attr of [label, editing, 'role', 'aria-label']) node.removeAttribute(attr)
}

/** Only the skill catalog decorates slash text references. Commands have their own nodes. */
export function createSkillReferences() {
  let current: HTMLElement | null = null
  let offset = 0
  // Expose literal characters while moving through a token, without changing Lexical's text or selection.
  function selectionChanged() {
    const selection = document.getSelection()
    const focus = selection?.focusNode
    const at = selection?.focusOffset ?? 0
    const parent = focus?.parentElement
    const next = focus instanceof Text && at > 0 && at < focus.length && parent?.hasAttribute(label) ? parent : null
    if (next === current && at === offset) return
    current?.removeAttribute(editing)
    next?.setAttribute(editing, '')
    current = next
    offset = at
  }
  document.addEventListener('selectionchange', selectionChanged)
  return {
    sync(cards: readonly HTMLElement[]) {
      if (!cards.length) return
      const selection = document.getSelection()
      for (const card of cards) {
        for (const node of card.querySelectorAll<HTMLElement>(reference)) {
          const raw = node.textContent ?? ''
          if (!raw.startsWith('/')) {
            clear(node)
            continue
          }
          // Undo can restore a match with its caret inside. Show the label until the caret moves.
          if (!node.hasAttribute(label) && selection?.focusNode?.parentElement === node) {
            current?.removeAttribute(editing)
            current = node
            offset = selection.focusOffset
          }
          const name = displayName(raw.slice(1))
          setAttributeIfChanged(node, label, name)
          setAttributeIfChanged(node, 'role', 'button')
          setAttributeIfChanged(node, 'aria-label', copy('skillReference', { name }))
        }
      }
      selectionChanged()
    },
    dispose() {
      document.removeEventListener('selectionchange', selectionChanged)
      for (const node of document.querySelectorAll<HTMLElement>(`[${label}]`)) clear(node)
    },
  }
}
