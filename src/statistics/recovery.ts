import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

// A separate emergency inbox, never mixed with legacy Redis journals.
export class Recovery {
  root: string
  count: number
  constructor(dir: any) {
    this.root = path.join(dir, 'recovery')
    this.count = 0
  }
  async check() {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 })
    if ((await fs.lstat(this.root)).isSymbolicLink()) throw Error('Unsafe statistics inbox')
  }
  private queue: Array<{ record: string, resolve: (file: string) => void, reject: (err: unknown) => void }> = []
  private flushing = false
  private unconfirmed = new Map<string, { left: number; failed: boolean }>()

  // Keep a failed batch on disk, but release its tracking after the last reply.
  retain(file: string) {
    const batch = this.unconfirmed.get(file)
    if (!batch) return
    batch.failed = true
    if (--batch.left === 0) this.unconfirmed.delete(file)
  }
  private lastStamp = 0

  // Coalesce bursts without a timer. Only release callers after the complete
  // journal has been flushed and renamed. SQLite still owns the final commit.
  save(op: string, data: any): Promise<string> {
    return new Promise((resolve, reject) => {
      this.queue.push({ record: JSON.stringify({ op, data }), resolve, reject })
      if (!this.flushing) {
        this.flushing = true
        queueMicrotask(() => void this.flush())
      }
    })
  }

  private async flush() {
    while (this.queue.length) {
      const batch = this.queue.splice(0, 64)
      try {
        await this.check()
        this.lastStamp = Math.max(Date.now(), this.lastStamp + 1)
        const file = path.join(this.root, this.lastStamp + '-' + randomUUID())
        const payload = batch.length === 1 ? batch[0].record : '[' + batch.map(item => item.record).join(',') + ']'
        await fs.writeFile(file + '.tmp', payload, { mode: 0o600, flag: 'wx', flush: true })
        await fs.rename(file + '.tmp', file + '.json')
        this.count += batch.length
        this.unconfirmed.set(file + '.json', { left: batch.length, failed: false })
        for (const item of batch) item.resolve(file + '.json')
      } catch (error) {
        for (const item of batch) item.reject(error)
      }
    }
    this.flushing = false
  }

  async acknowledge(file: string) {
    const batch = this.unconfirmed.get(file)
    if (!batch) return
    if (--batch.left === 0) {
      this.unconfirmed.delete(file)
      if (!batch.failed) await fs.unlink(file)
    }
    this.count--
  }

  async recover(call: any) {
    await this.check()
    for (const name of (await fs.readdir(this.root)).sort()) {
      if (!/^\d+-[a-f0-9-]+\.(json|tmp)$/.test(name)) continue
      const file = path.join(this.root, name)
      if (!(await fs.lstat(file)).isFile()) throw Error('Invalid statistics journal')
      try {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
        const records = Array.isArray(parsed) ? parsed : [parsed]
        let failed = 0
        for (const [index, record] of records.entries()) {
          try {
            const { op, data } = record
            if (!['capture', 'delivery', 'process', 'media'].includes(op)) throw Error('Invalid operation')
            data.request ??= 'recovery-' + name + (index ? '-' + index : '')
            await call(op, data)
          } catch {
            failed++
          }
        }
        if (failed) this.count += failed
        else await fs.unlink(file)
      } catch {
        this.count++
      }
    }
  }
}
