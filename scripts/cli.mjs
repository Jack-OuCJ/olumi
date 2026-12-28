import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { prepare, product, root } from './engine.mjs'
import { checkRelease, exportCandidate, upgrade } from './upgrade.mjs'

const [command, ...args] = process.argv.slice(2)
async function main() {
  if (JSON.parse(readFileSync(join(root, 'package.json'))).version !== product.version) throw Error('Product versions differ')
  if (command === 'check') return checkRelease(args[0])
  if (command === 'export') return exportCandidate(args[0])
  if (command === 'prepare' || command === 'refresh') return prepare({ refresh: command === 'refresh' })
  if (command === 'upgrade') return prepare({ onPrepared: record => upgrade(args[0], record) })
  if (command === 'deploy') {
    const { deploy } = await import('./deploy.mjs')
    return deploy(args)
  }
  if (!['build', 'desktop', 'web', 'plugin', 'mac', 'dev', 'verify', 'trace'].includes(command)) throw Error('Unknown olumi command')
  const { build } = await import('./build.mjs')
  return build(command, args)
}
try { await main() } catch (error) {
  console.error(error.message)
  process.exitCode = error.status || 1
}
