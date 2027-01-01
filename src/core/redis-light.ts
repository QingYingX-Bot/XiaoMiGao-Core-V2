import net from 'node:net'
import { EventEmitter } from 'node:events'

/**
 * 轻量 Redis (RESP2) 客户端：
 * Adapter / Stats 宿主只需要仓储缓存的 GET/SET/DEL/GETDEL/TTL/SET NX EX 等命令，
 * 用这个实现替代每个子进程都加载完整 node-redis 包，Core 仍保留完整 node-redis。
 */

const CRLF = '\r\n'

class ReplyError extends Error {
  override name = 'RedisReplyError'
}

function encodeCommand(args: any[]): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`)]
  for (const arg of args) {
    const value = Buffer.isBuffer(arg) ? arg : Buffer.from(String(arg ?? ''))
    parts.push(Buffer.from(`$${value.length}\r\n`), value, Buffer.from(CRLF))
  }
  return Buffer.concat(parts)
}

class RespParser {
  private buffer: Buffer = Buffer.alloc(0)

  feed(chunk: Buffer): any[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    const out: any[] = []
    while (this.buffer.length) {
      const parsed = this.parseAt(0)
      if (!parsed) break
      out.push(parsed.value)
      this.buffer = this.buffer.subarray(parsed.next)
    }
    return out
  }

  private parseAt(index: number): { value: any; next: number } | undefined {
    if (index >= this.buffer.length) return undefined
    const marker = this.buffer[index]
    const lineEnd = this.buffer.indexOf(CRLF, index + 1)
    if (lineEnd < 0) return undefined
    const line = this.buffer.subarray(index + 1, lineEnd).toString('utf8')
    const after = lineEnd + 2
    if (marker === 43) return { value: line, next: after } // +
    if (marker === 45) return { value: new ReplyError(line), next: after } // -
    if (marker === 58) return { value: Number(line), next: after } // :
    if (marker === 36) {
      const length = Number(line)
      if (!Number.isFinite(length) || length < 0) return { value: null, next: after }
      const end = after + length
      if (this.buffer.length < end + 2) return undefined
      return { value: this.buffer.subarray(after, end).toString('utf8'), next: end + 2 }
    }
    if (marker === 42) {
      const count = Number(line)
      if (!Number.isFinite(count) || count < 0) return { value: null, next: after }
      let cursor = after
      const values: any[] = []
      for (let i = 0; i < count; i++) {
        const item = this.parseAt(cursor)
        if (!item) return undefined
        values.push(item.value)
        cursor = item.next
      }
      return { value: values, next: cursor }
    }
    // 未知响应类型按单行文本处理，避免连接卡死
    return { value: line, next: after }
  }
}

export interface LightRedisOptions {
  host?: string
  port?: number
  username?: string
  password?: string
  database?: number
  connectTimeoutMs?: number
  commandTimeoutMs?: number
}

export class LightRedis extends EventEmitter {
  private socket?: net.Socket
  private parser = new RespParser()
  private pending: Array<{ resolve: (v: any) => void; reject: (e: any) => void; timer?: NodeJS.Timeout; settled: boolean }> = []
  private ready = false
  private closing = false
  private connecting?: Promise<LightRedis>
  private everReady = false
  private reconnectTimer?: NodeJS.Timeout
  private reconnectAttempts = 0
  private readonly host: string
  private readonly port: number
  private readonly username?: string
  private readonly password?: string
  private readonly database: number
  private readonly connectTimeoutMs: number
  private readonly commandTimeoutMs: number
  class?: any
  process?: any

  constructor(options: LightRedisOptions = {}) {
    super()
    this.host = String(options.host || '127.0.0.1')
    this.port = Number(options.port) || 6379
    this.username = options.username || undefined
    this.password = options.password || undefined
    this.database = Number(options.database) || 0
    this.connectTimeoutMs = options.connectTimeoutMs ?? 5000
    this.commandTimeoutMs = options.commandTimeoutMs ?? 10000
  }

  get isOpen() {
    return Boolean(this.socket && !this.socket.destroyed)
  }

  get isReady() {
    return this.ready
  }

  connect(): Promise<LightRedis> {
    if (this.ready) return Promise.resolve(this)
    if (this.connecting) return this.connecting
    this.closing = false
    const work = this.openSocket()
    this.connecting = work
    return work.finally(() => {
      if (this.connecting === work) this.connecting = undefined
    })
  }

  private openSocket(): Promise<LightRedis> {
    return new Promise((resolve, reject) => {
      this.parser = new RespParser()
      this.clearReconnect()
      const socket = net.createConnection({ host: this.host, port: this.port })
      this.socket = socket
      let settled = false
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(this)
      }
      const timer = setTimeout(() => {
        const error = new Error('Redis connect timeout')
        socket.destroy(error)
        finish(error)
      }, this.connectTimeoutMs)
      timer.unref?.()

      socket.setNoDelay?.(true)
      socket.once('connect', async () => {
        try {
          if (this.password) {
            const auth = this.username ? ['AUTH', this.username, this.password] : ['AUTH', this.password]
            await this.request(auth, true)
          }
          if (this.database && this.database !== 0) await this.request(['SELECT', String(this.database)], true)
          if (settled) return
          this.ready = true
          this.everReady = true
          this.reconnectAttempts = 0
          finish()
          this.emit('ready')
        } catch (error) {
          socket.destroy(error as Error)
          finish(error as Error)
        }
      })
      socket.on('data', chunk => {
        for (const reply of this.parser.feed(chunk)) this.settle(reply)
      })
      socket.on('error', error => {
        if (!settled) finish(error)
        else if (this.everReady) this.emit('error', error)
      })
      socket.on('close', () => {
        clearTimeout(timer)
        const wasReady = this.ready
        this.ready = false
        if (this.socket === socket) this.socket = undefined
        this.rejectPending(new Error('Redis connection closed'))
        if (!settled) finish(new Error('Redis connection closed'))
        if (wasReady && !this.closing) this.scheduleReconnect()
      })
    })
  }

  private settle(reply: any) {
    const pending = this.pending.shift()
    if (!pending) return
    if (pending.settled) return
    pending.settled = true
    if (pending.timer) clearTimeout(pending.timer)
    if (reply instanceof Error) pending.reject(reply)
    else pending.resolve(reply)
  }

  private rejectPending(error: Error) {
    const pending = this.pending.splice(0)
    for (const item of pending) {
      if (item.settled) continue
      item.settled = true
      if (item.timer) clearTimeout(item.timer)
      item.reject(error)
    }
  }

  private clearReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
  }

  private scheduleReconnect() {
    if (this.closing || this.reconnectTimer) return
    const delay = Math.min(250 * 2 ** this.reconnectAttempts, 5000)
    this.reconnectAttempts++
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      if (this.closing) return
      void this.connect().catch(() => {
        if (!this.closing) this.scheduleReconnect()
      })
    }, delay)
    this.reconnectTimer.unref?.()
  }

  private request(args: string[], allowBeforeReady = false): Promise<any> {
    if (!allowBeforeReady && !this.ready) return Promise.reject(new Error('Redis client is not connected'))
    const socket = this.socket
    if (!socket || socket.destroyed) return Promise.reject(new Error('Redis client is not connected'))
    return new Promise((resolve, reject) => {
      const entry: { resolve: (v: any) => void; reject: (e: any) => void; timer?: NodeJS.Timeout; settled: boolean } = {
        resolve,
        reject,
        settled: false,
      }
      entry.timer = setTimeout(() => {
        if (entry.settled) return
        entry.settled = true
        reject(new Error('Redis command timeout'))
      }, this.commandTimeoutMs)
      entry.timer.unref?.()
      this.pending.push(entry)
      socket.write(encodeCommand(args), error => {
        if (!error || entry.settled) return
        entry.settled = true
        if (entry.timer) clearTimeout(entry.timer)
        const index = this.pending.indexOf(entry)
        if (index >= 0) this.pending.splice(index, 1)
        reject(error)
      })
    })
  }

  command(...args: any[]): Promise<any> {
    return this.request(args.map((arg) => String(arg)))
  }

  get(key: string): Promise<string | null> {
    return this.request(['GET', key])
  }

  getDel(key: string): Promise<string | null> {
    return this.request(['GETDEL', key])
  }

  set(key: string, value: any, options: { EX?: number; PX?: number; NX?: boolean; XX?: boolean } = {}): Promise<string | null> {
    const args = ['SET', key, value]
    if (options.EX != null) args.push('EX', String(options.EX))
    if (options.PX != null) args.push('PX', String(options.PX))
    if (options.NX) args.push('NX')
    if (options.XX) args.push('XX')
    return this.request(args)
  }

  del(...keys: string[]): Promise<number> {
    return this.request(['DEL', ...keys])
  }

  ttl(key: string): Promise<number> {
    return this.request(['TTL', key])
  }

  exists(...keys: string[]): Promise<number> {
    return this.request(['EXISTS', ...keys])
  }

  expire(key: string, seconds: number): Promise<number> {
    return this.request(['EXPIRE', key, String(seconds)])
  }

  ping(message?: string): Promise<string> {
    return this.request(message == null ? ['PING'] : ['PING', message])
  }

  info(section?: string): Promise<string> {
    return this.request(section ? ['INFO', section] : ['INFO'])
  }

  save(): Promise<string> {
    return this.request(['SAVE'])
  }

  eval(script: string, options: { keys?: string[]; arguments?: string[] } = {}): Promise<any> {
    const keys = options.keys || []
    const args = options.arguments || []
    return this.request(['EVAL', script, String(keys.length), ...keys, ...args])
  }

  async quit(): Promise<string> {
    if (this.ready) await this.request(['QUIT']).catch(() => undefined)
    await this.disconnect()
    return 'OK'
  }

  async disconnect(): Promise<void> {
    this.closing = true
    this.clearReconnect()
    this.ready = false
    const socket = this.socket
    this.socket = undefined
    if (socket && !socket.destroyed) socket.destroy()
    this.rejectPending(new Error('Redis client disconnected'))
  }
}

export default LightRedis
