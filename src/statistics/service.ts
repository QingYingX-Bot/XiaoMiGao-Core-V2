import { timings } from './timings.js'
import { statisticsStart, eventTime } from './start.js'
import { deliveryPart } from './delivery.js'
import { Recovery } from './recovery.js'
import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { snapshot, hash } from './parser.js'
import { Media } from './media.js'
import { readObject, mergeConfig, defaultRoot } from '../../src/bootstrap/config-layout.js'
import { runtimePaths } from '../../src/bootstrap/paths.js'
import path from 'node:path'
import { pluginStatisticsParsers } from '../../src/bootstrap/plugin-manifests.js'
import { logDelivery, messageLine, receiveTiming, replyLogs, type CaptureTrace, type MessageCounts } from './log-counts.js'
import { logEnabled, writeLog } from '../core/log.js'
import { remainingCleanupMs } from '../core/resource-scope.js'
import util from '../core/util.js'

function settleWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    work.then(() => true, () => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(1, ms))
    }),
  ]).finally(() => { if (timer) clearTimeout(timer) })
}

export function settings(paths: any = runtimePaths()) {
  const config = mergeConfig(
    readObject(path.join(defaultRoot, 'statistics.yaml')),
    readObject(path.join(paths.config, 'statistics.yaml')),
  )
  for (const [v, max] of [
    [config.database.batch_size, 5000],
    [config.identity.group_refresh_hours, 720],
    [config.cache.overview_ttl, 86400],
    [config.cache.ranking_ttl, 86400],
    [config.database.busy_timeout_ms, 30000],
    [config.ranking.max_rows, 100],
    [config.ranking.trend_days, 365],
    [config.media.concurrency, 8],
    [config.media.max_file_mb, 128],
    [config.media.max_total_mb, 1048576],
    [config.media.min_free_mb, 1048576],
  ])
    if (!Number.isSafeInteger(v) || v < 1 || v > max) throw Error('Invalid statistics limit')
  if (
    !['metadata', 'selective', 'full'].includes(config.media.mode) ||
    !Array.isArray(config.media.hosts) ||
    !Array.isArray(config.media.types) ||
    ![...config.media.hosts, ...config.media.types].every((x) => typeof x === 'string' && x.trim()) ||
    !['image', 'text'].includes(config.ranking.format)
  )
    throw Error('Invalid media policy')
  for (const v of [
    config.enabled,
    ...Object.values(config.capture),
    ...Object.values(config.policy),
    config.logging.private_content,
    config.ranking.avatar,
    config.cache.enabled,
  ])
    if (typeof v !== 'boolean') throw Error('Invalid statistics switch')
  new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone })
  const hours = config.database.backup_hours
  if (!Number.isInteger(hours) || hours < 0 || hours > 720) throw Error('Invalid backup interval')
  statisticsStart(config.start_at)
  return config
}
export class Statistics {
  config: any
  paths: any
  parsers: any
  dir: string
  recovery: any
  writes: Set<any>
  cache: any
  pending: Map<any, any>
  readonly startAt: number
  get waitingForStart() {
    return Date.now() < this.startAt
  }
  private backupTimer?: ReturnType<typeof setInterval>
  private receipts = new Map<number, MessageCounts>()
  markDequeued(id: number) {
    const trace = this.receipts.get(id)?.trace
    if (trace && trace.dequeued == null) trace.dequeued = Date.now()
  }
  takeCounts(id: number, log?: { origin?: string; dispatch?: number; admission?: number; reason?: string }) {
    const row = this.receipts.get(id)
    this.receipts.delete(id)
    if (row && log && logEnabled('info', 'Stats')) {
      const line = messageLine(row, false, log.reason)
        + (log.dispatch == null ? '' : receiveTiming(row.trace, log.dispatch, log.admission ?? 0))
      writeLog('info', 'Stats', log.origin ? [log.origin, line] : [line])
    }
    return row
  }
  serial: number
  revision: number
  revisions: Map<any, any>
  cacheMetrics: { hits: number; misses: number; errors: number; rejected: number }
  failed: number
  epoch: string
  media: any
  worker: Worker | undefined
  dead?: boolean
  draining?: boolean
  closing?: boolean
  offline?: boolean
  build?: any
  shutdown?: Promise<any>
  shutdownTimeoutMs = 2200

