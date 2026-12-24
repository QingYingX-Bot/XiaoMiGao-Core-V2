import util from '../core/util.js'
type Entry = { type: 'string' | 'hash' | 'set' | 'zset' | 'list'; value: any; expireAt?: number }

export class MemoryRedis {
  readonly storageIdentity = "memory"
  store = new Map<string, Entry>()
  warned = new Set<string>()
  isOpen = true
  isReady = true
  process: any = undefined
  private expiryCursor?: IterableIterator<[string, Entry]>
  private expiryTimer: ReturnType<typeof setInterval>

  constructor() {
    this.expiryTimer = setInterval(() => this.sweepExpired(), 1000)
    this.expiryTimer.unref()
  }

  private sweepExpired() {
    this.expiryCursor ??= this.store.entries()
    const now = Date.now()
    // 分批扫描，避免大量缓存的过期回收阻塞消息处理。
    for (let i = 0; i < 1000; i++) {
      const next = this.expiryCursor.next()
      if (next.done) {
        this.expiryCursor = undefined
        break
      }
      const [key, entry] = next.value
      if (entry.expireAt !== undefined && entry.expireAt <= now) this.store.delete(key)
    }
  }

  private alive(key: string): Entry | undefined {
    const entry = this.store.get(key)
    if (!entry) return undefined
    if (entry.expireAt && entry.expireAt <= Date.now()) {
      this.store.delete(key)
      return undefined
    }
    return entry
  }

  private typed(key: string, type: Entry['type']) {
    const entry = this.alive(key)
    if (entry && entry.type !== type) throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value')
    return entry
  }

  private entry(key: string, type: Entry['type']): Entry {
    const exist = this.alive(key)
    if (exist) {
      if (exist.type !== type) {
        throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value')
      }
      return exist
    }
    const fresh: Entry = { type, value: this.empty(type) }
    this.store.set(key, fresh)
    return fresh
  }

  private empty(type: Entry['type']) {
    switch (type) {
      case 'string':
        return ''
      case 'hash':
        return new Map<string, any>()
      case 'set':
        return new Set<string>()
      case 'zset':
        return new Map<string, number>()
      case 'list':
        return [] as any[]
    }
  }

  private unsupported(cmd: string) {
    if (!this.warned.has(cmd)) {
      this.warned.add(cmd)
      util.makeLog('warn', `内存降级模式暂不支持命令 ${cmd}，操作失败`, 'Redis')
    }
    throw new Error(`Unsupported memory storage command: ${cmd}`)
  }

  /* -------- string -------- */
  async get(key: string) {
    const entry = this.typed(key, 'string')
    return entry?.value ?? null
  }
  async getDel(key: string) {
    const entry = this.typed(key,'string')
    if (!entry) return null
    this.store.delete(key)
    return entry.value
  }
  async set(key: string, value: any, opts: any = {}) {
    const ttl = opts.EX ?? opts.ex ?? opts.PX ?? opts.px
    if (ttl !== undefined && (!Number.isSafeInteger(ttl) || ttl <= 0)) throw Error('Invalid Redis expiry')
    const old = this.alive(key)
    if ((opts.NX && old) || (opts.XX && !old)) return null
    const entry: Entry = { type: 'string', value: String(value) }
    this.store.set(key, entry)
    if (ttl !== undefined) entry.expireAt = Date.now() + ttl * ((opts.EX ?? opts.ex) !== undefined ? 1000 : 1)
    return 'OK'
  }
  async setEx(key: string, seconds: number, value: any) {
    return this.set(key, value, { EX: seconds })
  }
  async del(keys: string | string[]) {
    let count = 0
    for (const key of Array.isArray(keys) ? keys : [keys]) if (this.store.delete(key)) count++
    return count
  }
  async exists(keys: string | string[]) {
    let count = 0
    for (const key of Array.isArray(keys) ? keys : [keys]) if (this.alive(key)) count++
    return count
  }
  async expire(key: string, seconds: number) {
    const entry = this.alive(key)
    if (!entry) return 0
    entry.expireAt = Date.now() + seconds * 1000
    return 1
  }
  async ttl(key: string) {
    const entry = this.alive(key)
    if (!entry) return -2
    if (!entry.expireAt) return -1
    return Math.ceil((entry.expireAt - Date.now()) / 1000)
  }
  async incr(key: string) {
    return this.incrBy(key, 1)
  }
  async incrBy(key: string, value: number) {
    const entry = this.entry(key, 'string')
    if ((entry.value !== '' && !/^-?\d+$/.test(entry.value)) || !Number.isSafeInteger(value)) throw new Error('Invalid integer')
    const next = Number(entry.value || 0) + value
    if (!Number.isSafeInteger(next)) throw new Error('Integer range exceeded')
    entry.value = String(next)
    return Number(entry.value)
  }
  async decr(key: string) {
    return this.incrBy(key, -1)
  }
  async decrBy(key: string, value: number) {
    return this.incrBy(key, -value)
  }
  async mGet(keys: string[]) {
    return Promise.all(keys.map(key => this.get(key)))
  }
  async mSet(pairs: any) {
    const list = Array.isArray(pairs) ? pairs : Object.entries(pairs)
    for (const [key, value] of list) await this.set(key, value)
    return 'OK'
  }
  async keys(pattern: string) {
    const reg = this.patternToReg(pattern)
    return [...this.store.keys()].filter(key => this.alive(key) && reg.test(key))
  }
  async scan(cursor: string | number, opts: any = {}) {
    const all = await this.keys(opts.MATCH ?? opts.match ?? '*')
    const count = Number(opts.COUNT ?? opts.count ?? 10)
    const index = Number(cursor) || 0
    const slice = all.slice(index, index + count)
    // node-redis v4 的 scan() 返回数字游标，调用方用 cursor === 0 结束遍历。
    const next = index + count >= all.length ? 0 : index + count
    return { cursor: next, keys: slice }
  }
  private patternToReg(pattern: string) {
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
    return new RegExp(`^${escaped}$`)
  }

