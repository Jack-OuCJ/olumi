/** Keep synchronous parsers and TypeScript off the host event loop. The same
 * entry runs from source and from the product's single bundled plugin file. */
import { parentPort, Worker, workerData } from 'node:worker_threads'
import { empty, format, type Page, type Request } from './answer.ts'
import type { Backend, Files } from './protocol.ts'

const workerName = 'olumi-analysis'

if (parentPort && workerData === workerName) {
  const port = parentPort
  let service: Backend | undefined
  async function analyze({ files, req }: { files: Files; req: Request }) {
    try {
      let answer
      if (req.query) {
        service ??= (await import('./typescript.ts')).createBackend()
        answer = await service.query(files, req.query, new AbortController().signal)
      }
      port.postMessage(await format(req, files, answer))
    } catch {
      port.postMessage(empty('failed', 'Analysis failed. Retry or use grep and read.'))
    }
  }
  port.on('message', (message: { files: Files; req: Request }) => { void analyze(message) })
}

/** An analyzer receives serial requests. Cancellation tears down just this
 * instance; the next caller gets a new one, never a late response. */
export class Analyzer {
  private python?: Backend
  private worker: Worker | undefined
  private closed = false

  async run(files: Files, req: Request, python: boolean, signal: AbortSignal): Promise<Page> {
    signal.throwIfAborted()
    if (python && req.query) {
      this.python ??= (await import('./python.ts')).createBackend()
      signal.throwIfAborted()
      return format(req, files, await this.python.query(files, req.query, signal))
    }
    if (this.closed) throw new Error('Analyzer stopped')
    if (!this.worker) {
      const started = new Worker(new URL(import.meta.url), {
        name: workerName, workerData: workerName, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 512 },
      })
      const forget = () => { if (this.worker === started) this.worker = undefined }
      started.once('error', forget)
      started.once('exit', forget)
      this.worker = started
    }
    const worker = this.worker
    return new Promise<Page>((resolve, reject) => {
      const done = (page?: Page) => {
        signal.removeEventListener('abort', fail)
        worker.off('exit', fail)
        worker.off('error', fail)
        worker.off('message', done)
        if (page) resolve(page)
        else reject(new Error('Analyzer interrupted'))
      }
      const fail = () => { this.closed = true; done() }
      worker.once('message', done)
      worker.once('error', fail)
      worker.once('exit', fail)
      signal.addEventListener('abort', fail, { once: true })
      worker.postMessage({ files, req })
    })
  }

  async dispose() {
    this.closed = true
    await this.worker?.terminate()
    await this.python?.dispose()
  }
}