  constructor(paths: any = runtimePaths(), cache: any, config: any = settings(paths), parsers: any = pluginStatisticsParsers()) {
    this.startAt = statisticsStart(config.start_at)
    this.config = config
    this.paths = paths
    this.parsers = parsers
    this.dir = path.dirname(paths.pending)
    this.recovery = new Recovery(this.dir)
    this.writes = new Set()
    this.cache = cache
    this.pending = new Map()
    this.serial = 0
    this.revision = 0
    this.revisions = new Map()
    this.cacheMetrics = { hits: 0, misses: 0, errors: 0, rejected: 0 }
    this.failed = 0
    this.epoch = randomUUID()
    this.media = new Media(this.dir, config.media, (d: any) => this.safe('media', d))
  }
  async start() {
    if (!this.config.enabled) return
    const worker = (this.worker = new Worker(new URL('../storage/sqlite/worker.js', import.meta.url), {
      workerData: { dir: this.dir, config: this.config, parsers: this.parsers },
      execArgv: [],
    }))
    const ready: any = Promise.withResolvers()
    this.pending.set(0, ready)
    worker.on('message', ({ id, result, error }) => {
      const p = this.pending.get(id)
      this.pending.delete(id)
      if (error) p?.reject(Error(error))
      else p?.resolve(result)
    })
    const fail = (err: any) => {
      this.dead = true
      for (const p of this.pending.values()) p.reject(err)
      this.pending.clear()
    }
    worker.on('error', fail)
    worker.on('exit', () => fail(Error('Statistics worker exited')))
    await ready.promise
    await this.recovery.recover(async (op: any, data: any) => {
      const result: any = await this.call(op, data)
      if (op === 'capture' && result?.id && !result.duplicate)
        await this.call('process', {
          id: result.id,
          reason: 'recovered',
          result: 'ignored',
          request: 'recovered-' + data.request,
        })
    })
    await this.call('settle')
    const hours = this.config.database.backup_hours
    if (hours && !this.offline && !this.draining) {
      this.backupTimer = setInterval(() => {
        if (this.draining || this.dead || this.waitingForStart || this.build || this.pending.size || this.writes.size) return
        void this.call('backup', { automatic: true }).catch(() => writeLog('warn', 'Stats', ['自动备份未完成，请检查可用空间与备份目录']))
      }, hours * 3600000)
      this.backupTimer.unref()
    }
    if (
      !this.offline &&
      this.config.media.mode !== 'metadata' &&
      this.paths.config === runtimePaths().config
    ) {
      for (const row of await this.call('retryMedia'))
        this.media.enqueue(row.message_id, [JSON.parse(row.metadata_json)], row.attachment_index)
    }
    if (this.recovery.count) console.error('[Stats] 未恢复的统计记录', this.recovery.count)
  }
  call(op: any, data?: any): Promise<any> {
    if (!this.worker || this.dead || this.closing) return Promise.reject(Error('Statistics unavailable'))
    if (this.pending.size >= 4096 && op !== 'close') return Promise.reject(Error('Statistics queue full'))
    const id = ++this.serial,
      p: any = Promise.withResolvers()
    p.queuedAt = performance.now()
    p.op = op
    this.pending.set(id, p)
    try {
      const debug = (op === 'capture' || op === 'delivery' || op === 'process') && (logEnabled('debug', 'Stats') || logEnabled('info', 'Stats'))
      this.worker.postMessage({ id, op, data, debug })
    } catch (err) {
      this.pending.delete(id)
      p.reject(err)
    }
    return p.promise
  }
  safe(op: any, data?: any, trace?: CaptureTrace): Promise<any> {
    const work = this.write(op, data, trace)
    this.writes.add(work)
    return work.finally(() => this.writes.delete(work))
  }
  async write(op: any, data: any, trace?: CaptureTrace) {
    if (!this.config.enabled) return
    // Keep a durable, redacted copy until SQLite confirms the transaction.
    let file
    try {
      if (op !== 'media') {
        try {
          file = await this.recovery.save(op, data)
        } catch {
          this.failed++
          console.error('[Stats] 写前暂存失败，尝试直接入库')
        }
      }
      if (this.draining && op !== 'media' && this.closing) throw Error('Draining')
      if (trace) trace.writing = Date.now()
      const r = await this.call(op, data)
      if (trace) trace.stored = Date.now()
      if (op !== 'media') this.invalidate(op === 'process' ? r : data)
      if (file)
        try {
          await this.recovery.acknowledge(file)
        } catch {
          this.failed++
        }
      return r
    } catch (err) {
      this.failed++
      const kind = op === 'delivery' ? '发送' : op === 'process' && data.commandText ? '命令' : op === 'media' ? '媒体' : '消息'
      writeLog('warn', 'Stats', [`${kind}统计写入失败 · ${(err as any).code || '存储异常'}`])
      if (file) this.recovery.retain(file)
      else
        try {
          this.recovery.retain(await this.recovery.save(op, data))
        } catch {
          console.error('[Stats] 应急写入也失败，请检查磁盘与目录权限')
        }
    }
  }
  async capture(meta: any, input: any) {
    if (!this.config.enabled || !input || this.waitingForStart || this.draining || this.closing) return
    const start = Date.now()
    let event = input
    if (!event.normalized) {
      const source = String(meta?.source || meta?.adapter || event.source || '')
      const parser = this.parsers.find((item: any) => item.source === source)
      if (!parser) return
      const loaded = await import(parser.file)
      if (typeof loaded.normalizeRaw !== 'function') return
      event = await loaded.normalizeRaw(input, meta)
      if (!event) return
    }
    // Reject delayed pre-start events before the recovery inbox or media queue sees them.
    if (this.startAt) {
      const at = event.at ?? event.receivedAt ?? Date.now()
      if (at < this.startAt || eventTime(event.timestamp ?? event.message?.timestamp, at) < this.startAt) return
    }
    const rawScene = event.scene || event.message?.scene || 'private'
    const scene = rawScene === 'channel' ? 'guild_channel' : rawScene
    if (event.type === 'message') {
      if (!this.config.capture[scene]) return
    } else if (!this.config.capture.notices) return
    const normalized = {
      ...event,
      normalized: true,
      ...(event.requireDispatch || meta?.requireDispatch ? { requireDispatch: true } : {}),
      source: event.source || meta?.source || meta?.adapter || 'unknown',
      account: {
        ...(event.account || {}),
        ...(meta?.app !== undefined ? { app: meta.app } : {}),
        ...(meta?.bot !== undefined ? { bot: meta.bot } : {}),
        ...(meta?.self !== undefined ? { self: meta.self } : {}),
        ...(meta?.nickname !== undefined ? { nickname: meta.nickname } : {}),
      },
      meta: { ...(event.meta || {}), ...(meta || {}) },
      at: event.at ?? event.receivedAt ?? Date.now(),
    }
    let safe
    try {
      safe = snapshot(normalized)
    } catch {
      this.failed++
      console.error('[Stats] 无法序列化事件')
      return
    }
    const data = {
      ...safe.raw,
      redacted: safe.redacted,
      request: normalized.request || randomUUID(),
    }
    const trace: CaptureTrace | undefined = normalized.requireDispatch && (timings.hasSubscribers || logEnabled('debug', 'Stats') || logEnabled('info', 'Stats'))
      ? { start, queued: Date.now() } : undefined
    const result = await this.safe('capture', data, trace)
    if (trace?.stored != null && trace.writing != null && trace.queued != null && timings.hasSubscribers)
      timings.publish({ 暂存: trace.writing - trace.queued, 入库: trace.stored - trace.writing, 入站归档: trace.stored - trace.start })
    if (trace && result?.counts) {
      trace.ready = Date.now()
      result.counts.trace = trace
    }
    if (result?.duplicate) writeLog('debug', 'Stats', ['重复消息 · 未重复计数'])
    if (result?.counts) {
      if (normalized.requireDispatch) {
        // Bound snapshots for events dropped by the adapter before dispatch.
        if (this.receipts.size >= 4096) this.receipts.delete(this.receipts.keys().next().value!)
        this.receipts.set(result.id, result.counts)
      }
      delete result.counts
    }
    if (
      result?.id &&
      !result.duplicate &&
      !this.closing &&
      !this.draining &&
      this.config.media.mode !== 'metadata'
    ) {
      const attachments: any[] = []
      const walk = (parts: any, depth = 0) => {
        if (!Array.isArray(parts) || depth > 32) return
        for (const part of parts) {
          if (!part || typeof part !== 'object') continue
          if (part.attachment) attachments.push(part.attachment)
          if (Array.isArray(part.children)) walk(part.children, depth + 1)
          if (Array.isArray(part.elements)) walk(part.elements, depth + 1)
        }
      }
      walk(normalized.message?.parts)
      this.media.enqueue(result.id, attachments)
    }
    return result
  }
  async delivery(meta: any, results: any, original: any, parts: any) {
    const deliveryScene = meta.scene === 'channel' ? 'guild_channel' : (meta.scene || 'group')
    if (this.waitingForStart || this.draining || this.closing || !this.config.enabled || !this.config.capture.outgoing || !this.config.capture[deliveryScene]) return
    const request = randomUUID()
    const at = Date.now()
    const timing = replyLogs.getStore()
    const origin = util.formatOrigin(meta?.source || meta?.adapter, meta?.bot ?? meta?.self, true)
    const sourceParts = Array.isArray(parts) ? parts : [parts]
    for (const [index, result] of results.entries()) {
      const msg = sourceParts[index] ?? original
      const content =
        typeof msg === 'string'
          ? msg
          : Array.isArray(msg)
            ? msg.map(x => (typeof x === 'string' ? x : x?.text || '')).join('')
            : msg?.text || ''
      const messageParts = (Array.isArray(msg) ? msg : [msg]).map(deliveryPart)
      const event = {
        normalized: true,
        source: meta.source || meta.adapter || 'unknown',
        type: 'message',
        scene: meta.scene || (meta.group ? 'group' : 'private'),
        conversation: meta.target,
        conversationName: meta.groupName,
        out: true,
        origin: meta.origin || 'proactive',
        replyTo: meta.replyTo,
        index,
        request: request + '-' + index,
        at,
        account: {
          app: meta.app,
          bot: meta.bot,
          self: meta.self,
          nickname: meta.nickname,
        },
        meta: { ...meta },
        sender: { id: 'self', isSelf: true, nickname: meta.nickname },
        message: {
          id: result.id,
          content,
          parts: messageParts,
          timestamp: at,
        },
        result: {
          id: result.id,
          status: result.status,
          apiCode: result.apiCode,
          audit_id: result.audit_id,
        },
        ms: meta.ms,
        plugin: meta.plugin || (meta.origin === 'reply' ? timing?.plugin : undefined),
      }
      const { raw, redacted } = snapshot({ message: event.message, meta: event.meta })
      const saved = await this.safe('delivery', { ...event, ...raw, redacted })
      if (saved?.counts) logDelivery(saved.counts, origin)
    }
    if (timing) {
      timing.archiveMs = (timing.archiveMs ?? 0) + Date.now() - at
      if (Number.isFinite(meta.ms)) timing.adapterMs = (timing.adapterMs ?? 0) + meta.ms
    }
  }
  async admit(id: any) {
    if (this.draining || this.closing) return
    try {
      const counts = this.receipts.get(id)
      const row: any = await this.call('admit', { id, debug: counts?.scene === 'group' })
      if (counts && row?.group) Object.assign(counts, row.group)
      if (row) this.invalidate(row)
      return row?.preview
    } catch {
      this.failed++
      // Dispatch still has a durable final process record which projects pending rows.
      this.invalidate()
    }
  }
  process(data: any) {
    this.receipts.delete(data.id)
    if (this.draining || this.closing) return Promise.resolve()
    return this.safe('process', { ...data, request: randomUUID() })
  }
  invalidate(e?: any) {
    const bot = e?.bot ?? e?.account?.bot ?? e?.meta?.bot,
      group = e?.target ?? e?.conversation ?? e?.message?.conversation
    if (!bot || this.revisions.size > 8192) {
      this.revision++
      this.revisions.clear()
      return
    }
    for (const k of ['*', String(bot), group ? bot + '/' + group : bot + '/all'])
      this.revisions.set(k, (this.revisions.get(k) || 0) + 1)
  }
  revisionFor({ account, group }: any) {
    const get = (k: any) => this.revisions.get(k) || 0
    return [
      this.revision,
      !account ? get('*') : group ? get(account + '/' + group) : get(String(account)),
      group ? get(account + '/all') : 0,
    ].join('.')
  }
  identityAliases() {
    try {
      const value = (globalThis as any).Bot?.statisticsIdentityAliases
      const pairs = typeof value === 'function' ? value() : []
      return Array.isArray(pairs) ? pairs : []
    } catch {
      return []
    }
  }
  async query(op: any, options: any = {}) {
    const aliases = op === 'rank'
      ? (Array.isArray(options?.identityAliases) ? options.identityAliases : this.identityAliases())
      : undefined
    const request = aliases ? { ...options, identityAliases: aliases } : options
    const key = [
      op,
      this.epoch,
      hash(
        JSON.stringify([
          request,
          new Intl.DateTimeFormat('sv-SE', {
            timeZone: options.mode === 'water' ? 'Asia/Shanghai' : this.config.timezone,
          }).format(Date.now()),
        ]),
      ),
    ]
    const cached = this.config.cache.enabled && this.cache && !this.pending.size && !this.writes.size
    if (cached) {
      try {
        const entry = await this.cache.get(key)
        if (entry?.revision === this.revisionFor(options) && !this.pending.size && !this.writes.size) {
          this.cacheMetrics.hits++
          return entry.value
        }
        this.cacheMetrics.misses++
      } catch {
        this.cacheMetrics.errors++
      }
    }
    const revision = this.revisionFor(options),
      value = await this.call(op, request)
    if (cached && revision === this.revisionFor(options))
      try {
        const saved = await this.cache.set(
          key,
          { revision, value },
          { ttl: op === 'overview' ? this.config.cache.overview_ttl : this.config.cache.ranking_ttl },
        )
        if (!saved) this.cacheMetrics.rejected++
      } catch (err) {
        if ((err as any).message?.includes('oversized')) this.cacheMetrics.rejected++
        else this.cacheMetrics.errors++
      }
    return value
  }
  overview(o: any) {
    return this.query('overview', o)
  }
  async waterAdmin(options: any) {
    const aliases = Array.isArray(options?.identityAliases) ? options.identityAliases : this.identityAliases()
    const n = await this.call('waterAdmin', { ...options, identityAliases: aliases })
    if (n) this.invalidate()
    return n
  }
  async waterDedupe(options: any = {}) {
    const aliases = Array.isArray(options?.identityAliases) ? options.identityAliases : this.identityAliases()
    const n = await this.call('waterDedupe', { identityAliases: aliases })
    if (n) this.invalidate()
    return n
  }
  rank(o: any) {
    return this.query('rank', o)
  }
  lookupTarget(o: any) {
    return this.call('lookupTarget', o)
  }
  accountReport(account?: string) {
    return this.call('accountReport', { account })
  }
  robots(o: any) {
    return this.query('robotStats', o)
  }
  commands(o: any) {
    return this.query('commandStats', o)
  }
  /** 渲染明细写入：best-effort，不阻塞渲染，也不走恢复日志 */
  renderEvent(data: any) {
    if (!this.config.enabled || !this.worker || this.dead || this.waitingForStart || this.draining || this.closing || data?.ts < this.startAt) return Promise.resolve()
    return this.call('renderEvent', data).catch(() => {})
  }
  /** 渲染统计查询（明细表直接聚合，不做缓存以免看到旧数据） */
  renderStats(o: any) {
    return this.call('renderStats', o)
  }
  group(o: any) {
    return this.rank(o)
  }
  trend(o: any) {
    return this.rank({ ...o, mode: 'trend', range: this.config.ranking.trend_days })
  }
  member(o: any) {
    return this.rank(o)
  }
  bot(o: any) {
    return this.rank({ ...o, mode: 'bot' })
  }
  dashboard() {
    return this.call('dashboard')
  }
  async monitor() {
    if (!this.worker || this.dead) return { offline: true }
    const queue = this.pending.size
    const oldestMs = Math.round(performance.now() - (this.pending.values().next().value?.queuedAt ?? performance.now()))
    return { queue, oldestMs, recovery: this.recovery.count, writeErrors: this.failed, ...await this.call('monitor') }
  }
  async health() {
    return this.worker && !this.dead
      ? {
          ...(await this.call('health')),
          cache: { ...this.cacheMetrics },
          queue: this.pending.size,
          writing: this.writes.size,
          oldestMs: Math.max(0, Math.round(performance.now() - (this.pending.values().next().value?.queuedAt ?? performance.now()))),
          recovery: this.recovery.count,
          writeErrors: this.failed,
        }
      : { enabled: this.config.enabled, offline: true }
  }
  async rebuild(o: any = {}): Promise<any> {
    const config: any = this.paths.config === runtimePaths().config ? settings(this.paths) : this.config
    if (this.build) throw Error('统计正在重算')
    this.build = this.call('rebuild', { ...o, policy: config.policy, timezone: config.timezone })
    const r: any = await this.build.finally(() => {
      this.build = null
    })
    this.config.policy = r.policy
    this.config.timezone = r.timezone
    this.revision++
    return r
  }
  async close() {
    if (this.shutdown) return this.shutdown
    this.shutdown = this.drain()
    return this.shutdown
  }
  private async waitWrites(cap: number, remaining: () => number) {
    while (this.writes.size && remaining() > 0) {
      const done = await settleWithin(Promise.allSettled([...this.writes]), Math.min(cap, remaining()))
      if (!done) break
    }
  }
  async drain() {
    clearInterval(this.backupTimer)
    if (!this.worker || this.dead || this.closing) return
    this.draining = true
    const budget = Math.max(0, remainingCleanupMs(this.shutdownTimeoutMs) - 80)
    const started = performance.now()
    const remaining = () => Math.max(0, budget - (performance.now() - started))
    // Persist accepted writes first, but never let a stuck writer consume the
    // framework's whole shutdown budget. Unacknowledged writes still live in
    // the recovery journal and replay idempotently on the next start.
    await this.waitWrites(Math.min(500, budget * 0.35), remaining)
    if (remaining() > 0) {
      const mediaBudget = Math.min(350, Math.max(1, remaining() * 0.5))
      await settleWithin(this.media.close(Math.min(150, mediaBudget)), mediaBudget)
    }
    await this.waitWrites(Math.min(300, budget * 0.2), remaining)
    const backups = [...this.pending.values()].filter((p) => p.op === 'backup').map((p) => p.promise)
    if (backups.length && remaining() > 0)
      await settleWithin(Promise.allSettled(backups), Math.min(1000, remaining() * 0.5))
    if (!this.worker || this.dead) { this.closing = true; return }
    const worker = this.worker
    if (remaining() <= 0) {
      this.closing = true
      this.dead = true
      void worker.terminate().catch(() => {})
      return
    }
    const close = this.call('close')
    this.closing = true
    const settled = await settleWithin(close, Math.max(1, remaining() - 40))
    if (settled) return
    this.dead = true
    writeLog('debug', 'Stats', ['统计关闭超时，已结束 worker'])
    await settleWithin(worker.terminate().catch(() => {}), Math.max(20, Math.min(200, remaining())))
  }
}
