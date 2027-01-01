import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { home, pin } from './release-keychain.mjs'

export const receiptDigest = bytes => createHash('sha256').update(bytes).digest('hex')
const directory = join(home, '.olumi-releases')
const uid = process.getuid?.()

export function releaseLocation(checkout, create = false) {
  checkout = resolve(checkout)
  if (realpathSync(checkout) !== checkout || (directory + sep).startsWith(checkout + sep) ||
      (checkout + sep).startsWith(directory + sep)) throw Error('Invalid release checkout')
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 })
  const stat = lstatSync(directory)
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700 || realpathSync(directory) !== directory) {
    throw Error('Unsafe release directory')
  }
  const account = receiptDigest(checkout)
  return { account, file: join(directory, `${account}.json`) }
}

// Pin both bytes and file identity. A copied record, including an older valid
// release for the same commit, cannot replace the currently authorized input.
export function readReleaseFile(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd, { bigint: true })
    if (!stat.isFile() || stat.uid !== BigInt(uid) || stat.nlink !== 1n || (stat.mode & 0o777n) !== 0o600n ||
        stat.size > 4096n || realpathSync(file) !== file) throw Error('Unsafe release record')
    const bytes = readFileSync(fd, 'utf8')
    return { bytes, fingerprint: receiptDigest(`${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${bytes}`) }
  } finally { closeSync(fd) }
}

export function trustedRelease(checkout) {
  try {
    const { account, file } = releaseLocation(checkout)
    const { bytes, fingerprint } = readReleaseFile(file)
    if (pin(account) !== fingerprint) throw Error('Release pin mismatch')
    const release = JSON.parse(bytes)
    if (release.checkout !== account || release.arch !== process.arch || release.format !== 1 ||
        ![release.product, release.tree, release.commit].every(id => /^[a-f0-9]{40}$/.test(id)) ||
        ![release.receipt, release.package].every(id => /^[a-f0-9]{64}$/.test(id))) throw Error('Invalid release')
    return release
  } catch (cause) {
    throw Error('Missing or invalid trusted release; stop and verify the official build', { cause })
  }
}
