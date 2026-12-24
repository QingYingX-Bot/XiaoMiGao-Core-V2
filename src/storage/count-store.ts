import { runtimePaths } from '../../src/bootstrap/paths.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

interface Batch { backend?: string; id: string; created: number; items: Array<[string, number]> }
// Validate every counter before mutation. Retry uses the same ID even if the reply was lost.
const APPLY = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
for i=2,#KEYS do
 local v=redis.call('GET',KEYS[i])
 if v and not string.match(v,'^%-?%d+$') then return redis.error_reply('invalid counter') end
 local n=tonumber(v or '0')+tonumber(ARGV[i-1])
 if math.abs(n)>9007199254740991 then return redis.error_reply('counter range exceeded') end
end
for i=2,#KEYS do redis.call('INCRBY',KEYS[i],ARGV[i-1]) end
redis.call('SET',KEYS[1],'1','EX',604800)
return 1`
export class CountStore {
  private tail: Promise<void> = Promise.resolve()
  constructor(private readonly directory?: string) {}
  get dir() { return this.directory ?? runtimePaths().pending }
  flush(buffer: Map<string, number>, client: any): Promise<void> {
    const work = this.tail.catch(() => {}).then(async () => {
      if (!client) { if (buffer.size) throw new Error('Count storage unavailable'); return }
      const backend = client.storageIdentity || (client.constructor?.name === 'MemoryRedis' ? 'memory' : 'persistent')
      if (!buffer.size && !(await fs.stat(this.dir).catch(() => null))) return
      await fs.mkdir(this.dir, { recursive: true })
      if (buffer.size) {
        for (const value of buffer.values()) if (!Number.isSafeInteger(value)) throw new Error('Invalid count delta')
        const batch: Batch = { backend, id: randomUUID(), created: Date.now(), items: [...buffer] }
        const file = path.join(this.dir, batch.id + '.json')
        const handle = await fs.open(file + '.tmp', 'wx')
        try { await handle.writeFile(JSON.stringify(batch)); await handle.sync() } finally { await handle.close() }
        await fs.rename(file + '.tmp', file)
        for (const [key, count] of batch.items) {
          const rest = (buffer.get(key) ?? 0) - count
          if (rest) buffer.set(key, rest); else buffer.delete(key)
        }
        if (process.platform !== 'win32') {
          const directory = await fs.open(this.dir, 'r')
          try { await directory.sync() } finally { await directory.close() }
        }
      }
      for (const file of (await fs.readdir(this.dir)).filter(f => f.endsWith('.json')).sort()) {
        const batch: Batch = JSON.parse(await fs.readFile(path.join(this.dir, file), 'utf8'))
        if (!batch || typeof batch.id !== 'string' || file !== batch.id + '.json' || !Number.isFinite(batch.created) || !Array.isArray(batch.items) || batch.items.some(i => !Array.isArray(i) || i.length !== 2 || typeof i[0] !== 'string' || !Number.isSafeInteger(i[1]))) throw new Error(`Invalid count journal: ${file}`)
        if ((batch.backend ?? 'persistent') !== backend) throw new Error(`Count batch backend mismatch: ${batch.id}`)
        if (Date.now() - batch.created > 6 * 86400000) throw new Error(`Count batch requires reconciliation: ${batch.id}`)
        if (typeof client.applyCountBatch === 'function') await client.applyCountBatch(batch.id, batch.items)
        else if (typeof client.eval === 'function') await client.eval(APPLY, {
          keys: [`Xmg:count:batch:${batch.id}`, ...batch.items.map(i => i[0])],
          arguments: batch.items.map(i => String(i[1])),
        })
        else throw new Error('Count storage lacks idempotent batch support')
        await fs.unlink(path.join(this.dir, file))
      }
    })
    this.tail = work
    return work
  }
  async pending() {
    return (await fs.readdir(this.dir).catch(() => [])).filter(f => f.endsWith('.json')).length
  }
}
