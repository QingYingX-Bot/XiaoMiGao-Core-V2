import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { AsyncLocalStorage } from 'node:async_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'
import YAML from 'yaml'
import { runtimePaths, adapterDataPath } from '../../src/bootstrap/paths.js'
import { pluginRoot } from '../../src/bootstrap/plugin-paths.js'
import { runtimeDirectory } from '../../src/bootstrap/instance-config.js'
import { ResourceScope } from '../core/resource-scope.js'
import { injectGlobals, injectRedis } from '../core/globals.js'
import cfg from '../core/config/index.js'
import util from '../core/util.js'
import { logger, setLog, setLogDir, setLogProcess } from '../core/log.js'
import { sampleProcessMetrics } from '../core/process-metrics.js'
import { redisInit } from '../core/redis.js'
import { createStorage } from '../storage/redis/index.js'
import { RemoteStatistics } from '../statistics/remote.js'
import { settings } from '../statistics/settings.js'
import { RpcServer, type RpcConnection } from './ipc.js'
import { hostPaths } from './paths.js'
import type { RpcEvent } from './protocol.js'

const MAX_EVENT_CACHE = 2048
const EVENT_CACHE_TTL = 15 * 60_000
const MAX_EVENT_QUEUE = 2048

function makeUinArray() {
  const array: any = []
  array.includes = function (value: any) {
    return this.some((item: any) => String(item) === String(value))
  }
  array.toJSON = function () {
    return this.length === 1 ? String(this[0]) : this.map(String)
  }
  return array
}

function compactValue(value: any, depth = 0): any {
  if (value == null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value)
  if (value instanceof Date) return value.toISOString()
  if (depth > 4) return undefined
  if (Array.isArray(value)) return value.slice(0, 200).map(item => compactValue(item, depth + 1)).filter(item => item !== undefined)
  if (value instanceof Map) {
    const out: Record<string, any> = {}
    for (const [key, item] of [...value.entries()].slice(0, 500)) {
      const compact = compactValue(item, depth + 1)
      if (compact !== undefined) out[String(key)] = compact
    }
    return out
  }
  if (value instanceof Set) return [...value].slice(0, 500).map(item => compactValue(item, depth + 1))
  if (typeof value === 'function' || typeof value === 'symbol') return undefined
  const out: Record<string, any> = {}
  for (const key of Object.keys(value)) {
    if (['bot', 'client', 'sdk', 'adapter', 'friend', 'group', 'member', 'fl', 'gl', 'gml', 'callback', 'identityStore', 'runtime', 'resources', 'e'].includes(key)) continue
    let item
    try { item = value[key] } catch { continue }
    const compact = compactValue(item, depth + 1)
    if (compact !== undefined) out[key] = compact
  }
  return out
}

function compactGroup(info: any) {
  if (!info || typeof info !== 'object') return info
  const out: any = {}
  for (const key of [
    'group_id', 'group_name', 'group_openid', 'member_count', 'group_member_num', 'max_member_count',
    'owner_id', 'owner_openid', 'group_avatar', 'group_avatar_url', 'update_time', 'last_message',
    'relationship_valid', 'allow_proactive_msg', 'bot_state',
  ]) if (info[key] !== undefined) out[key] = compactValue(info[key], 1)
  return out
}

function compactMapEntries(map: any, group = false): any[] {
  if (!map || typeof map.entries !== 'function') return []
  const entries: any[] = []
  for (const [key, value] of map.entries()) {
    entries.push([String(key), group ? compactGroup(value) : compactValue(value, 1)])
    if (entries.length >= 2000) break
  }
  return entries
}

function sanitizeEventData(data: any, depth = 0, seen = new WeakSet<object>()): any {
  if (data == null || typeof data === 'string' || typeof data === 'number' || typeof data === 'boolean') return data
  if (Buffer.isBuffer(data) || data instanceof Uint8Array) return Buffer.from(data)
  if (data instanceof Date) return data.toISOString()
  if (typeof data === 'function' || typeof data === 'symbol') return undefined
  if (depth > 12) return undefined
  if (typeof data !== 'object') return undefined
  if (seen.has(data)) return undefined
  seen.add(data)
  try {
    if (data instanceof Map) {
      const out = new Map<any, any>()
      for (const [key, item] of data) {
        const value = sanitizeEventData(item, depth + 1, seen)
        if (value !== undefined) out.set(key, value)
      }
      return out
    }
    if (data instanceof Set) {
      const out = new Set<any>()
      for (const item of data) {
        const value = sanitizeEventData(item, depth + 1, seen)
        if (value !== undefined) out.add(value)
      }
      return out
    }
    if (Array.isArray(data)) {
      return data.map(item => {
        const value = sanitizeEventData(item, depth + 1, seen)
        return value === undefined ? null : value
      })
    }
    const out: Record<string, any> = {}
    for (const key of Object.keys(data)) {
      if (['bot', 'client', 'sdk', 'adapter', 'friend', 'group', 'member', 'fl', 'gl', 'gml', 'callback', 'identityStore', 'runtime', 'resources'].includes(key)) continue
      if (key === 'raw') {
        const raw = sanitizeRawEvent(data.raw, depth + 1, seen)
        if (raw !== undefined) out.raw = raw
        continue
      }
      let item
      try { item = data[key] } catch { continue }
      const value = sanitizeEventData(item, depth + 1, seen)
      if (value !== undefined) out[key] = value
    }
    return out
  } finally {
    seen.delete(data)
  }
}

