import fsp from 'node:fs/promises'
import path from 'node:path'
import { runtimePaths } from '../../src/bootstrap/paths.js'

export interface RenderCacheDiskOptions {
  enabled?: boolean
  max_entries?: number
}

export interface RenderCacheOptions {
  enabled?: boolean
  max_bytes?: number
  ttl_ms?: number
  max_entries?: number
  disk?: boolean | RenderCacheDiskOptions
}

export interface RenderCacheValue {
  images: Buffer[]
  backend: string
  format: string
  width?: number
  height?: number
}

interface StoredRenderCacheValue extends RenderCacheValue {
  expiresAt: number
}

interface DiskRenderCacheValue {
  expiresAt: number
  backend: string
  format: string
  width?: number
  height?: number
  images: string[]
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : fallback
}

function cloneValue(value: RenderCacheValue): RenderCacheValue {
  return {
    backend: value.backend,
    format: value.format,
    width: value.width,
    height: value.height,
    images: value.images.map(buffer => Buffer.from(buffer)),
  }
}

/** 应用层渲染结果缓存：内存 LRU + 可选磁盘持久化。 */
export class RenderCache {
  readonly enabled: boolean
  readonly ttlMs: number
  readonly maxBytes: number
  readonly maxEntries: number
  readonly diskEnabled: boolean
  readonly diskMaxEntries: number
  private memory = new Map<string, StoredRenderCacheValue>()
  private diskReady?: Promise<string | null>
  private diskEntries = new Map<string, number>()
  private diskQueue = Promise.resolve()
  private hits = 0
  private misses = 0

  constructor(options: RenderCacheOptions = {}) {
    this.enabled = options.enabled !== false
    this.ttlMs = positiveInt(options.ttl_ms, 300_000)
    this.maxBytes = positiveInt(options.max_bytes, 64 * 1024 * 1024)
    this.maxEntries = positiveInt(options.max_entries, 50)
    const disk = options.disk
    this.diskEnabled = this.enabled && (typeof disk === 'boolean' ? disk : disk?.enabled === true)
    this.diskMaxEntries = positiveInt(typeof disk === 'object' ? disk?.max_entries : undefined, 200)
  }

  private bytes(value: RenderCacheValue) {
    return value.images.reduce((sum, image) => sum + image.byteLength, 0)
  }

  private memoryBytes() {
    let total = 0
    for (const value of this.memory.values()) total += this.bytes(value)
    return total
  }

  status() {
    return { enabled: this.enabled, entries: this.memory.size, bytes: this.memoryBytes(), maxBytes: this.maxBytes, hits: this.hits, misses: this.misses, disk: this.diskEnabled }
  }

  async get(key: string): Promise<RenderCacheValue | undefined> {
    if (!this.enabled || !key) return undefined
    const now = Date.now()
    const hit = this.memory.get(key)
    if (hit) {
      if (hit.expiresAt > now) {
        this.memory.delete(key)
        this.memory.set(key, hit)
        this.hits += 1
        return cloneValue(hit)
      }
      this.memory.delete(key)
    }
    const dir = await this.diskDir()
    if (dir) {
      const file = path.join(dir, `${key}.json`)
      try {
        const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as DiskRenderCacheValue
        const expiresAt = Number(raw?.expiresAt) || 0
        if (expiresAt > now && Array.isArray(raw.images) && raw.images.length) {
          const value: StoredRenderCacheValue = {
            expiresAt,
            backend: String(raw.backend || 'unknown'),
            format: String(raw.format || 'unknown'),
            width: raw.width === undefined ? undefined : Number(raw.width),
            height: raw.height === undefined ? undefined : Number(raw.height),
            images: raw.images.map(item => Buffer.from(String(item), 'base64')),
          }
          this.storeMemory(key, value)
          this.hits += 1
          return cloneValue(value)
        }
        await this.serializeDisk(async () => {
          if (this.diskEntries.get(file) !== expiresAt) return
          await fsp.rm(file, { force: true })
          this.diskEntries.delete(file)
        })
      } catch {}
    }
    this.misses += 1
    return undefined
  }

