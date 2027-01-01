import { runtimePaths } from '../../src/bootstrap/paths.js'
import { envValue } from '../../src/bootstrap/env.js'
import { redisIdentity } from '../storage/identity.js'
/**
 * Redis 客户端
 * 连接真实 Redis；本机地址连接失败时尝试拉起本地 redis-server；
 * 仍失败则按 cfg.redis.redis_fallback 决定降级为内存实现（未实现的命令抛出错误并告警一次）或退出。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import cfg from './config/index.js'
import { getLogProcess, logger } from './log.js'
import util from './util.js'

/** ============ 内存降级实现 ============ */
import { memoryRedis, MemoryRedis } from '../storage/memory.js'
import { LightRedis } from './redis-light.js'
export { memoryRedis } from '../storage/memory.js'

/** ============ 真实客户端封装（兼容 TRSS 的 Redis 类行为） ============ */
export class Redis {
  opts: any
  redis: any
  err: any
  lock = false
  exit?: boolean
  private hasConnected = false
  private errAt = 0

  constructor(opts: any, exit?: boolean) {
    this.opts = opts
    this.exit = exit
  }

  private async ensureClient() {
    if (this.redis) return this.redis
    const role = getLogProcess()
    if (role === 'stats' || role === 'icqq' || role === 'qqbot') {
      this.redis = new LightRedis({
        host: this.opts?.socket?.host,
        port: this.opts?.socket?.port,
        username: this.opts?.username,
        password: this.opts?.password,
        database: this.opts?.database,
      })
    } else {
      const { createClient } = await import('redis')
      this.redis = createClient({
        ...this.opts,
        socket: {
          ...this.opts.socket,
          // 首次连接失败时交给 start()；运行时由 node-redis 在原客户端上重连。
          reconnectStrategy: (retries: number) =>
            this.hasConnected ? Math.min(250 * 2 ** retries, 5000) : false,
        },
      })
    }
    this.redis.class = this
    this.redis.on('error', this.onerror)
    this.redis.on('ready', () => {
      if (this.hasConnected && this.errAt) util.makeLog('mark', 'Redis 连接已恢复', 'Redis')
      this.hasConnected = true
      this.errAt = 0
    })
    return this.redis
  }

  async connect(force?: boolean) {
    if (this.lock && !force) return
    this.lock = true

    try {
      const client = await this.ensureClient()
      await client.connect()
    } catch (err) {
      try { await this.redis?.disconnect?.() } catch {}
      this.err = err
      this.lock = false
      if (!force) return this.start()
      return false
    }

    this.lock = false
    return this.redis
  }

  async start(): Promise<any> {
    const host = this.opts.socket.host
    if (!['127.0.0.1', 'localhost', '::1'].includes(String(host))) {
      util.makeLog('error', `连接 ${host} 失败，请确认连接地址正确`, 'Redis')
      if (this.exit) return (globalThis as any).Bot?.exit?.()
      return false
    }

    if (cfg.redis.auto_start !== true) return false
    const cmd = String(cfg.redis.path || 'redis-server')
    let pathOk = await util.cmdPath(cmd.split(' ')[0])
    // Installation is an explicit administrator action.
    if (pathOk) {
      util.makeLog('info', `正在启动 ${cmd} --port ${this.opts.socket.port}`, 'Redis')
      const directory = runtimePaths().redis
      await fs.mkdir(directory, { recursive: true })
      const proc: any = spawn(cmd, ['--bind', '127.0.0.1', '--port', String(this.opts.socket.port), '--dir', directory, '--appendonly', 'yes'], { shell: false })
        .on('error', err => {
          util.makeLog('error', ['启动错误', err], 'Redis')
          proc.exit = true
        })
        .on('exit', () => (proc.exit = true))
      proc.stdout?.on('data', (data: any) => util.makeLog('info', String(data).trim(), 'Redis'))
      proc.stderr?.on('data', (data: any) => util.makeLog('error', String(data).trim(), 'Redis'))

      const owner = (globalThis as any).Bot?.lifecycle
      owner?.resources.defer('redis child', async () => {
        const { stopChild } = await import('./process-child.js')
        if ((this.redis as any)?.process !== proc) await stopChild(proc)
      })
      for (let i = 0; i < 15; i++) {
        if (owner?.signal.aborted) break
        await util.sleep(1000)
        if (proc.exit) break
        const ret = await this.connect(true)
        if (ret) {
          ;(this.redis as any).process = proc
          return ret
        }
      }
      await (await import('./process-child.js')).stopChild(proc)
    }

    util.makeLog('error', `连接失败：${this.err?.message || this.err}`, 'Redis')
    util.makeLog(
      'error',
      `        本机没有可用的 Redis：装一个（apt install redis-server / 或用 redis.yaml → path 指定路径），` +
        `或把 config/redis.yaml → redis_fallback 设为 true 用内存实现（数据重启后丢失）`,
      'Redis',
    )
    if (this.exit) return (globalThis as any).Bot?.exit?.()
    return false
  }

  onerror = (err: any) => {
    // 首次连接失败由 connect()/start() 处理。
    if (!this.hasConnected) return
    const now = Date.now()
    if (now - this.errAt > 10000) {
      this.errAt = now
      util.makeLog('error', `连接中断，正在尝试重连：${err?.message || err}`, 'Redis')
    }
  }
}

/** 注入全局 redis */
export function redisFailureKind(error: any): string {
  const message = String(error?.message || '')
  if (/NOAUTH|WRONGPASS|AUTH|NOPERM/i.test(message)) return '认证或权限失败，请核对 Redis 用户名和密码'
  if (error?.code === 'ECONNREFUSED') return '连接被拒绝，请核对地址、端口和服务状态'
  if (/timeout/i.test(message) || error?.code === 'ETIMEDOUT') return '连接超时'
  return '连接失败，请核对 Redis 服务配置'
}
export async function redisInit(): Promise<any> {
  if (envValue('MIGAO_REDIS') === 'memory') {
    util.makeLog('warn', 'MIGAO_REDIS=memory，使用内存实现', 'Redis')
    return ((globalThis as any).redis = memoryRedis())
  }

  const rc = cfg.redis
  const connection = new Redis(
    {
      socket: { host: rc.host, port: Number(rc.port) },
      username: rc.username || undefined,
      password: rc.password || undefined,
      database: Number(rc.db) || 0,
      // 断线时让调用及时失败，避免统计与重启指令一直等待、写入队列持续增长。
      disableOfflineQueue: true,
    },
    false,
  )
  const client: any = await connection.connect()

  if (client) {
    client.storageIdentity = redisIdentity(rc)
    util.makeLog('info', `已连接 redis://${rc.host}:${rc.port}/${rc.db || 0}`, 'Redis')
    return ((globalThis as any).redis = client)
  }

  util.makeLog('warn', redisFailureKind(connection.err), 'Redis')
  if (['127.0.0.1', 'localhost', '::1'].includes(String(rc.host)) && (rc.redis_fallback ?? true)) {
    util.makeLog('warn', '使用内存降级实现，数据重启后丢失（config/redis.yaml → redis_fallback）', 'Redis')
    return ((globalThis as any).redis = memoryRedis())
  }

  util.makeLog('error', '无法连接且未开启内存降级，进程退出', 'Redis')
  throw new Error('Redis unavailable and memory fallback disabled')
}

export { MemoryRedis }
export default redisInit
