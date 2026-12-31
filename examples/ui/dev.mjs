import { execFileSync } from 'node:child_process'
import { copyFileSync, globSync, mkdtempDisposableSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import example from './package.json' with { type: 'json' }

const root = resolve(import.meta.dirname, '../..')
const engine = join(root, '.olumi/engine')

export function preparePatch(directory, button) {
  const dir = realpathSync(directory)
  const picker = readFileSync(join(engine, 'apps/web/tests/pin-browse-picker.overlay.yml'), 'utf8')
  const host = join(dir, 'index.js')
  copyFileSync(join(import.meta.dirname, 'package.json'), join(dir, 'package.json'))
  copyFileSync(join(import.meta.dirname, 'index.js'), host)
  copyFileSync(join(import.meta.dirname, button ? 'button.js' : 'client.js'), join(dir, 'client.js'))
  const patch = join(dir, 'playground.overlay.yml')
  const row = { id: 'olumi-playground', name: pathToFileURL(host).href }
  writeFileSync(patch, `${picker}\n- insert:\n    - ${JSON.stringify(row)}\n`)
  return patch
}

export function preflight(packages, version) {
  const ui = '@deepseek-ai/dsh-client-olumi-ui'
  const graph = new Map(packages.map(pkg => [pkg.name, pkg]))
  graph.set(example.name, example)
  const visited = new Set()
  function visit(id, path) {
    if (path.includes(id)) throw Error(`循环依赖：${[...path, id].join(' → ')}`)
    if (visited.has(id)) return
    const pkg = graph.get(id)
    const entry = pkg?.exports?.['./client']
    const target = typeof entry === 'string' ? entry : entry?.default
    if (typeof target !== 'string' || !target || pkg.dsh?.client?.platform !== 'web') {
      throw Error(`缺少 ${id}/client，请先组装支持 olumi UI 的版本`)
    }
    for (const dep of pkg.dsh.client.external ?? []) visit(dep.replace(/\/client$/, ''), [...path, id])
    visited.add(id)
  }
  if (!example.dsh.client.external.includes(ui)) throw Error(`缺少 external 声明：${ui}`)
  visit(example.name, [])
  const provider = graph.get(ui)
  if (version !== example.engines.dsh || provider.version !== version) {
    throw Error(`版本不兼容：示例要求 DSH 和 olumi UI ${example.engines.dsh}，当前为 ${version} 和 ${provider.version}`)
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length > 1 || args.length && args[0] !== '--button') {
    throw Error('用法：node examples/ui/dev.mjs [--button]')
  }
  const packages = globSync('packages/*/*/package.json', { cwd: engine })
    .map(path => JSON.parse(readFileSync(join(engine, path))))
  preflight(packages, JSON.parse(readFileSync(join(root, 'engine/engine.lock.json'))).version)
  using temp = mkdtempDisposableSync(join(tmpdir(), 'olumi-playground-'))
  const patch = preparePatch(temp.path, args[0] === '--button')
  execFileSync('pnpm', ['run', 'dev', '--patch', patch], { cwd: root, stdio: 'inherit' })
}
