import fs from 'node:fs/promises'
import path from 'node:path'
function encode(value: any): any {
  if (value instanceof Map) return { map_array: [...value].map(([k, v]) => [k, encode(v)]) }
  return value
}
function decode(value: any): any {
  if (value && Array.isArray(value.map_array)) return new Map(value.map_array.map(([k, v]: any) => [k, decode(v)]))
  return value
}
export class LevelStorage {
  /** 带磁盘持久化的 Map（插件数据存储） */
  makeMap(parent: any, parentKey: string, map: Map<any, any>) {
    const wrap = (current: Map<any, any>, attached: () => boolean) => {
      const check = () => { if (!attached()) throw new Error('Detached Map reference') }
      for (const [key, value] of current) if (value instanceof Map) wrap(value, () => attached() && current.get(key) === value)
      Object.defineProperty(current, 'set', { configurable: true, value: (key: any, value: any) => parent.trackWrite(async () => {
        check()
        const had = current.has(key), old = current.get(key)
        Map.prototype.set.call(current, key, value)
        try { await parent.db.put(parentKey, encode(map)) }
        catch (error) { if (had) Map.prototype.set.call(current, key, old); else Map.prototype.delete.call(current, key); throw error }
        if (value instanceof Map) wrap(value, () => attached() && current.get(key) === value)
        return current
      }) })
      Object.defineProperty(current, 'delete', { configurable: true, value: (key: any) => parent.trackWrite(async () => {
        check()
        if (!current.has(key)) return false
        const old = current.get(key)
        Map.prototype.delete.call(current, key)
        try { await parent.db.put(parentKey, encode(map)) }
        catch (error) { Map.prototype.set.call(current, key, old); throw error }
        return true
      }) })
      Object.defineProperty(current, 'clear', { configurable: true, value: () => parent.trackWrite(async () => {
        check()
        const old = [...current]
        Map.prototype.clear.call(current)
        try { await parent.db.put(parentKey, encode(map)) }
        catch (error) { for (const [k,v] of old) Map.prototype.set.call(current,k,v); throw error }
      }) })
      return current
    }
    return wrap(map, () => parent.get(parentKey) === map)
  }

  async setMap(map: any, set: any, key: string, value: any) {
    await map.db.put(key, encode(value))
    set(key, value instanceof Map ? this.makeMap(map, key, value) : value)
    return map
  }

  async delMap(map: any, del: any, key: string) {
    if (!map.has(key)) return false
    await map.db.del(key)
    return del(key)
  }

  async importMap(dir: string, map: Map<any, any>) {
    const readTree = async (directory: string): Promise<Map<string, any>> => {
      const values = new Map<string, any>()
      for (const name of await fs.readdir(directory)) {
        const file = path.join(directory, name)
        values.set(name, (await fs.stat(file)).isDirectory()
          ? await readTree(file) : JSON.parse(await fs.readFile(file, 'utf8')))
      }
      return values
    }
    const values = await readTree(dir)
    for (const [key, value] of values) await map.set(key, value)
    // Preserve the entire original tree until all writes have succeeded.
    await fs.rename(dir, `${dir}.migrated-${Date.now()}`)
    return map
  }

  mapHandles = new Map<string, Promise<any>>()
  getMap(dir: string): Promise<any> {
    const key = path.resolve(dir)
    let work = this.mapHandles.get(key)
    if (!work) {
      work = this.openMap(key)
      this.mapHandles.set(key, work)
      void work.catch(() => this.mapHandles.delete(key))
    }
    return work
  }
  private async openMap(dir: string) {
    const map: any = new Map()
    const db = new (await import('level')).Level(`${dir}-leveldb`, { valueEncoding: 'json' })
    try {
      await db.open()
      for await (let [key, value] of db.iterator() as any) {
        value = decode(value)
        if (value instanceof Map) value = this.makeMap(map, key, value)
        map.set(key, value)
      }
    } catch (err) {
      await db.close().catch(() => {})
      throw err
    }

    Object.defineProperty(map, 'db', { value: db })
    const pending = new Set<Promise<any>>()
    let writeTail = Promise.resolve<any>(undefined)
    let detach = () => {}
    let closing: Promise<void> | undefined
    const track = (fn: () => Promise<any>) => {
      if (closing) return Promise.reject(new Error('Map closed'))
      const work = writeTail.then(fn)
      writeTail = work.catch(() => {})
      pending.add(work)
      void work.finally(() => pending.delete(work)).catch(() => {})
      return work
    }
    const close = () => closing ??= (async () => {
      detach()
      try {
        const results = await Promise.allSettled([...pending])
        const errors = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map(r => r.reason)
        if (errors.length) throw new AggregateError(errors, 'Level writes failed')
      } finally {
        await db.close()
        this.mapHandles.delete(dir)
      }
    })()
    Object.defineProperty(map, 'close', { value: close })
    Object.defineProperty(map, 'trackWrite', { value: track })
    const owner = (globalThis as any).Bot?.lifecycle?.resources
    if (owner && !owner.signal.aborted) detach = owner.defer(`level:${dir}`, close)
    const set = map.set.bind(map)
    Object.defineProperty(map, 'set', { value: (key: any, value: any) => track(() => this.setMap(map, set, key, value)) })
    Object.defineProperty(map, 'clear', { value: () => track(async () => { await db.clear(); Map.prototype.clear.call(map) }) })
    const del = map.delete.bind(map)
    Object.defineProperty(map, 'delete', { value: (key: any) => track(() => this.delMap(map, del, key)) })

    try { if (await fs.stat(dir).catch(() => null)) await this.importMap(dir, map) }
    catch (error) { await close(); throw error }
    return map
  }

}
export default new LevelStorage()