  /* -------- hash -------- */
  async hGet(key: string, field: string) {
    const entry = this.typed(key, 'hash')
    return entry?.type === 'hash' ? (entry.value.get(field) ?? null) : null
  }
  async hSet(key: string, field: any, value?: any) {
    const entry = this.entry(key, 'hash')
    const pairs = typeof field === 'object' ? Object.entries(field) : [[field, value]]
    let added = 0
    for (const [f, v] of pairs as any[]) {
      if (!entry.value.has(String(f))) added++
      entry.value.set(String(f), String(v))
    }
    return added
  }
  async hGetAll(key: string) {
    const entry = this.typed(key, 'hash')
    if (entry?.type !== 'hash') return {}
    return Object.fromEntries(entry.value)
  }
  async hDel(key: string, fields: string | string[]) {
    const entry = this.typed(key, 'hash')
    if (entry?.type !== 'hash') return 0
    let count = 0
    for (const field of Array.isArray(fields) ? fields : [fields]) if (entry.value.delete(field)) count++
    return count
  }
  async hKeys(key: string) {
    const entry = this.typed(key, 'hash')
    return entry?.type === 'hash' ? [...entry.value.keys()] : []
  }
  async hVals(key: string) {
    const entry = this.typed(key, 'hash')
    return entry?.type === 'hash' ? [...entry.value.values()] : []
  }
  async hIncrBy(key: string, field: string, value: number) {
    const entry = this.entry(key, 'hash')
    const old = entry.value.get(field) ?? '0'
    if (!/^-?\d+$/.test(old) || !Number.isSafeInteger(value)) throw new Error('Invalid integer')
    const next = Number(old) + value
    if (!Number.isSafeInteger(next)) throw new Error('Integer range exceeded')
    entry.value.set(field, String(next))
    return next
  }

  /* -------- set -------- */
  async sAdd(key: string, members: string | string[]) {
    const entry = this.entry(key, 'set')
    let count = 0
    for (const member of Array.isArray(members) ? members : [members])
      if (!entry.value.has(String(member))) {
        entry.value.add(String(member))
        count++
      }
    return count
  }
  async sMembers(key: string) {
    const entry = this.typed(key, 'set')
    return entry?.type === 'set' ? [...entry.value] : []
  }
  async sRem(key: string, members: string | string[]) {
    const entry = this.typed(key, 'set')
    if (entry?.type !== 'set') return 0
    let count = 0
    for (const member of Array.isArray(members) ? members : [members]) if (entry.value.delete(String(member))) count++
    return count
  }
  async sIsMember(key: string, member: string) {
    const entry = this.typed(key, 'set')
    return entry?.type === 'set' ? entry.value.has(String(member)) : false
  }
  async sCard(key: string) {
    const entry = this.typed(key, 'set')
    return entry?.type === 'set' ? entry.value.size : 0
  }