function sanitizeRawEvent(raw: any, depth: number, seen: WeakSet<object>): any {
  if (!raw || typeof raw !== 'object' || depth > 12) return undefined
  const out: Record<string, any> = {}
  for (const key of [
    'post_type', 'message_type', 'notice_type', 'request_type', 'sub_type', 'id', 'event_id',
    'message_id', 'group_id', 'group_openid', 'user_id', 'user_openid', 'channel_id', 'guild_id',
    'content', 'timestamp', 'time', 'author', 'sender', 'member', 'mentions', 'message_reference',
    'quoted_message', 'audit_id', 'sub_type',
  ]) {
    if (raw[key] === undefined) continue
    const value = sanitizeEventData(raw[key], depth + 1, seen)
    if (value !== undefined) out[key] = value
  }
  return Object.keys(out).length ? out : undefined
}

function sanitizeSendResult(result: any): any {
  if (result == null) return result
  if (Array.isArray(result)) return result.map(sanitizeSendResult)
  if (result instanceof Error) return { name: result.name, message: result.message, code: (result as any).code }
  if (typeof result !== 'object') return result
  const out: any = {}
  for (const key of ['message_id', 'id', 'time', 'timestamp', 'status', 'results', 'data', 'error']) {
    if (result[key] === undefined) continue
    if (key === 'error') {
      out.error = (Array.isArray(result.error) ? result.error : [result.error]).map((item: any) =>
        item instanceof Error ? { name: item.name, message: item.message, code: (item as any).code } : sanitizeSendResult(item)
      )
    } else if (key === 'data') {
      out.data = Array.isArray(result.data) ? result.data.map(sanitizeSendResult) : sanitizeSendResult(result.data)
    } else out[key] = sanitizeSendResult(result[key])
  }
  return out
}

export class AdapterHostBot extends EventEmitter {
  [key: string]: any
  source: string
  host: any = undefined
  bots: Record<string, any> = Object.create(null)
  uin: any = makeUinArray()
  adapter: any = Object.assign([], {
    push: function (this: any[], ...items: any[]) {
      for (const item of items) if (item?.path && !this.some(a => a.path === item.path)) Array.prototype.push.call(this, item)
      return this.length
    },
  })
  lifecycle: any
  storage: any
  statistics: any
  cross: any = {}
  context: any = { observeLegacySend() {} }
  _bridge: any = undefined
  private readonly sendMeta = new AsyncLocalStorage<{ plugin?: string; origin?: string }>()
  private readonly abort = new AbortController()

  constructor(source: string, stats: RemoteStatistics, storage: any) {
    super()
    this.source = source
    this.statistics = stats
    this.storage = storage
    this.lifecycle = {
      state: 'ready',
      stage: '',
      signal: this.abort.signal,
      resources: new ResourceScope('adapter-host'),
      issues: [],
    }
    this.getMap = (dir: string) => util.getMap(dir)
    this.makeLog = (...args: any[]) => (util as any).makeLog(...args)
    this.isLogLevelEnabled = (...args: any[]) => (util as any).isLogLevelEnabled(...args)
    this.String = (value: any, opts?: any) => util.String(value, opts)
    this.Buffer = (value: any, opts?: any) => util.Buffer(value, opts)
    this.fileType = (value: any, opts?: any) => util.fileType(value, opts)
    this.sleep = (time?: number, promise?: Promise<any>) => util.sleep(time, promise)
    this.makeForwardMsg = (msg: any) => ({ type: 'node', data: msg })
    this.makeForwardArray = (msg: any = [], node: any = {}) => {
      const forward = []
      for (const message of Array.isArray(msg) ? msg : [msg]) forward.push({ ...node, message })
      return this.makeForwardMsg(forward)
    }
    this.sendForwardMsg = async (send: any, msg: any) => {
      const messages = []
      for (const { message } of Array.isArray(msg) ? msg : [msg]) messages.push(await send(message))
      return messages
    }
    this.fileToUrl = async (file: any, opts: any = {}) => {
      if (!this._bridge) throw new Error('Adapter bridge unavailable')
      return this._bridge.coreRequest('core.fileToUrl', { file, opts }, 30000)
    }
    this.requestCore = (method: string, params?: any, timeoutMs?: number) => {
      if (!this._bridge) return Promise.reject(new Error('Adapter bridge unavailable'))
      return this._bridge.coreRequest(method, params, timeoutMs)
    }
    this.getSendMeta = () => this.sendMeta.getStore() || {}
    this.runWithSendMeta = (meta: any, work: () => any) => this.sendMeta.run(meta || {}, work)
    this.sendMasterMsg = async (msg: any) => {
      if (!this._bridge) return undefined
      return this._bridge.coreRequest('core.sendMaster', { msg }, 15000).catch(() => undefined)
    }
    this.retryAdapter = (adapter: any) => this._bridge?.retryAdapter(adapter)
    this.unregisterAdapter = async (adapter: any) => {
      const index = this.adapter.indexOf(adapter)
      if (index >= 0) this.adapter.splice(index, 1)
    }
    this.shouldSkipDuplicateGroupMessage = () => false
    this.statisticsIdentityAliases = () => []
    this.accounts = (options: { adapter?: string; online?: boolean } = {}) => {
      const onlineIds = new Set(Array.from(this.uin as any[], (id: any) => String(id)))
      const adapter = options.adapter == null ? '' : String(options.adapter).toLowerCase()
      const result: any[] = []
      for (const [id, bot] of Object.entries(this.bots)) {
        const isOnline = onlineIds.has(String(id))
        if (options.online === true && !isOnline) continue
        if (options.online === false && isOnline) continue
        const adapterName = String(bot?.adapter?.name || bot?.adapter?.id || '')
        const adapterId = String(bot?.adapter?.id || '')
        if (adapter && adapter !== adapterName.toLowerCase() && adapter !== adapterId.toLowerCase()) continue
        result.push({ id: String(id), accountId: String(id), adapter: adapterName, adapterId, online: isOnline, name: String(bot?.nickname || bot?.name || '') })
      }
      return result
    }
    this.cachedGroupMembership = (accountId: any, groupId: any) => {
      const bot = this.bots[String(accountId)]
      const gid = String(groupId ?? '')
      if (!bot || !gid) return 'unknown'
      try {
        const state = bot.adapter?.groupMembershipCache?.(String(accountId), gid)
        if (state === 'in' || state === 'out' || state === 'unknown') return state
      } catch {}
      return bot.gl?.has?.(Number(gid)) || bot.gl?.has?.(gid) ? 'in' : 'unknown'
    }
    this.groupMembership = async (accountId: any, groupId: any, options: any = {}) => {
      const bot = this.bots[String(accountId)]
      if (!bot?.adapter?.groupMembership) return { state: this.cachedGroupMembership(accountId, groupId), source: options.verify ? 'probe' : 'cache', updatedAt: Date.now() }
      return bot.adapter.groupMembership(String(accountId), groupId, options)
    }
    this.pickFriend = (userId: any) => {
      const id = String(this.uin[0] ?? Object.keys(this.bots)[0] ?? '')
      return this.bots[id]?.pickFriend?.(userId)
    }
    this.pickUser = this.pickFriend
    this.pickGroup = (groupId: any) => {
      const id = String(this.uin[0] ?? Object.keys(this.bots)[0] ?? '')
      return this.bots[id]?.pickGroup?.(groupId)
    }
    this.pickMember = (groupId: any, userId: any) => this.pickGroup(groupId)?.pickMember?.(userId)
    this.getFriendList = () => this.bots[String(this.uin[0] ?? '')]?.fl
    this.getGroupList = () => this.bots[String(this.uin[0] ?? '')]?.gl
    this.em = (name = '', data: any = {}) => {
      const text = String(name)
      const id = data?.self_id != null ? String(data.self_id) : ''
      if (id && text.startsWith('connect.')) {
        if (!(this.uin as any[]).some(item => String(item) === id)) (this.uin as any[]).push(id)
      } else if (id && text === 'system.offline') {
        const index = (this.uin as any[]).findIndex(item => String(item) === id)
        if (index >= 0) (this.uin as any[]).splice(index, 1)
      }
      const parts = text.split('.')
      while (parts.length) {
        this.emit(parts.join('.'), data)
        parts.pop()
      }
      if (this._bridge && text !== 'online') this._bridge.emitEvent(text, data)
    }
  }

