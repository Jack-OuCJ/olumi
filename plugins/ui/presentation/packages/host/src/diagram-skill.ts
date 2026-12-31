import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PACKAGE_NAME } from '../../contracts/src/package.ts'
import { PREFS } from '../../contracts/src/prefs.ts'
import { readField, type DshContext, type HostConfigSource } from '../../engine/node/dsh.ts'
import { packageRoot } from './paths.ts'

const summary = {
  name: 'olumi-diagram',
  description: 'Use by default for UI layout diagrams and wireframes in chat, including sketches you add to an explanation. Draw or revise Mermaid architecture diagrams, flowcharts and sequence diagrams, including walkthroughs. Skip text-only and table-only requests.',
  invocation: { modelInvocable: true, userInvocable: true },
  source: 'bundled',
  provider: PACKAGE_NAME,
} as const

/** Invalidate the cached skill catalog when the volatile preference changes. */
export function registerDiagramSkill(ctx: DshContext, config: HostConfigSource, observe?: (listener: () => void) => () => void) {
  function enabled() {
    const value = readField(ctx, config, 'chatDiagrams')
    return typeof value === 'boolean' ? value : PREFS.chatDiagrams.default
  }

  ctx.inject?.(['skills'], scope => {
    scope.skills?.registerProvider?.(control => {
      let visible = enabled()
      // Only the entry fiber receives volatile updates, not this skills injection.
      scope.effect(() => observe?.(() => {
        const next = enabled()
        if (next === visible) return
        visible = next
        control.invalidate()
      }))
      const path = join(packageRoot(), 'skills', summary.name, 'SKILL.md')
      return {
        name: summary.provider,
        // Keep user and project skills ahead of the built-in (BUNDLED_SKILL_RANK).
        async list() { return enabled() && !control.signal.aborted ? [{ ...summary, rank: 600, locator: path }] : [] },
        async get(_candidate, { signal }) {
          if (!enabled() || control.signal.aborted) return undefined
          const content = await readFile(path, { encoding: 'utf8', signal })
          return enabled() && !control.signal.aborted ? { ...summary, content } : undefined
        },
      }
    })
  })
}
