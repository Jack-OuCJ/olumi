import type { HostContext } from '../../../engine/src/host.ts'
import { resetIdentity } from '../shared/identity'

export let hostCtx: HostContext | null = null

export function setHostContext(ctx: HostContext | null) {
  hostCtx = ctx
  resetIdentity()
}