  stopSignal() {
    this.abort.abort()
  }
}

function createHostBot(source: string, stats: RemoteStatistics, storage: any) {
  const target = new AdapterHostBot(source, stats, storage)
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return Reflect.get(obj, prop)
      if (typeof prop === 'string' && prop in (util as any)) {
        const value = (util as any)[prop]
        return typeof value === 'function' ? value.bind(util) : value
      }
      if (typeof prop === 'string') return obj.bots[prop]
      return undefined
    },
    set(obj, prop, value) {
      if (typeof prop === 'string' && (prop in obj || prop in AdapterHostBot.prototype || prop in (util as any))) {
        ;(obj as any)[prop] = value
      } else if (typeof prop === 'string') obj.bots[prop] = value
      return true
    },
    deleteProperty(obj, prop) {
      if (typeof prop === 'string' && prop in obj.bots) delete obj.bots[prop]
      else if (typeof prop === 'string') delete (obj as any)[prop]
      return true
    },
    has(obj, prop) {
      return prop in obj || (typeof prop === 'string' && (prop in obj.bots || prop in (util as any)))
    },
    ownKeys(obj) {
      return [...new Set([...Reflect.ownKeys(obj), ...Object.keys(obj.bots)])]
    },
    getOwnPropertyDescriptor(obj, prop) {
      if (typeof prop === 'string' && prop in obj.bots)
        return { configurable: true, enumerable: true, writable: true, value: obj.bots[prop] }
      return Reflect.getOwnPropertyDescriptor(obj, prop)
    },
  })
}

export class AdapterHostBridge {
  readonly bot: any
  readonly source: string
  readonly paths: ReturnType<typeof runtimePaths>
  readonly stats: RemoteStatistics
  readonly eventCache = new Map<string, { data: any; at: number }>()
  readonly eventQueue: Array<{ id: string; name: string; selfId?: string; eventRef?: string; statId?: number; data?: any }> = []
  private server?: RpcServer
  private core?: RpcConnection
  private adapter?: any
  private adapterConfig?: any
  private configWatcher?: () => void
  private flushing = false
  private flushTimer?: ReturnType<typeof setTimeout>
  private snapshotTimer?: ReturnType<typeof setTimeout>
  private seq = 0
  private stopping = false
  private signal: AbortSignal

  constructor(bot: any, source: string, paths: ReturnType<typeof runtimePaths>, stats: RemoteStatistics, signal: AbortSignal) {
    this.bot = bot
    this.source = source
    this.paths = paths
    this.stats = stats
    this.signal = signal
  }

