import { connectRpc, RpcConnection } from '../adapters/ipc.js'
import { hostPaths } from '../adapters/paths.js'
import { runtimePaths } from '../../src/bootstrap/paths.js'
import path from 'node:path'
import { settings } from './settings.js'
import { statisticsStart } from './start.js'

type Aliases = () => any[] | undefined

/** Core/adapter-side client for the standalone statistics process. */
export class RemoteStatistics {
  config: any
  readonly paths: any
  readonly dir: string
  readonly startAt: number
  readonly role: 'core' | 'adapter'
  private aliases?: Aliases
  private connection?: RpcConnection
  private connecting?: Promise<void>
  private closed = false
  private timer?: ReturnType<typeof setTimeout>
  dead = false
  failed = 0
  cacheMetrics = { hits: 0, misses: 0, errors: 0, rejected: 0 }

  constructor(options: { role: 'core' | 'adapter'; paths?: any; aliases?: Aliases; config?: any } = { role: 'core' }) {
    this.paths = options.paths ?? runtimePaths()
    this.dir = path.dirname(this.paths.pending)
    this.role = options.role
    this.aliases = options.aliases
    this.config = options.config ?? settings(this.paths)
    this.startAt = statisticsStart(this.config.start_at)
  }

  get waitingForStart() {
    return Date.now() < this.startAt
  }

  get enabled() {
    return Boolean(this.config?.enabled)
  }

  get offline() {
    return !this.connection || this.connection.isClosed
  }

  private schedule() {
    if (this.closed || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.ensureConnected().catch(() => {})
    }, 1000)
    this.timer.unref?.()
  }

  private async ensureConnected(): Promise<RpcConnection> {
    if (this.connection && !this.connection.isClosed) return this.connection
    if (this.closed) throw new Error('Statistics client closed')
    if (this.connecting) {
      await this.connecting
      if (this.connection && !this.connection.isClosed) return this.connection
    }
    const paths = hostPaths('stats', this.paths)
    const work = (async () => {
      const connection = await connectRpc({
        socketPath: paths.socket,
        tokenFile: paths.token,
        role: this.role,
        source: this.role === 'adapter' ? 'adapter' : 'core',
        timeoutMs: 5000,
      })
      connection.once('close', () => {
        if (this.connection === connection) this.connection = undefined
        this.schedule()
      })
      this.connection = connection
      this.dead = false
    })()
    this.connecting = work.finally(() => { this.connecting = undefined })
    try {
      await this.connecting
    } catch (error) {
      this.schedule()
      throw error
    }
    return this.connection!
  }

  async start(): Promise<void> {
    try { await this.ensureConnected() } catch { this.schedule() }
  }

  private async request(method: string, params?: any, timeoutMs = 30000, attempts = 2): Promise<any> {
    let lastError: unknown
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const connection = await this.ensureConnected()
        return await connection.request(method, params, timeoutMs)
      } catch (error) {
        lastError = error
        if (this.connection?.isClosed) this.connection = undefined
        this.failed++
        if (this.closed) break
        if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 250))
      }
    }
    throw lastError
  }

  private async write(method: string, params?: any, timeoutMs = 8000, attempts = 2): Promise<any> {
    if (!this.config?.enabled) return undefined
    try { return await this.request(method, params, timeoutMs, attempts) }
    catch { return undefined }
  }

  capture(meta: any, input: any) { return this.write('capture', { meta, input }, 15000, 2) }
  delivery(meta: any, results: any, original: any, parts: any) { return this.write('delivery', { meta, results, original, parts }, 10000, 1) }
  admit(id: any) { return this.write('admit', { id }, 3000, 1) }
  process(data: any) { return this.write('process', { data }, 5000, 2) }
  markDequeued(id: any) { return this.write('markDequeued', { id }, 1000, 1) }
  takeCounts(id: any, log?: any) { return this.write('takeCounts', { id, log }, 1000, 1) }
  logStats(origin: any, line: string) { return this.write('logStats', { origin, line }, 1000, 1) }
  renderEvent(data: any) { return this.write('renderEvent', { data }, 5000, 1) }
  async hostMetrics() {
    if (this.offline) return { offline: true }
    try { return await this.request('host.metrics', undefined, 2500) } catch { return { offline: true } }
  }

  private query(method: string, options: any = {}, withAliases = false) {
    const params = withAliases ? { ...options, identityAliases: this.aliases?.() ?? [] } : options
    return this.request(method, params)
  }

  overview(o: any) { return this.query('overview', o) }
  rank(o: any) { return this.query('rank', o, true) }
  waterOverview(o: any) { return this.query('waterOverview', o, true) }
  waterMembers(o: any) { return this.query('waterMembers', o, true) }
  waterMember(o: any) { return this.query('waterMember', o, true) }
  waterGroups(o: any) { return this.query('waterGroups', o, true) }
  waterGroup(o: any) { return this.query('waterGroup', o, true) }
  waterScope(o: any) { return this.query('waterScope', o, true) }
  waterVisibility(o: any) { return this.query('waterVisibility', o, true) }
  lookupTarget(o: any) { return this.query('lookupTarget', o) }
  accountReport(account?: string) { return this.query('accountReport', { account }) }
  robots(o: any) { return this.query('robots', o) }
  commands(o: any) { return this.query('commands', o) }
  renderStats(o: any) { return this.query('renderStats', o) }
  group(o: any) { return this.rank(o) }
  trend(o: any) { return this.rank({ ...o, mode: 'trend', range: this.config.ranking?.trend_days }) }
  member(o: any) { return this.rank(o) }
  bot(o: any) { return this.rank({ ...o, mode: 'bot' }) }
  dashboard() { return this.query('dashboard') }
  async waterAdmin(options: any) { return this.query('waterAdmin', { ...options, identityAliases: this.aliases?.() ?? [] }, false) }
  async waterDedupe() { return this.query('waterDedupe', { identityAliases: this.aliases?.() ?? [] }, false) }
  async monitor() {
    if (this.offline) return { offline: true }
    try { return await this.request('monitor', undefined, 5000) } catch { return { offline: true } }
  }
  async health() {
    if (this.offline) return { enabled: this.config?.enabled, offline: true }
    try { return await this.request('health', undefined, 5000) } catch { return { enabled: this.config?.enabled, offline: true } }
  }
  async rebuild(o: any = {}) { return this.request('rebuild', o, 120000) }

  async close(): Promise<void> {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    const connection = this.connection
    this.connection = undefined
    connection?.destroy()
  }
}
