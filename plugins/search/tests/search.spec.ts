/** Compare the shipped search commands against the packaged ripgrep on one real tree. */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buildGlobCommand, buildGrepCommand, resolveRgPath } from '@deepseek-ai/dsh-tool-fs-search'
import { expect, it } from 'vitest'
import { searchArguments } from '../src/arguments.ts'

function tree(files: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), 'olumi-search-'))
  for (const file of files) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), 'needle\n')
  }
  return { cwd, [Symbol.dispose]() { rmSync(cwd, { recursive: true, force: true }) } }
}

async function command(args: string[]) {
  return [await resolveRgPath(), '--no-config', ...args]
}

function run(cwd: string, argv: readonly string[]) {
  const result = spawnSync(argv[0]!, ['--debug', ...argv.slice(1)], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  expect([0, 1], result.stderr).toContain(result.status)
  return { output: result.stdout.replaceAll('\\', '/'), trace: result.stderr.replaceAll('\\', '/') }
}

it('prunes siblings before walking them and only bounds fixed depth', async () => {
  using resources = new DisposableStack()
  using root = tree(['work/day/testid/TICKET.md', 'work/day/testid/extra/deep/TICKET.md', 'other/nest/TICKET.md',
    'outputs/other/nest/TICKET.md', 'outputs/olumi/a/b/c/d/TICKET.md', 'outputs/olumi-kit/direct.md'])
  symlinkSync(join(root.cwd, 'other'), join(root.cwd, 'outputs/olumi-link'), 'dir')
  for (const pattern of ['work/*/*id*/TICKET.md', 'outputs/olumi*/**/*']) {
    const argv = await command(buildGlobCommand({ pattern }))
    const before = run(root.cwd, argv)
    const after = run(root.cwd, searchArguments(argv, root.cwd, resources))
    expect(before.trace).toContain('other/nest/TICKET.md')
    expect(after.trace).not.toContain('other/nest/TICKET.md')
    expect(after.trace).not.toContain('extra/deep/TICKET.md')
    expect(after.output).toEqual(before.output)
    expect(after.output).toContain(pattern.startsWith('work') ? 'testid/TICKET.md' : 'a/b/c/d/TICKET.md')
  }
  for (const pattern of ['TICKET.md', '**/*.md', 'outputs/{olumi,other}/**/*', '/other/*', 'a/../other/*', '!other/*']) {
    const argv = await command(buildGlobCommand({ pattern }))
    expect(searchArguments(argv, root.cwd, resources)).toEqual(argv)
  }
  const explicit = await command(buildGlobCommand({ pattern: 'outputs/olumi*/**/*', path: 'outputs' }))
  expect(searchArguments(explicit, root.cwd, resources)).toEqual(explicit)
  writeFileSync(join(root.cwd, '.dshignore'), 'other/\n!other/\n')
  const query = await command(buildGlobCommand({ pattern: 'outputs/olumi*/**/*' }))
  const restored = run(root.cwd, searchArguments(query, root.cwd, resources))
  expect(restored.trace).not.toContain('other/nest/TICKET.md')
  expect(restored.output).toEqual(run(root.cwd, query).output)
})

it('restores literal names and whole subtrees only within the original filter', async () => {
  using resources = new DisposableStack()
  using root = tree(['我的文件.ts', 'keep file.ts', 'src/nested/code.ts', 'src/keep.ts', 'src/nested/code.js', 'skip.ts'])
  const file = join(root.cwd, '.dshignore')
  writeFileSync(file, '*.ts\n!我的文件.ts\n!keep file.ts\n!src/**\n')
  for (const args of [buildGlobCommand({ pattern: '**/*.ts' }), buildGrepCommand({ pattern: 'needle', include: '**/*.ts' })]) {
    const { output } = run(root.cwd, searchArguments(await command(args), root.cwd, resources))
    for (const path of ['我的文件.ts', 'keep file.ts', 'src/nested/code.ts', 'src/keep.ts']) expect(output).toContain(path)
    expect(output).not.toMatch(/code\.js|skip\.ts/u)
  }
  const subtree = await command(buildGlobCommand({ pattern: 'src/**/*.ts' }))
  expect(run(root.cwd, searchArguments(subtree, root.cwd, resources)).output).toContain('src/nested/code.ts')
  writeFileSync(file, '*.ts\n!keep.ts\n')
  for (const pattern of ['src/*.ts', 'src/**/*.ts', '*/keep.ts']) {
    const argv = await command(buildGlobCommand({ pattern, path: root.cwd }))
    expect(run(root.cwd, searchArguments(argv, root.cwd, resources)).output).toBe(run(root.cwd, argv).output)
  }
  for (const [rules, pattern, path] of [
    ['*.ts\n!keep.ts', '**/src/*.ts', root.cwd],
    ['*.ts\n!**/keep.ts', '**/src/*.ts', root.cwd],
    ['*.ts\n!/src/keep.ts', '**/src/*.ts', root.cwd],
    ['src/\n!src*/', 'src/*.ts', undefined],
    ['src/\n!/src*/', 'src/*.ts', undefined],
    ['src/\n!**/src*/', 'src/*.ts', undefined],
    ['src/**\n!/src/nest*/\n!/src/nest*/**', 'src/nested/*.ts', undefined],
  ] as const) {
    writeFileSync(file, rules)
    const options = path ? { path } : {}
    for (const args of [buildGlobCommand({ pattern, ...options }), buildGrepCommand({ pattern: 'needle', include: pattern, ...options })]) {
      const argv = await command(args)
      const expected = pattern.includes('nested') ? 'src/nested/code.ts' : 'src/keep.ts'
      expect(run(root.cwd, argv).output).toContain(expected)
      expect(run(root.cwd, searchArguments(argv, root.cwd, resources)).output).toContain(expected)
    }
  }
})

it('applies ordered rules before descent, without widening the requested file set', async () => {
  using resources = new DisposableStack()
  using root = tree(['cache/nest/probe.ts', 'src/cache/nest/probe.ts', 'src/keep.ts', 'src/bad.ts', 'src/keep.js',
    'root.ts', 'src/root.ts', 'single.ts', 'src/single.ts', 'note.txt', 'src/again.ts', '.git/keep.ts'])
  const rules = '# comment\n\ncache/\n*.ts\n!keep.ts\n!keep.js\n!root.ts\n/root.ts\n!single.ts\nsingle.ts\n!again.ts\nagain.ts\n--pre=bad\n'
  writeFileSync(join(root.cwd, '.dshignore'), rules)
  for (const pattern of ['*', '**/*', '**/*.ts', 'src/*.ts', 'src/**/*.{ts,tsx}']) {
    for (const args of [buildGlobCommand({ pattern }), buildGrepCommand({ pattern: 'needle', include: pattern })]) {
      const argv = searchArguments(await command(args), root.cwd, resources)
      expect(argv).not.toContain('--pre=bad')
      const { output, trace } = run(root.cwd, argv)
      expect(trace).not.toContain('cache/nest/probe.ts')
      expect(output).toContain('src/keep.ts')
      expect(output).toContain('src/root.ts')
      expect(output).not.toMatch(/bad\.ts|single\.ts|again\.ts|probe\.ts|(?:^|\n|")root\.ts/u)
      if (pattern.includes('ts')) expect(output).not.toMatch(/keep\.js|note\.txt/u)
      if (args[0] === '--files') expect(output).not.toContain('.git/')
    }
  }
  const plain = run(root.cwd, searchArguments(await command(buildGrepCommand({ pattern: 'needle' })), root.cwd, resources))
  expect(plain.output).toContain('src/keep.ts')
  expect(plain.output).not.toMatch(/bad\.ts|probe\.ts/u)
})

it('never matches ancestors of an absolute workspace with recursive rules or exceptions', async () => {
  using root = tree(['build/repo/visible.ts', 'build/repo/build/ignored.ts'])
  const cwd = join(root.cwd, 'build/repo')
  for (const [rules, keep, omit] of [
    ['**/build/**', 'visible.ts', 'ignored.ts'],
    ['*.ts\n!**/build/**', 'ignored.ts', 'visible.ts'],
  ] as const) {
    writeFileSync(join(cwd, '.dshignore'), rules)
    for (const path of ['.', cwd]) {
      for (const args of [buildGlobCommand({ pattern: '**/*.ts', path }), buildGrepCommand({ pattern: 'needle', include: '**/*.ts', path }),
        buildGrepCommand({ pattern: 'needle', path })]) {
        using resources = new DisposableStack()
        const { output } = run(cwd, searchArguments(await command(args), cwd, resources))
        expect(output).toContain(keep)
        expect(output).not.toContain(omit)
      }
    }
  }
})

it('reads the current workspace on each call and honors target paths and root anchors', async () => {
  using resources = new DisposableStack()
  using root = tree(['a/x.ts', 'nested/a/x.ts', 'file.ts', 'nested/file.ts'])
  using other = tree(['a/x.ts'])
  const file = join(root.cwd, '.dshignore')
  const argv = await command(buildGlobCommand({ pattern: '*' }))
  writeFileSync(file, '/a/\n/file.ts\n')
  for (const path of ['.', root.cwd, 'a', join(root.cwd, 'a')]) {
    const explicit = await command(buildGlobCommand({ pattern: '*', path }))
    const { output } = run(root.cwd, searchArguments(explicit, root.cwd, resources))
    const relative = output.replaceAll(`${root.cwd}/`, '').replaceAll('./', '')
    expect(relative.split('\n')).not.toContain('a/x.ts')
    expect(relative.split('\n')).not.toContain('file.ts')
    if (path === '.' || path === root.cwd) expect(relative).toContain('nested/a/x.ts')
  }
  expect(run(other.cwd, searchArguments(argv, other.cwd, resources)).output).toContain('a/x.ts')
  writeFileSync(file, '/a/\n*.ts\n!x.ts\n')
  const grep = await command(buildGrepCommand({ pattern: 'needle', path: root.cwd }))
  const absolute = run(root.cwd, searchArguments(grep, root.cwd, resources))
  expect(absolute.output).not.toContain(`${root.cwd}/a/x.ts`)
  expect(absolute.output).toContain(`${root.cwd}/nested/a/x.ts`)
  writeFileSync(file, 'nested/\n')
  expect(run(root.cwd, searchArguments(argv, root.cwd, resources)).output).toContain('a/x.ts')
  expect(run(root.cwd, searchArguments(argv, root.cwd, resources)).output).not.toContain('nested/')
  writeFileSync(file, 'nested/\n!nested/\n*.ts\n!/nested/a/x.ts\n')
  for (const pattern of ['nested/**/*.ts', 'nested/a/x.*', '**/*.ts']) {
    const explicit = await command(buildGlobCommand({ pattern, path: 'nested' }))
    expect(run(root.cwd, searchArguments(explicit, root.cwd, resources)).output.trim()).toBe('nested/a/x.ts')
  }
  for (const args of [buildGlobCommand({ pattern: '*', path: 'file.ts' }), buildGrepCommand({ pattern: 'needle', path: 'file.ts' })]) {
    expect(run(root.cwd, searchArguments(await command(args), root.cwd, resources)).output).toContain('file.ts')
  }
  unlinkSync(file)
  expect(searchArguments(argv, root.cwd, resources)).toEqual(argv)
  symlinkSync(join(root.cwd, 'file.ts'), file)
  expect(searchArguments(argv, root.cwd, resources)).toEqual(argv)
})