  /** Host 自身日志统一写 process:<source>，不污染 Core 的 framework。 */
  private log(level: string, message: any) {
    const id = this.source === 'icqq' ? 'ICQQ' : 'QQBot'
    this.bot.makeLog?.(level, message, id, false, `process:${this.source}`)
  }

  async startServer() {
    const files = hostPaths(this.source, this.paths)
    await fsp.mkdir(files.directory, { recursive: true, mode: 0o700 })
    await fsp.writeFile(files.pid, String(process.pid), { mode: 0o600 })
    this.server = new RpcServer({
      socketPath: files.socket,
      tokenFile: files.token,
      role: 'adapter',
      source: this.source,
      expectedRoles: ['core'],
      onRequest: (method, params) => this.handleCoreRequest(method, params),
      onConnection: connection => {
        const previous = this.core
        this.core = connection
        this.log('info', 'Core 已连接')
        if (previous && previous !== connection) previous.destroy()
        connection.once('close', () => {
          if (this.core === connection) this.core = undefined
        })
        void this.coreRequest('core.snapshot', this.buildSnapshot()).catch(() => {})
        void this.flushEvents()
      },
      onDisconnect: () => {},
    })
    await this.server.listen()
  }

  async coreRequest(method: string, params?: any, timeoutMs = 30000): Promise<any> {
    if (!this.core || this.core.isClosed) throw new Error('Core is not connected')
    return this.core.request(method, params, timeoutMs)
  }

  private snapshotAccountIcqq(id: string) {
    const bot = this.bot.bots[id]
    const adapter = this.adapter
    const client = adapter?.clients?.get(id)
    const online = Boolean(adapter?.isOnline?.(id))
    const groups = compactMapEntries(client?.gl ?? bot?.gl, true)
    const friends = compactMapEntries(client?.fl ?? bot?.fl, false)
    return {
      id: String(id),
      online,
      nickname: String(client?.nickname || bot?.nickname || ''),
      info: compactValue(bot?.info || {}, 2),
      version: adapter?.version || '',
      stat: compactValue(client?.stat || client?.statistics || bot?.stat || {}, 2),
      snapshot: {
        package: client?.package ? { version: client.package.version } : undefined,
        apk: { ver: client?.apk?.ver ?? client?.apk?.version, display: client?.apk?.display },
        device: { display: client?.device?.display, brand: client?.device?.brand, model: client?.device?.model },
        stat: compactValue(client?.stat || client?.statistics || {}, 2),
      },
      capabilities: { groupQuit: true, memberMap: true },
      groups,
      friends,
    }
  }

  private snapshotAccountQqbot(account: any, status: any) {
    const adapter = this.adapter
    const bot = adapter?.appid?.[account.appid]
    const id = String(account.uin || bot?.uin || '')
    const state = String(status?.state || (account.enabled === false ? 'disabled' : 'pending'))
    const online = ['connected', 'connected-unverified'].includes(state)
    const groups: any[] = []
    if (bot?.gl) for (const [key, info] of bot.gl.entries()) groups.push([String(key), compactGroup(info)])
    for (const [number, openid] of bot?.identityByNumber?.group || []) {
      const key = `${id}${adapter.sep}${openid}`
      const info = bot.gl?.get?.(key)
      if (info) groups.push([String(number), compactGroup(info)])
    }
    return {
      id,
      online,
      appid: String(account.appid || ''),
      nickname: String(bot?.nickname || bot?.info?.username || ''),
      info: compactValue(bot?.info || { appid: account.appid }, 2),
      version: adapter?.version || '',
      stat: compactValue(bot?.stat || {}, 2),
      snapshot: {
        package: undefined,
        apk: {},
        device: {},
        stat: compactValue(bot?.stat || {}, 2),
      },
      capabilities: { groupQuit: false, memberMap: true },
      groups,
      friends: compactMapEntries(bot?.fl, false),
      identities: bot?.identityStore?.values ? [...bot.identityStore.values()].map(item => compactValue(item, 2)) : [],
      state,
    }
  }

  buildSnapshot(): any {
    const adapter = this.adapter
    if (!adapter) {
      return {
        adapter: { id: this.source === 'icqq' ? 'QQ' : 'QQBot', name: this.source === 'icqq' ? 'ICQQ' : 'QQBot', version: '', path: '', source: this.source },
        accounts: [],
        statuses: [],
        source: this.source,
        ready: false,
      }
    }
    if (this.source === 'icqq') {
      const ids = new Set<string>()
      for (const token of this.adapterConfig?.token || []) {
        const id = String(token).split(':')[0]
        if (id) ids.add(id)
      }
      for (const id of adapter.clients?.keys?.() || []) ids.add(String(id))
      for (const id of this.bot.uin || []) ids.add(String(id))
      const accounts = [...ids].map(id => this.snapshotAccountIcqq(id))
      const statuses = accounts.map(account => ({ uin: account.id, state: account.online ? 'connected' : 'disconnected', version: adapter.version }))
      return {
        adapter: { id: adapter.id, name: adapter.name, version: adapter.version, path: adapter.path, source: this.source },
        accounts,
        statuses,
        source: this.source,
        ready: true,
      }
    }
    const accountsConfig = Array.isArray(this.adapterConfig?.accounts) ? this.adapterConfig.accounts : []
    const statuses = Array.isArray(adapter.status?.()) ? adapter.status() : []
    const statusMap = new Map(statuses.map((item: any) => [String(item.appid), item]))
    const accounts = accountsConfig.map((account: any) => this.snapshotAccountQqbot(account, statusMap.get(String(account.appid))))
    return {
      adapter: { id: adapter.id, name: adapter.name, version: adapter.version, path: adapter.path, sep: adapter.sep, source: this.source, pid: process.pid },
      accounts,
      statuses,
      source: this.source,
      ready: true,
    }
  }