  async set(key: string, value: RenderCacheValue): Promise<void> {
    if (!this.enabled || !key) return
    if (!this.diskEnabled && this.bytes(value) > this.maxBytes) {
      this.memory.delete(key)
      return
    }
    const expiresAt = Date.now() + this.ttlMs
    const stored: StoredRenderCacheValue = {
      ...value,
      images: value.images.map(buffer => Buffer.from(buffer)),
      expiresAt,
    }
    this.storeMemory(key, stored)
    const dir = await this.diskDir()
    if (!dir) return
    const payload: DiskRenderCacheValue = {
      expiresAt,
      backend: stored.backend,
      format: stored.format,
      width: stored.width,
      height: stored.height,
      images: stored.images.map(buffer => buffer.toString('base64')),
    }
    const file = path.join(dir, `${key}.json`)
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    try {
      await fsp.writeFile(tmp, JSON.stringify(payload), { mode: 0o600 })
      await this.serializeDisk(async () => {
        await fsp.rename(tmp, file)
        this.diskEntries.delete(file)
        this.diskEntries.set(file, expiresAt)
        await this.trimDisk()
      })
    } catch {
      await fsp.rm(tmp, { force: true }).catch(() => {})
    }
  }

  async clear(options: { disk?: boolean } = {}): Promise<void> {
    this.memory.clear()
    this.hits = 0
    this.misses = 0
    if (!options.disk) return
    const dir = await this.diskDir()
    if (!dir) return
    await this.serializeDisk(async () => {
      const names = await fsp.readdir(dir).catch(() => [] as string[])
      await Promise.all(
        names
          .filter(name => /^[a-f0-9]+\.json$/.test(name))
          .map(name => fsp.rm(path.join(dir, name), { force: true }).catch(() => {})),
      )
      this.diskEntries.clear()
    })
  }

  private storeMemory(key: string, value: StoredRenderCacheValue): void {
    this.memory.delete(key)
    if (this.bytes(value) > this.maxBytes) return
    this.memory.set(key, value)
    const now = Date.now()
    for (const [itemKey, item] of this.memory) {
      if (item.expiresAt <= now) this.memory.delete(itemKey)
    }
    let bytes = this.memoryBytes()
    while (this.memory.size > this.maxEntries || bytes > this.maxBytes) {
      const oldest = this.memory.keys().next().value
      if (oldest === undefined) break
      bytes -= this.bytes(this.memory.get(oldest)!)
      this.memory.delete(oldest)
    }
  }

  private diskDir(): Promise<string | null> {
    if (!this.diskEnabled) return Promise.resolve(null)
    return (this.diskReady ??= (async () => {
      try {
        const dir = path.join(runtimePaths().cache, 'render')
        await fsp.mkdir(dir, { recursive: true })
        await this.pruneDisk(dir)
        return dir
      } catch {
        return null
      }
    })())
  }

  private async pruneDisk(dir: string): Promise<void> {
    const names = await fsp.readdir(dir).catch(() => [] as string[])
    for (const name of names) {
      if (!/^[a-f0-9]+\.json$/.test(name)) continue
      const file = path.join(dir, name)
      try {
        const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as DiskRenderCacheValue
        const expiresAt = Number(raw?.expiresAt) || 0
        if (!expiresAt || expiresAt <= Date.now()) {
          await fsp.rm(file, { force: true })
          continue
        }
        this.diskEntries.set(file, expiresAt)
      } catch {
        await fsp.rm(file, { force: true }).catch(() => {})
      }
    }
    await this.trimDisk()
  }

  private serializeDisk(work: () => Promise<void>) {
    const next = this.diskQueue.then(work)
    this.diskQueue = next.catch(() => {})
    return next
  }

  private async trimDisk() {
    if (this.diskEntries.size <= this.diskMaxEntries) return
    const entries = [...this.diskEntries].sort((a, b) => a[1] - b[1])
    for (const [file] of entries) {
      if (this.diskEntries.size <= this.diskMaxEntries) break
      try {
        await fsp.rm(file, { force: true })
        this.diskEntries.delete(file)
      } catch { /* retry on the next write */ }
    }
  }
}
