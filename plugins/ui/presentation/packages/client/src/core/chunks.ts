import { FEATURE_LOADERS } from 'virtual:dsh-claude-style/features'
import { PACKAGE_NAME } from '../constants'
import type { FeatureInstall } from './feature'

/** DSH shares pending imports and module instances; do not cache failed requests here. */
export async function loadFeatureChunk(id: string): Promise<FeatureInstall> {
  const load = FEATURE_LOADERS[id]
  if (!Object.hasOwn(FEATURE_LOADERS, id) || !load) throw new Error(`${PACKAGE_NAME}: unknown feature ${id}`)
  const { install } = await load()
  if (typeof install !== 'function') throw new Error(`${PACKAGE_NAME}: no install export for ${id}`)
  return install
}
