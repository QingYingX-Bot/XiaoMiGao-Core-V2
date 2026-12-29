import { readFile, mkdir, statfs, writeFile, lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { hash, mediaType } from './parser.js'

async function size(root: any) {
  let total = 0
  for (const f of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (f.isSymbolicLink()) throw Error('Unsafe media path')
    if (f.isFile()) total += (await lstat(path.join(f.parentPath, f.name))).size
  }
  return total
}
export class Media {
  config: any
  record: any
  root: string
  queue: any[]
  tasks: Set<any>
  active: Map<any, { id: any; index: any; marked: boolean }>
  controller: AbortController
  closing?: Promise<void>
  initial?: Promise<number>
  used?: number

  constructor(dir: any, config: any, record: any) {
    this.config = config
    this.record = record
    this.root = path.join(dir, 'media')
    this.queue = []
    this.tasks = new Set()
    this.active = new Map()
    this.controller = new AbortController()
  }
  enqueue(id: any, attachments: any, offset: any = 0) {
    const cfg = this.config
    if (this.closing || cfg.mode === 'metadata' || !Array.isArray(attachments)) return
    attachments.forEach((a, index) => {
      index += offset
      if (!a?.url || (cfg.mode !== 'full' && !cfg.types.includes(mediaType(a)))) return
      if (this.queue.length >= 128) {
        void this.record({ id, index, status: 'overflow' })
        return
      }
      this.queue.push({ id, index, url: a.url })
    })
    this.start()
  }
  start() {
    if (this.closing) return
    while (this.tasks.size < this.config.concurrency && this.queue.length) {
      const { id, index, url } = this.queue.shift()
      const item = { id, index, marked: false }
      const mark = (result: any) => {
        if (item.marked) return Promise.resolve()
        item.marked = true
        return this.record({ id, index, ...result })
      }
      const task = this.download(url)
        .catch(async () => {
          if (this.closing || this.controller.signal.aborted) return { status: 'interrupted' }
          try {
            return await this.download(url)
          } catch (err) {
            const e = err as any
            const status =
              e.name === 'TimeoutError'
                ? 'timeout'
                : e.code === 'ERR_INVALID_URL'
                  ? 'invalid_url'
                  : e.mediaStatus || (e.code ? 'storage_error' : 'network_error')
            return { status: this.closing || this.controller.signal.aborted ? 'interrupted' : status }
          }
        })
        .then(mark)
        .finally(() => {
          this.tasks.delete(task)
          this.active.delete(task)
          this.start()
        })
      this.tasks.add(task)
      this.active.set(task, item)
    }
  }
  async download(input: any) {
    if (this.controller.signal.aborted) throw Object.assign(Error('Interrupted'), { mediaStatus: 'interrupted' })
    const cfg = this.config,
      url = new URL('https://' + input.replace(/^(?:https?:)?\/\//i, ''))
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !cfg.hosts.includes(url.hostname)
    )
      throw Object.assign(Error('Unexpected host'), { mediaStatus: 'blocked_host' })
    const mb = 1048576,
      max = cfg.max_file_mb * mb
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    if ((await lstat(this.root)).isSymbolicLink())
      throw Object.assign(Error('Invalid media root'), { mediaStatus: 'storage_error' })
    this.initial ??= size(this.root)
    const base = await this.initial
    this.used ??= base
    const disk = await statfs(this.root)
    if (disk.bavail * disk.bsize < (cfg.min_free_mb + cfg.concurrency * cfg.max_file_mb) * mb)
      return { status: 'disk_limit' }
    const res = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(12000)]),
    })
    if (!res.ok || Number(res.headers.get('content-length')) > max) {
      await res.body?.cancel()
      if (res.ok) return { status: 'oversized' }
      if (res.status === 429 || res.status >= 500)
        throw Object.assign(Error('Unavailable'), { mediaStatus: 'http_' + res.status })
      return { status: 'http_' + res.status }
    }
    if (!res.body) return { status: 'empty' }
    const chunks = []
    let length = 0
    for await (const chunk of res.body) {
      length += chunk.length
      if (length > max) return { status: 'oversized' }
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks),
      digest = hash(bytes)
    if (!length) return { status: 'empty' }
    if (this.used + length > cfg.max_total_mb * mb) return { status: 'quota' }
    this.used += length
    try {
      await writeFile(path.join(this.root, digest), bytes, { flag: 'wx', mode: 0o600 })
    } catch (err) {
      this.used -= length
      if ((err as any).code !== 'EEXIST') throw err
      const dest = path.join(this.root, digest)
      if (!(await lstat(dest)).isFile() || hash(await readFile(dest)) !== digest)
        throw Error('Media hash mismatch')
    }
    return { path: 'media/' + digest, hash: digest, status: 'saved' }
  }
  close(waitMs = 250) {
    if (this.closing) return this.closing
    this.closing = (async () => {
      const pending: Promise<unknown>[] = []
      const markInterrupted = (item: { id: any; index: any; marked: boolean }) => {
        if (item.marked) return
        item.marked = true
        pending.push(Promise.resolve().then(() => this.record({ id: item.id, index: item.index, status: 'interrupted' })).catch(() => {}))
      }
      for (const { id, index } of this.queue.splice(0)) {
        pending.push(Promise.resolve().then(() => this.record({ id, index, status: 'interrupted' })).catch(() => {}))
      }
      this.controller.abort()
      if (this.tasks.size && waitMs > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            Promise.allSettled([...this.tasks]),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, waitMs)
            }),
          ])
        } finally {
          if (timer) clearTimeout(timer)
        }
      }
      for (const item of this.active.values()) markInterrupted(item)
      this.active.clear()
      this.tasks.clear()
      await Promise.allSettled(pending)
    })()
    return this.closing
  }
}