  publishSnapshot() {
    if (this.stopping) return
    if (this.snapshotTimer) return
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = undefined
      if (this.stopping) return
      void this.coreRequest('core.snapshot', this.buildSnapshot(), 10000).catch(() => {})
    }, 150)
    this.snapshotTimer.unref?.()
  }

  emitEvent(name: string, data: any) {
    if (this.stopping) return
    if (name === 'online') return
    if (!data || typeof data !== 'object') data = { value: data }
    const selfId = data.self_id != null ? String(data.self_id) : undefined
    const statId = Number.isFinite(Number(data.__statId)) ? Number(data.__statId) : undefined
    let eventRef: string | undefined
    if (/^(message|notice|request)(\.|$)/.test(name) && typeof data === 'object') {
      eventRef = `${process.pid}-${++this.seq}`
      this.eventCache.set(eventRef, { data, at: Date.now() })
      this.pruneEventCache()
    }
    const payload = {
      id: `${process.pid}-${++this.seq}`,
      name,
      selfId,
      eventRef,
      statId,
      data: sanitizeEventData(data),
    }
    if (this.eventQueue.length >= MAX_EVENT_QUEUE) {
      const dropped = this.eventQueue.shift()
      if (dropped?.statId) void this.stats.process({ id: dropped.statId, result: 'ignored', reason: 'core_queue_overflow' }).catch(() => {})
    }
    this.eventQueue.push(payload)
    if (/^(connect\.|system\.online$|system\.offline$)/.test(name)) this.publishSnapshot()
    void this.flushEvents()
  }

  private pruneEventCache() {
    const now = Date.now()
    for (const [key, item] of this.eventCache) {
      if (now - item.at > EVENT_CACHE_TTL || this.eventCache.size > MAX_EVENT_CACHE) this.eventCache.delete(key)
      else break
    }
  }

  private async flushEvents() {
    if (this.flushing || this.stopping || !this.core || this.core.isClosed) return
    this.flushing = true
    try {
      while (!this.stopping && this.core && !this.core.isClosed && this.eventQueue.length) {
        const event = this.eventQueue[0]
        try {
          await this.core.sendEvent({
            id: event.id,
            name: event.name,
            selfId: event.selfId,
            eventRef: event.eventRef,
            statId: event.statId,
            data: event.data,
          }, 30000)
          this.eventQueue.shift()
        } catch (error) {
          this.log('warn', ['事件确认失败，稍后重试', event.name, (error as any)?.message || error])
          if (this.flushTimer) clearTimeout(this.flushTimer)
          this.flushTimer = setTimeout(() => { this.flushTimer = undefined; void this.flushEvents() }, 1000)
          this.flushTimer.unref?.()
          break
        }
      }
    } finally {
      this.flushing = false
    }
  }

  private adapterModulePath() {
    const root = pluginRoot(this.paths.root)
    return this.source === 'icqq'
      ? path.join(root, 'ICQQ-Plugin', 'index.js')
      : path.join(root, 'QQBot-Plugin', 'lib', 'adapter', 'adapter.js')
  }

  async loadAdapter() {
    if (this.source === 'icqq') {
      const module = await import(pathToFileURL(this.adapterModulePath()).href)
      const adapter = module.adapter || this.bot.adapter.find((item: any) => String(item?.id).toLowerCase() === 'qq' || String(item?.name).toLowerCase() === 'icqq')
      if (!adapter) throw new Error('ICQQ adapter did not register')
      this.adapter = adapter
      this.adapterConfig = module.config
      if (!this.bot.adapter.includes(adapter)) this.bot.adapter.push(adapter)
      await this.loadCurrentAdapter()
      this.watchIcqqConfig()
    } else if (this.source === 'qqbot') {
      const root = pluginRoot(this.paths.root)
      const adapterModule = await import(pathToFileURL(path.join(root, 'QQBot-Plugin', 'lib', 'adapter', 'adapter.js')).href)
      const sdkModule = await import(pathToFileURL(path.join(root, 'QQBot-Plugin', 'lib', 'sdk', 'sdk.js')).href)
      const configModule = await import(pathToFileURL(path.join(root, 'QQBot-Plugin', 'lib', 'config', 'config.js')).href)
      const adminModule = await import(pathToFileURL(path.join(root, 'QQBot-Plugin', 'lib', 'accounts', 'admin.js')).href)
      const operationsModule = await import(pathToFileURL(path.join(root, 'QQBot-Plugin', 'lib', 'config', 'accountOperations.js')).href)
      const adapter = new adapterModule.default(sdkModule.getSdkVersion())
      this.adapter = adapter
      this.adapterConfig = configModule.config
      this.bot.adapter.push(adapter)
      this.qqbotConfigModule = configModule
      this.qqbotOperations = operationsModule
      try { this.closeAdmin = await adminModule.startAdmin(adapter) } catch (error) {
        this.log('warn', ['QQBot 管理通道启动失败', (error as any)?.message || error])
      }
      await this.loadCurrentAdapter()
      this.watchQqbotConfig()
    } else {
      throw new Error(`Unsupported adapter host source: ${this.source}`)
    }
  }

  private qqbotConfigModule?: any
  private qqbotOperations?: any
  private closeAdmin?: () => Promise<void>
  private adapterAbort = new AbortController()

  private async loadCurrentAdapter() {
    const adapter = this.adapter
    if (!adapter) return
    this.adapterAbort = new AbortController()
    try {
      await adapter.load(this.adapterAbort.signal, { timeoutMs: 60000 })
    } catch (error) {
      this.log('error', ['适配器加载失败', (error as any)?.message || error])
    }
    this.bot.lifecycle.state = 'ready'
    this.bot.emit('online')
    this.publishSnapshot()
  }

  async retryAdapter(adapter: any) {
    if (!adapter) return false
    if (this.source === 'qqbot' && adapter.isStopped?.()) {
      await this.loadCurrentAdapter()
      return true
    }
    if (this.source === 'icqq') {
      await this.reloadIcqq()
      return true
    }
    if (typeof adapter.syncAccounts === 'function') return adapter.syncAccounts()
    return false
  }

  private async reloadIcqq() {
    const adapter = this.adapter
    if (!adapter) return
    try { await adapter.stop() } catch {}
    this.bot.uin.splice(0, this.bot.uin.length)
    await this.loadCurrentAdapter()
  }

  private watchIcqqConfig() {
    const file = path.join(this.paths.config, 'adapters', 'ICQQ.yaml')
    const normalize = async (value: any) => {
      const module = await import(pathToFileURL(path.join(pluginRoot(this.paths.root), 'ICQQ-Plugin', 'Model', 'config-schema.js')).href)
      return module.normalizeConfig(value)
    }
    let last = JSON.stringify({ token: this.adapterConfig?.token, bot: this.adapterConfig?.bot })
    const onChange = async () => {
      try {
        const next = await normalize(YAML.parse(await fsp.readFile(file, 'utf8')) ?? {})
        const changed = JSON.stringify({ token: next.token, bot: next.bot }) !== last
        last = JSON.stringify({ token: next.token, bot: next.bot })
        if (this.adapterConfig && typeof this.adapterConfig === 'object') {
          for (const key of Object.keys(this.adapterConfig)) delete this.adapterConfig[key]
          Object.assign(this.adapterConfig, next)
        } else this.adapterConfig = next
        if (changed) await this.reloadIcqq()
        else this.publishSnapshot()
      } catch (error) {
        this.log('warn', ['ICQQ 配置重读失败，保留旧配置', (error as any)?.message || error])
      }
    }
    const watcher = fs.watchFile(file, { interval: 1000, persistent: false }, () => { void onChange() })
    this.configWatcher = () => fs.unwatchFile(file)
    void watcher
  }

  private watchQqbotConfig() {
    const configModule = this.qqbotConfigModule
    if (!configModule?.configFile) return
    const file = configModule.configFile
    const operations = this.qqbotOperations
    let last = operations?.connectionConfigKey?.(configModule.config) ?? ''
    const onChange = async () => {
      try {
        await configModule.refConfig()
        const next = operations?.connectionConfigKey?.(configModule.config) ?? ''
        if (next !== last) {
          last = next
          await this.adapter?.syncAccounts?.()
        }
        this.publishSnapshot()
      } catch (error) {
        this.log('warn', ['QQBot 配置重读失败，保留旧配置', (error as any)?.message || error])
      }
    }
    fs.watchFile(file, { interval: 1000, persistent: false }, () => { void onChange() })
    this.configWatcher = () => fs.unwatchFile(file)
  }

  private async handleCoreRequest(method: string, params: any): Promise<any> {
    if (method === 'host.metrics') {
      return {
        ...sampleProcessMetrics(this.source),
        queue: this.eventQueue.length,
        coreConnected: Boolean(this.core && !this.core.isClosed),
      }
    }
    if (method === 'snapshot') {
      try {
        const snapshot = this.buildSnapshot()
        this.log('debug', ['适配器快照已生成', '账号', snapshot.accounts?.length || 0])
        return snapshot
      } catch (error) {
        this.log('error', ['生成适配器快照失败', error])
        throw error
      }
    }
    if (method === 'adapter.status') return this.adapter?.status?.() ?? this.buildSnapshot().statuses
    if (method === 'adapter.send') return this.send(params)
    if (method === 'adapter.reconnect') {
      if (this.source !== 'icqq' || !this.adapter?.reconnectAccount) throw new Error('Adapter does not support reconnect')
      return this.adapter.reconnectAccount(String(params?.id), (msg: any) => {
        void this.coreRequest('core.sendMaster', { msg }, 15000).catch(() => {})
      })
    }
    if (method === 'adapter.sync') {
      if (this.source === 'qqbot') {
        await this.qqbotConfigModule?.refConfig?.()
        return this.adapter?.syncAccounts?.()
      }
      await this.reloadIcqq()
      return true
    }
    if (method === 'adapter.groupMembership') {
      if (this.adapter?.groupMembership) return this.adapter.groupMembership(String(params?.id), params?.groupId, params?.options || {})
      return { state: this.bot.cachedGroupMembership(params?.id, params?.groupId), source: 'cache', updatedAt: Date.now() }
    }
    if (method === 'event.getReply') {
      const cached = this.eventCache.get(String(params?.eventRef || ''))
      if (!cached) return undefined
      const original = cached.data
      if (typeof original.getReply === 'function') return sanitizeEventData(await original.getReply())
      return undefined
    }
    if (method === 'contact.history') {
      const bot = this.bot.bots[String(params?.accountId)]
      const pick = params?.scene === 'group' ? bot?.pickGroup?.(params?.target) : bot?.pickFriend?.(params?.target)
      if (!pick?.getChatHistory) return []
      return sanitizeEventData(await pick.getChatHistory(params?.seq, params?.count ?? 1))
    }
    if (method === 'contact.info') {
      const bot = this.bot.bots[String(params?.accountId)]
      if (!bot) return undefined
      if (params?.scene === 'group' && params?.userId != null) {
        const member = bot.pickMember?.(params?.target, params?.userId)
        if (!member) return undefined
        if (typeof member.renew === 'function') return sanitizeEventData(await member.renew())
        return sanitizeEventData(member.info)
      }
      const pick = params?.scene === 'group' ? bot?.pickGroup?.(params?.target) : bot?.pickFriend?.(params?.target)
      if (!pick) return undefined
      if (typeof pick.renew === 'function') return sanitizeEventData(await pick.renew())
      if (typeof pick.getSimpleInfo === 'function') return sanitizeEventData(await pick.getSimpleInfo())
      return sanitizeEventData(pick.info)
    }
    if (method === 'contact.announcement') {
      const bot = this.bot.bots[String(params?.accountId)]
      const group = bot?.pickGroup?.(params?.target)
      return sanitizeEventData(await group?.announcement?.list?.())
    }
    if (method === 'contact.memberMap') {
      const bot = this.bot.bots[String(params?.accountId)]
      const pick = params?.scene === 'group' ? bot?.pickGroup?.(params?.target) : bot?.pickFriend?.(params?.target)
      if (typeof pick?.getMemberMap !== 'function') return new Map()
      const map = await pick.getMemberMap(params?.noCache === true)
      if (map instanceof Map) return sanitizeEventData(map)
      return sanitizeEventData(new Map(Object.entries(map || {})))
    }
    if (method === 'adapter.group') {
      const bot = this.bot.bots[String(params?.accountId)]
      const group = bot?.pickGroup?.(params?.target)
      if (params?.action === 'quit') {
        if (typeof group?.quit !== 'function') return false
        return sanitizeEventData(await group.quit())
      }
      return false
    }
    if (method === 'adapter.botCall') {
      const bot = this.bot.bots[String(params?.accountId)]
      const name = String(params?.method || '')
      if (!bot || !name || typeof bot[name] !== 'function')
        throw new Error(`Adapter bot method unavailable: ${name}`)
      const args = Array.isArray(params?.args) ? params.args : []
      return sanitizeEventData(await bot[name](...args))
    }
    if (method === 'adapter.group.member') {
      const bot = this.bot.bots[String(params?.accountId)]
      const member = bot?.pickMember?.(params?.groupId, params?.userId)
      if (!member) return false
      if (params?.action === 'mute') return member.mute?.(params?.seconds ?? 1800) ?? false
      if (params?.action === 'kick') return member.kick?.(params?.message, params?.block) ?? false
      return false
    }
    if (method === 'contact.recall') {
      const bot = this.bot.bots[String(params?.accountId)]
      const pick = params?.scene === 'group' ? bot?.pickGroup?.(params?.target) : bot?.pickFriend?.(params?.target)
      return sanitizeEventData(await pick?.recallMsg?.(params?.id))
    }
    if (method === 'capability.uploadImage') {
      if (this.source !== 'icqq' || !this.adapter?.uploadImage) throw new Error('Image upload capability unavailable')
      const image = await this.adapter.uploadImage(String(params?.accountId), params?.file)
      return { url: image?.url, width: image?.width, height: image?.height }
    }
    if (method === 'capability.uploadRecord') {
      if (this.source !== 'icqq' || !this.adapter?.uploadRecord) throw new Error('Record upload capability unavailable')
      return this.adapter.uploadRecord(String(params?.accountId), params?.file)
    }
    if (method === 'capability.identity.set') {
      const bot = this.bot.bots[String(params?.accountId)]
      if (!bot?.identityStore) throw new Error('QQBot identity store unavailable')
      const key = String(params?.key || '')
      const value = params?.value
      if (!key) throw new Error('Missing identity key')
      await bot.identityStore.set(key, value)
      if (value?.kind === 'group-unbindable' && value.openid) bot.unbindableGroups?.add(String(value.openid))
      else if (value?.kind && value.openid && value.number) {
        bot.identityByOpenid ??= { group: new Map(), user: new Map() }
        bot.identityByNumber ??= { group: new Map(), user: new Map() }
        bot.identityByOpenid[value.kind]?.set(String(value.openid), String(value.number))
        bot.identityByNumber[value.kind]?.set(String(value.number), String(value.openid))
      }
      this.publishSnapshot()
      return true
    }
    if (method === 'capability.identity.delete') {
      const bot = this.bot.bots[String(params?.accountId)]
      if (!bot?.identityStore) throw new Error('QQBot identity store unavailable')
      const key = String(params?.key || '')
      const previous = bot.identityStore.get?.(key)
      await bot.identityStore.delete(key)
      if (previous?.kind === 'group-unbindable' && previous.openid) bot.unbindableGroups?.delete(String(previous.openid))
      else if (previous?.kind && previous.openid && previous.number) {
        if (bot.identityByOpenid?.[previous.kind]?.get(String(previous.openid)) === String(previous.number))
          bot.identityByOpenid[previous.kind].delete(String(previous.openid))
        if (bot.identityByNumber?.[previous.kind]?.get(String(previous.number)) === String(previous.openid))
          bot.identityByNumber[previous.kind].delete(String(previous.number))
      }
      this.publishSnapshot()
      return true
    }
    if (method === 'cross.update') {
      this.bot.cross = params || {}
      return true
    }
    if (method === 'capability.qqbot.callback') {
      if (this.source !== 'qqbot') throw new Error('QQBot callback capability unavailable')
      const bot = this.bot.bots[String(params?.accountId)]
      if (!bot?.callback) return false
      bot.callback[params.id] = params.callback
      return true
    }
    if (method === 'host.health') {
      return { pid: process.pid, source: this.source, queue: this.eventQueue.length, core: Boolean(this.core && !this.core.isClosed), snapshot: this.buildSnapshot() }
    }
    throw new Error(`Unsupported adapter host operation: ${method}`)
  }

  private async send(params: any) {
    const adapter = this.adapter
    if (!adapter) throw new Error('Adapter is not ready')
    const accountId = String(params?.accountId || '')
    const scene = String(params?.scene || 'private')
    const target = String(params?.target || '')
    const message = params?.message ?? []
    const meta = params?.meta || {}
    return this.bot.runWithSendMeta(meta, async () => {
      if (this.source === 'icqq') {
        const bot = this.bot.bots[accountId]
        if (!bot) throw new Error(`Unknown ICQQ account: ${accountId}`)
        const pick = scene === 'group' ? bot.pickGroup?.(target) : bot.pickFriend?.(target)
        if (!pick) throw new Error(`Cannot resolve send target: ${scene}/${target}`)
        const result = await adapter.sendMsg(accountId, pick, message)
        return sanitizeSendResult(result)
      }
      const bot = this.bot.bots[accountId]
      if (!bot) throw new Error(`Unknown QQBot account: ${accountId}`)
      const cached = params?.eventRef ? this.eventCache.get(String(params.eventRef))?.data : undefined
      const original = cached
      let data: any
      if (original) {
        data = { ...original }
        if (data.bot !== bot) data.bot = bot
        data.self_id = accountId
        if (meta.plugin) data.logPlugin = meta.plugin
        if (meta.pluginKey) data.logPluginKey = meta.pluginKey
        if (meta.origin) data.send_origin = meta.origin
      } else {
        data = {
          bot,
          self_id: accountId,
          platform: scene === 'group' ? 'QQ-group' : scene === 'channel' ? 'guild-channel' : 'QQ-private',
          ...(scene === 'group' ? { group_id: target } : scene === 'channel' ? { channel_id: target } : { user_id: target }),
          ...(meta.plugin ? { logPlugin: meta.plugin } : {}),
          ...(meta.pluginKey ? { logPluginKey: meta.pluginKey } : {}),
          ...(meta.origin ? { send_origin: meta.origin } : {}),
        }
      }
      const source = original
        ? {
            ...(original.message_id ? { id: original.message_id } : {}),
            ...(original.event_id ? { event_id: original.event_id } : {}),
          }
        : {}
      let result
      if (scene === 'group') result = await adapter.sendGroupMsg(data, message, source)
      else if (scene === 'private') result = await adapter.sendFriendMsg(data, message, source)
      else if (scene === 'channel') result = await adapter.sendGuildMsg(data, message, source)
      else throw new Error(`Unsupported QQBot scene: ${scene}`)
      return sanitizeSendResult(result)
    })
  }

  async close() {
    this.stopping = true
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer)
    this.configWatcher?.()
    try { this.adapterAbort.abort() } catch {}
    try { await this.adapter?.stop?.() } catch {}
    try { await this.closeAdmin?.() } catch {}
    await this.server?.close().catch(() => {})
    const files = hostPaths(this.source, this.paths)
    await fsp.rm(files.pid, { force: true }).catch(() => {})
  }
}

