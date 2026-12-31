/** Private Host services owned by the active olumi-ui presentation scope. */
import type { DshContext, HostConfigSource } from '../../engine/node/dsh.ts'
import { registerDiagramSkill } from './diagram-skill.ts'
import { registerRoutes } from './routes.ts'
import { createUsage } from './usage.ts'
import { registerWidgetUsage } from './widget-usage.ts'

export function apply(ctx: DshContext, config?: HostConfigSource, observe?: (listener: () => void) => () => void) {
  // Share the same lazy fold between HTTP and the permissioned widget capability.
  const usage = createUsage(ctx)
  ctx.effect?.(() => () => usage.dispose())
  ctx.inject?.(['webServer'], scope => registerRoutes(scope, config, usage, observe))
  registerDiagramSkill(ctx, config, observe)
  registerWidgetUsage(ctx, usage)
}