  /* -------- zset -------- */
  async zAdd(key: string, members: any) {
    const entry = this.entry(key, 'zset')
    const list = Array.isArray(members) ? members : [members]
    let added = 0
    for (const item of list) {
      const score = Number(item.score)
      const member = String(item.value ?? item.member)
      if (!entry.value.has(member)) added++
      entry.value.set(member, score)
    }
    return added
  }
  async zRange(key: string, start: number, stop: number, opts: any = {}) {
    const entry = this.typed(key, 'zset')
    if (entry?.type !== 'zset') return []
    const sorted = [...entry.value.entries()].sort((a, b) => a[1] - b[1] || String(a[0]).localeCompare(String(b[0])))
    const end = stop === -1 ? sorted.length : stop + 1
    if (opts.REV) sorted.reverse()
    return sorted.slice(start < 0 ? Math.max(0, sorted.length + start) : start, stop < 0 ? sorted.length + stop + 1 : end).map(i => i[0])
  }
  async zRangeWithScores(key: string, start: number, stop: number) {
    const entry = this.typed(key, 'zset')
    if (entry?.type !== 'zset') return []
    const sorted = [...entry.value.entries()].sort((a, b) => a[1] - b[1])
    const end = stop === -1 ? sorted.length : stop + 1
    return sorted.slice(start, end).map(([value, score]) => ({ value, score }))
  }
  async zRem(key: string, members: string | string[]) {
    const entry = this.typed(key, 'zset')
    if (entry?.type !== 'zset') return 0
    let count = 0
    for (const member of Array.isArray(members) ? members : [members]) if (entry.value.delete(String(member))) count++
    return count
  }
  async zRemRangeByScore(key: string, min: number | string, max: number | string) {
    const entry = this.typed(key, 'zset')
    if (entry?.type !== 'zset') return 0
    const lower = min === '-inf' ? -Infinity : Number(min)
    const upper = max === '+inf' ? Infinity : Number(max)
    let count = 0
    for (const [member, score] of [...entry.value.entries()])
      if (score >= lower && score <= upper) {
        entry.value.delete(member)
        count++
      }
    return count
  }
  async zCard(key: string) {
    const entry = this.typed(key, 'zset')
    return entry?.type === 'zset' ? entry.value.size : 0
  }

  /** zset 快照：按 score 升序，同分按成员字典序；键不存在或类型不符返回空数组 */
  private zsetEntries(key: string): [string, number][] {
    const entry = this.typed(key, 'zset')
    if (entry?.type !== 'zset') return []
    return [...entry.value.entries()].sort((a, b) => a[1] - b[1] || String(a[0]).localeCompare(String(b[0])))
  }

  private scoreBounds(min: number | string, max: number | string): [number, number] {
    return [min === '-inf' ? -Infinity : Number(min), max === '+inf' ? Infinity : Number(max)]
  }

  async zCount(key: string, min: number | string, max: number | string) {
    const [lower, upper] = this.scoreBounds(min, max)
    return this.zsetEntries(key).filter(([, score]) => score >= lower && score <= upper).length
  }

  /** opts 与 node-redis v4 一致：{ LIMIT: { offset, count } } */
  async zRangeByScoreWithScores(key: string, min: number | string, max: number | string, opts: any = {}) {
    const [lower, upper] = this.scoreBounds(min, max)
    const limit = opts.LIMIT ?? opts.limit
    const offset = Number(limit?.offset ?? limit?.OFFSET ?? 0)
    const count = limit ? Number(limit.count ?? limit.COUNT ?? Infinity) : Infinity
    return this.zsetEntries(key)
      .filter(([, score]) => score >= lower && score <= upper)
      .slice(offset, offset + count)
      .map(([value, score]) => ({ value, score }))
  }

  async zRangeByScore(key: string, min: number | string, max: number | string, opts: any = {}) {
    const list = await this.zRangeByScoreWithScores(key, min, max, opts)
    return list.map(item => item.value)
  }

  async zScore(key: string, member: string) {
    const entry = this.typed(key, 'zset')
    return entry?.type === 'zset' ? (entry.value.get(String(member)) ?? null) : null
  }
  async zRank(key: string, member: string) {
    const entry = this.typed(key, 'zset')
    if (entry?.type !== 'zset') return null
    const sorted = [...entry.value.entries()].sort((a, b) => a[1] - b[1]).map(i => i[0])
    const index = sorted.indexOf(String(member))
    return index === -1 ? null : index
  }
  async zRevRank(key: string, member: string) {
    const rank = await this.zRank(key, member)
    if (rank === null) return null
    const entry = this.typed(key, 'zset')
    return (entry as any).value.size - 1 - rank
  }

