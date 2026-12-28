/** Run with node --import tsx/esm packages/fs/olumi-search/tests/search.perf.ts in the assembled engine. */
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buildGlobCommand, buildGrepCommand, parseGrepMatches, resolveRgPath } from '@deepseek-ai/dsh-tool-fs-search'
import { searchArguments } from '../src/arguments.ts'

async function benchmark() {
  const rg = await resolveRgPath()
  const cwd = mkdtempSync(join(tmpdir(), 'olumi-bench-'))
  let count = 0
  function add(path: string, text = '') {
    const file = join(cwd, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    const time = 1_700_000_000 + count++
    utimesSync(file, time, time)
  }
  try {
    for (let i = 0; i < 1000; i++) {
      for (const dir of ['other', 'outputs/unrelated', 'work/day/other', 'work/day/id/deeper']) {
        add(`${dir}/${i}/data.txt`)
      }
    }
    for (let i = 0; i < 5; i++) {
      add(`work/day/project-id-${i}/TICKET.md`, 'needle')
      add(`outputs/olumi-${i}/a/b/c/d/e/f/hit.ts`, 'needle')
    }
    console.log(process.platform, process.arch, process.version, { files: count })
    for (const args of [buildGlobCommand({ pattern: 'work/*/*id*/TICKET.md' }),
      buildGlobCommand({ pattern: 'outputs/olumi*/**/*' }), buildGrepCommand({ pattern: 'needle', include: '**/*.ts' })]) {
      const argv = [rg, '--no-config', ...args]
      const original: number[] = []
      const enhanced: number[] = []
      for (let i = 0; i <= 7; i++) {
        const results = []
        for (const variant of [i % 2, 1 - i % 2]) {
          const start = performance.now()
          using resources = new DisposableStack()
          const command = variant === 0 ? argv : searchArguments(argv, cwd, resources)
          const result = spawnSync(rg, command.slice(1), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
          const ms = performance.now() - start
          assert.equal(result.status, 0, result.stderr)
          const samples = variant === 0 ? original : enhanced
          if (i > 0) samples.push(ms)
          const hits = args[0] === '--json' ? sortedMatches(result.stdout) : result.stdout.trim().split('\n')
          assert.equal(hits.length, 5)
          results.push(hits)
        }
        assert.deepEqual(results[0], results[1])
      }
      console.log(args[1], 'median ms (original, olumi):', [original, enhanced].map((times) => {
        const median = times.sort((a, b) => a - b)[3]
        assert(median !== undefined)
        return median.toFixed(2)
      }))
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

function sortedMatches(output: string) {
  return parseGrepMatches(output).sort((a, b) => a.path.localeCompare(b.path) || a.lineNumber - b.lineNumber)
}

void benchmark()
