import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { join } from 'node:path'

// Hash link text, never the external plugin directory it may point to.
export function digest(root) {
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024)
  function visit(name) {
    const path = join(root, name), stat = fs.lstatSync(path)
    hash.update(JSON.stringify([name, stat.mode, stat.isFile() ? stat.size : null]))
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(path).sort()) visit(join(name, child))
    } else if (stat.isSymbolicLink()) hash.update(JSON.stringify(fs.readlinkSync(path)))
    else if (stat.isFile()) {
      const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
      try {
        for (let n; (n = fs.readSync(fd, buffer));) hash.update(buffer.subarray(0, n))
      } finally { fs.closeSync(fd) }
    } else throw Error('数据目录含未关闭的特殊文件')
  }
  visit('')
  return hash.digest('hex')
}