  /* -------- list -------- */
  async lPush(key: string, values: any) {
    const entry = this.entry(key, 'list')
    const list = Array.isArray(values) ? values : [values]
    entry.value.unshift(...list.map(String).reverse())
    return entry.value.length
  }
  async rPush(key: string, values: any) {
    const entry = this.entry(key, 'list')
    const list = Array.isArray(values) ? values : [values]
    entry.value.push(...list.map(String))
    return entry.value.length
  }
  async lRange(key: string, start: number, stop: number) {
    const entry = this.typed(key, 'list')
    if (entry?.type !== 'list') return []
    const end = stop === -1 ? entry.value.length : stop + 1
    return entry.value.slice(start < 0 ? Math.max(0, entry.value.length + start) : start, end)
  }
  async lPop(key: string) {
    const entry = this.typed(key, 'list')
    return entry?.type === 'list' ? (entry.value.shift() ?? null) : null
  }
  async rPop(key: string) {
    const entry = this.typed(key, 'list')
    return entry?.type === 'list' ? (entry.value.pop() ?? null) : null
  }
  async lLen(key: string) {
    const entry = this.typed(key, 'list')
    return entry?.type === 'list' ? entry.value.length : 0
  }

  /* -------- 其他 -------- */
  async ping(id?: string) {
    return id ?? 'PONG'
  }
  async info() {
    return '# MemoryRedis (fallback)\r\nredis_version:7.0.0-migao-memory\r\n'
  }
  async flushAll() {
    this.store.clear()
    this.expiryCursor = undefined
    return 'OK'
  }
  async sendCommand(args: any[]) {
    const cmd = String(args[0] ?? '').toLowerCase()
    const fn = (this as any)[cmd]
    if (typeof fn === 'function') return fn.apply(this, args.slice(1))
    return this.unsupported(cmd)
  }
  private countBatches = new Map<string, number>()
  async applyCountBatch(id: string, items: Array<[string, number]>) {
    if (!this.isOpen) throw new Error('Memory storage closed')
    const now = Date.now()
    for (const [key, expires] of this.countBatches) if (expires <= now) this.countBatches.delete(key)
    if (this.countBatches.has(id)) return 0
    // No await between validation and mutation.
    const next = items.map(([key, value]) => {
      const old = this.alive(key)
      if (old && (old.type !== 'string' || !/^-?\d+$/.test(String(old.value)))) throw new Error('Invalid counter')
      const count = Number(old?.value ?? 0) + value
      if (!Number.isSafeInteger(count)) throw new Error('Counter range exceeded')
      return [key, String(count)] as const
    })
    for (const [key, value] of next) this.store.set(key, { type: 'string', value })
    this.countBatches.set(id, now + 7 * 86400000)
    return 1
  }
  multi() {
    const queue: Array<() => Promise<any>> = []
    const self = this
    const chain: any = {
      exec: async () => {
        const ret = []
        for (const job of queue) ret.push(await job())
        return ret
      },
    }
    const proxy = new Proxy(chain, {
      get: (target, prop: string) => {
        if (prop in target) return (target as any)[prop]
        return (...args: any[]) => {
          if (!(prop in self) || typeof (self as any)[prop] !== 'function') return self.unsupported(prop)
          queue.push(async () => (self as any)[prop](...args))
          return proxy
        }
      },
    })
    return proxy
  }
  duplicate() {
    return this.unsupported('duplicate')
  }
  on() {
    return this
  }
  once() {
    return this
  }
  off() {
    return this
  }
  async quit() {
    await this.disconnect()
    return 'OK'
  }
  async disconnect() {
    clearInterval(this.expiryTimer)
    this.expiryCursor = undefined
    this.isOpen = false
    this.isReady = false
    return undefined
  }
}

/**
 * 插件大多直接调 redis.xxx()，缺方法时抛 TypeError 会中断整条业务链路；
 * 这里用 Proxy 兜住所有未实现的命令，交给 unsupported() 报告不支持，不把能力缺失伪装为数据缺失。
 */
export function memoryRedis(): any {
  const impl = new MemoryRedis()
  // node-redis v4 同一命令保留 camelCase 与小写/全大写历史别名，插件两种写法都在用
  // （Mys-plugin 里 zCount、zcount、zadd 混着调）；内存实现只写一份，这里按名称不区分大小写补齐。
  const aliases = new Map<string, string>()
  for (let proto = Object.getPrototypeOf(impl); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name !== 'constructor') aliases.set(name.toLowerCase(), name)
    }
  }
  return new Proxy(impl, {
    get(target: any, prop: any, receiver: any) {
      // then 会让 await 把实例当 Promise，必须保留 undefined
      if (typeof prop !== 'string' || prop === 'then') return undefined
      const name = prop in target ? prop : aliases.get(prop.toLowerCase())
      if (!name) return () => target.unsupported(prop)
      const value = Reflect.get(target, name, receiver)
      return typeof value === 'function' && name !== 'constructor' ? value.bind(receiver) : value
    },
  })
}