export async function startAdapterHost(source: string): Promise<void> {
  process.umask(0o077)
  const installRoot = fileURLToPath(new URL('../../', import.meta.url))
  process.chdir(runtimeDirectory(installRoot))
  const paths = runtimePaths()
  setLogProcess(source === 'icqq' ? 'icqq' : 'qqbot')
  setLogDir(paths.logs)
  setLog()
  cfg.initCfg({ watch: false })

  const redis = await redisInit()
  const storage = createStorage(redis, cfg.redis)
  const stats = new RemoteStatistics({ role: 'adapter', paths, config: settings(paths) })
  await stats.start()

  const bot = createHostBot(source, stats, storage)
  await injectGlobals(bot, { renderer: false })
  injectRedis(redis)
  ;(globalThis as any).start_type = 'adapter-host'

  const bridge = new AdapterHostBridge(bot, source, paths, stats, bot.lifecycle.signal)
  bot._bridge = bridge
  await bridge.startServer()

  let stopping = false
  const stop = async (code = 0) => {
    if (stopping) return
    stopping = true
    await bridge.close().catch(() => {})
    try { await bot.lifecycle.resources.close() } catch {}
    try { await stats.close() } catch {}
    try { await redis?.quit?.() } catch {}
    process.exit(code)
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => { void stop(0) })
  }
  process.on('uncaughtException', error => {
    logger.error(error)
    void stop(1)
  })
  process.on('unhandledRejection', error => {
    logger.error(error)
    void stop(1)
  })

  try {
    await bridge.loadAdapter()
    logger.mark(`独立适配器进程已就绪 · pid=${process.pid}`)
  } catch (error) {
    logger.error('适配器进程启动失败', error)
    await stop(1)
  }
}
