// A7: compare model-visible responses from one real preset, not estimated tokens.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const method = 'save() { return "磁盘😀" }'
const target = 'function target(n: number) {\n  return n + 1\n}'
const longFile = '// unrelated before\n'.repeat(2000) + target + '\n' + '// unrelated after\n'.repeat(2000)
const caller = revision => `import { Disk } from "./disk"\n${'// edit\n'.repeat(revision)}new Disk().save()\n`
const files = {
  'disk.ts': `export class Disk {\n  ${method}\n}\n`,
  'memory.ts': 'export class Memory {\n  save() { return "RAM" }\n}\nnew Memory().save()\n',
  'main.ts': caller(0),
  'other.ts': caller(0) + '// new Disk().save()\n"save"\n',
  'long.ts': longFile,
}

// Both routes start with the same position. The text route resolves just this
// fixture's literal imports and constructor calls, not arbitrary TypeScript.
async function textSearch(task, dir, run) {
  if (task === 'long') {
    const { lines } = await run('read', { file_path: `${dir}/long.ts`, offset: 2001, limit: 12 })
    const end = lines.findIndex(row => row.text === '}')
    return [`${dir}/long.ts:${lines[0].number}:${lines[0].text.indexOf('target') + 1}:${lines.slice(0, end + 1).map(row => row.text).join('\n')}`]
  }
  if (task === 'sameName') {
    const { lines } = await run('read', { file_path: `${dir}/main.ts`, offset: 1, limit: 2 })
    const [, receiver, module] = lines[0].text.match(/import \{ (\w+) \} from "\.\/(\w+)"/u)
    assert.equal(lines[1].text, `new ${receiver}().save()`)
    const { paths } = await run('glob', { path: dir, pattern: `${module}.*` })
    assert.equal(paths.length, 1)
    const { matches } = await run('grep', { path: paths[0], pattern: 'save' })
    return matches.map(m => `${m.path}:${m.lineNumber}:${m.line.indexOf('save') + 1}:${m.line.trim()}`)
  }
  const { matches } = await run('grep', { path: dir, pattern: 'save', include: '*.ts' })
  return matches.flatMap(m => {
    const location = `${m.path}:${m.lineNumber}:${m.line.indexOf('save') + 1}`
    if (m.path === `${dir}/disk.ts` && m.line.trimStart().startsWith('save(')) return [`${location}:definition`]
    return m.line.startsWith('new Disk().save(') ? [`${location}:reference`] : []
  })
}

async function codeSearch(task, dir, run) {
  const symbol = task === 'sameName' || task === 'long'
  const position = task === 'long' ? { file_path: `${dir}/long.ts`, line: 2001, column: 10 }
    : task === 'sameName' ? { file_path: `${dir}/main.ts`, line: 2, column: 12 }
      : { file_path: `${dir}/disk.ts`, line: 2, column: 3 }
  const value = symbol ? await run('code_symbol', { ...position, include_body: true })
    : await run('code_references', { ...position, mode: 'references' })
  assert.equal(value.status, 'ok', value.reason)
  return value.results.map(m => `${m.path}:${m.line}:${m.column}:${symbol ? m.body : m.kind}`)
}

async function sample(task, dir, revision, search, call) {
  const expected = task === 'long' ? [`${dir}/long.ts:2001:10:${target}`]
    : task === 'sameName' ? [`${dir}/disk.ts:2:3:${method}`]
      : [`${dir}/disk.ts:2:3:definition`, `${dir}/main.ts:${2 + revision}:12:reference`, `${dir}/other.ts:2:12:reference`]
  const metrics = { rounds: 0, bytes: 0, truncated: 0, grepCandidates: 0 }
  async function run(name, args) {
    const { content, value, isError, meta } = await call(name, args)
    assert.equal(isError, false, `${name}: ${JSON.stringify(content)}`)
    metrics.rounds++
    if (name === 'grep') metrics.grepCandidates += value.matches.length
    const text = content.map(block => {
      assert.equal(block.type, 'text')
      return block.text
    }).join('')
    assert.ok(text.length > 0)
    metrics.bytes += Buffer.byteLength(text)
    // A requested read window is not a byte cap.
    if (value.truncated || meta?.truncated || /Output capped|\(line truncated\)|^Found \d+ of \d+ matches/u.test(text)) metrics.truncated++
    return value
  }
  const start = performance.now()
  const actual = await search(task, dir, run)
  const ms = performance.now() - start
  const missed = expected.filter(hit => !actual.includes(hit))
  const extra = actual.filter((hit, i) => !expected.includes(hit) || actual.indexOf(hit) !== i)
  assert.deepEqual({ missed, extra, truncated: metrics.truncated }, { missed: [], extra: [], truncated: 0 }, `${task} ${search.name} revision ${revision}`)
  if (task === 'long' && search === codeSearch) {
    assert.equal(metrics.rounds, 1)
    assert.ok(metrics.bytes < Buffer.byteLength(longFile))
  }
  return { ms, ...metrics, hits: actual.length, missed: missed.length, extra: extra.length, rssBytes: process.memoryUsage.rss() }
}

async function measure(workspace, task, dir, search, call) {
  const root = join(workspace, dir)
  await mkdir(root)
  await mkdir(join(root, '.git'))
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text)
  const rssBeforeBytes = process.memoryUsage.rss()
  const cold = await sample(task, dir, 0, search, call)
  const warm = []
  for (let i = 1; i <= 5; i++) {
    // The first query establishes the pre-edit answer. Exclude writes from timing.
    const revision = task === 'afterEdit' ? i : 0
    if (revision) await writeFile(join(root, 'main.ts'), caller(revision))
    warm.push(await sample(task, dir, revision, search, call))
  }
  const warmMedian = Object.fromEntries(Object.keys(cold).map(key => [key, warm.map(s => s[key]).sort((a, b) => a - b)[2]]))
  return { rssBeforeBytes, cold, warmMedian }
}

/** Each cold run uses a new project, not a new process or a flushed OS cache. */
export async function compare({ workspace, call }) {
  const versions = { node: process.version }
  for (const name of ['typescript', '@lezer/javascript']) {
    const manifest = new URL(`../.olumi/engine/packages/fs/olumi-search/node_modules/${name}/package.json`, import.meta.url)
    versions[name] = JSON.parse(await readFile(manifest, 'utf8')).version
  }
  const report = { versions, longFileBytes: Buffer.byteLength(longFile), warmRuns: 5, tasks: {} }
  const exits = []
  function observe(worker) {
    if (worker.threadName !== 'olumi-analysis') return
    exits.push(new Promise(resolve => worker.once('exit', code => resolve(code))))
  }
  process.on('worker', observe)
  let timer
  try {
    for (const task of ['sameName', 'long', 'references', 'afterEdit']) {
      const before = exits.length
      const text = await measure(workspace, task, `${task}-text`, textSearch, call)
      assert.equal(exits.length, before, 'text search started an analysis worker')
      const code = await measure(workspace, task, `${task}-code`, codeSearch, call)
      assert.equal(exits.length, before + 1, `${task}: expected one cold worker and warm reuse`)
      report.tasks[task] = { text, code }
    }
    const start = performance.now()
    const rssBeforeBytes = process.memoryUsage.rss()
    const exitCodes = await Promise.race([
      Promise.all(exits),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('analysis worker idle timeout')), 10000) }),
    ])
    report.idle = { workers: exits.length, exitCodes, waitMs: performance.now() - start, rssBeforeBytes, rssAfterBytes: process.memoryUsage.rss() }
    return report
  } finally {
    clearTimeout(timer)
    process.off('worker', observe)
  }
}
