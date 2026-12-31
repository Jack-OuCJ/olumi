import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, globSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import manifest from './ui-assets.json' with { type: 'json' }

const characters = ['claudegirl', 'knitgirl']
const sha256 = data => createHash('sha256').update(data).digest('hex')
// DSH's immutable asset URLs use SHA-1 revisions; authorization uses the full SHA-256.
const revision = bytes => createHash('sha1').update(bytes).digest('hex').slice(0, 12)

function checkDirectory(path) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory() || realpathSync(path) !== path) {
    throw Error('Missing or redirected mascot directory')
  }
}

function readSheet(path) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== path) throw Error('Unexpected mascot link or special file')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || file.nlink !== 1 || file.ino !== stat.ino || file.dev !== stat.dev || file.size > 4 * 1024 * 1024) {
      throw Error('Changed or oversized mascot sheet')
    }
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

// The optional stage lives in the disposable build profile, never in a source tree.
export function uiAssets(root, directory, stage) {
  if (directory === undefined) return { id: 'none', files: {} }
  const key = path => resolve(path).normalize('NFC').toLowerCase() + sep
  if (!isAbsolute(directory) || key(directory).startsWith(key(root))) throw Error('Expected an absolute external mascot directory')
  if (stage && key(stage).startsWith(key(root))) throw Error('Expected an external temporary mascot directory')
  directory = directory.replace(/[\\/]+$/, '')
  checkDirectory(directory)
  if (Object.keys(manifest.sha256).length !== 52) throw Error('Invalid mascot manifest')
  if (stage) mkdirSync(stage, { mode: 0o700 })
  const files = {}
  for (const character of characters) {
    const names = Object.keys(manifest.sha256).filter(name => name.startsWith(`${character}/`))
    if (names.length !== 26) throw Error(`Invalid mascot manifest: ${character}`)
    const dir = join(directory, character)
    checkDirectory(dir)
    if (!isDeepStrictEqual(readdirSync(dir).sort().map(file => `${character}/${file}`), names.sort())) {
      throw Error(`Unexpected mascot file set: ${character}`)
    }
    if (stage) mkdirSync(join(stage, 'mascot', character), { recursive: true })
    for (const name of names) {
      if (!/^[a-z]+\/[a-z-]+\.png$/.test(name)) throw Error(`Invalid mascot path: ${name}`)
      const bytes = readSheet(join(directory, name))
      const hash = sha256(bytes)
      if (hash !== manifest.sha256[name]) throw Error(`Mascot SHA-256 mismatch: ${name}`)
      const file = `mascot/${name.slice(0, -4)}-${revision(bytes)}.png`
      files[file] = hash
      if (stage) writeFileSync(join(stage, file), bytes, { flag: 'wx' })
    }
  }
  return { id: sha256(JSON.stringify(files)), files }
}

function verifyTree(files, children, read, prefix = '') {
  const names = Object.keys(files).filter(name => name.startsWith(prefix))
  const expected = [...new Set(names.map(name => name.slice(prefix.length).split('/')[0]))].sort()
  if (!isDeepStrictEqual(children(prefix).sort(), expected)) throw Error(`Unexpected mascot output: assets/${prefix}`)
  for (const child of expected) {
    const path = prefix + child
    if (!Object.hasOwn(files, path)) verifyTree(files, children, read, `${path}/`)
    else if (sha256(read(path)) !== files[path]) throw Error(`Changed UI asset output: ${path}`)
  }
}

export function verifyUiAssets(engine, pack, mac) {
  const lib = join(engine, 'packages/client/olumi-ui/lib')
  checkDirectory(lib)
  const mark = readSheet(join(lib, '../src/client/assets/olumi.svg'))
  const files = { ...pack.files, [`olumi-${revision(mark)}.svg`]: sha256(mark) }
  verifyTree(files, prefix => {
    const path = resolve(lib, 'assets', prefix)
    checkDirectory(path)
    return readdirSync(path)
  }, path => readSheet(join(lib, 'assets', path)))
  if (!mac) return

  const desktop = createRequire(join(engine, 'apps/desktop/package.json'))
  const asar = createRequire(desktop.resolve('app-builder-lib/package.json'))('@electron/asar')
  const archive = join(engine, mac.path, 'Contents/Resources/app.asar')
  const installed = 'dsh/node_modules/@deepseek-ai/dsh-client-olumi-ui/lib'
  // Inspect the delivered ASAR, not a materialized runtime or a previous package archive.
  try {
    const licenses = globSync('presentation/packages/client/src/features/*/LICENSE-*', { cwd: join(lib, '..') })
    if (licenses.length !== 8) throw Error('Incomplete UI third-party license inventory')
    const required = ['NOTICE.md', 'THIRD_PARTY_NOTICES.md', ...licenses, 'skills/olumi-diagram/SKILL.md',
      'lib/client.js', 'lib/client.home.js', 'lib/client.entry.js', 'lib/client.mascot.js', 'lib/client.chunk-modules.js']
    for (const file of required) {
      const packaged = asar.extractFile(archive, `dsh/node_modules/@deepseek-ai/dsh-client-olumi-ui/${file}`, false)
      if (!packaged.equals(readFileSync(join(lib, '..', file)))) throw Error(`Stale packaged UI file: ${file}`)
    }
    verifyTree(files, prefix => {
      const dir = asar.statFile(archive, `${installed}/assets${prefix ? `/${prefix.slice(0, -1)}` : ''}`, false)
      return Object.keys(dir.files)
    }, path => asar.extractFile(archive, `${installed}/assets/${path}`, false))
  } finally {
    asar.uncache(archive)
  }
}
