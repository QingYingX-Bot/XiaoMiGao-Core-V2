import net from 'node:net'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import {
  IPC_PROTOCOL_VERSION,
  decodeValue,
  encodeValue,
  errorShape,
  type IpcRole,
  type RpcEvent,
  type RpcEventAck,
  type RpcHello,
  type RpcRequest,
  type RpcResponse,
  type RpcWelcome,
} from './protocol.js'

const MAX_FRAME = 128 * 1024 * 1024

interface Pending {
  resolve: (value: any) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface RpcConnectionOptions {
  socket: net.Socket
  role: IpcRole
  source?: string
  token?: string
  helloTimeoutMs?: number
  onRequest?: (method: string, params: any) => Promise<any> | any
  onEvent?: (event: RpcEvent) => Promise<void> | void
  onClose?: () => void
}

/** One newline-delimited JSON connection. Supports requests in both directions and acked events. */
export class RpcConnection extends EventEmitter {
  readonly socket: net.Socket
  readonly role: IpcRole
  readonly source?: string
  readonly pid = process.pid
  private buffer = ''
  private closed = false
  private handshake?: Promise<RpcWelcome>
  private handshakeResolve?: (welcome: RpcWelcome) => void
  private handshakeReject?: (error: Error) => void
  private handshakeTimer?: ReturnType<typeof setTimeout>
  private pending = new Map<string, Pending>()
  private eventSeq = 0
  private onRequest?: RpcConnectionOptions['onRequest']
  private onEvent?: RpcConnectionOptions['onEvent']

  constructor(options: RpcConnectionOptions) {
    super()
    this.socket = options.socket
    this.role = options.role
    this.source = options.source
    this.onRequest = options.onRequest
    this.onEvent = options.onEvent
    this.socket.setNoDelay?.(true)
    this.socket.setEncoding('utf8')
    this.socket.on('data', chunk => this.onData(chunk))
    this.socket.on('error', error => this.fail(error))
    this.socket.on('close', () => {
      this.fail(new Error('IPC connection closed'))
      options.onClose?.()
      this.emit('close')
    })
    if (options.token !== undefined) {
      this.handshake = new Promise<RpcWelcome>((resolve, reject) => {
        this.handshakeResolve = resolve
        this.handshakeReject = reject
        this.handshakeTimer = setTimeout(() => {
          reject(new Error('IPC handshake timeout'))
          this.destroy()
        }, options.helloTimeoutMs ?? 5000)
        this.handshakeTimer.unref?.()
        this.once('close', () => { if (this.handshakeTimer) clearTimeout(this.handshakeTimer) })
      })
      const hello: RpcHello = {
        type: 'hello',
        protocol: IPC_PROTOCOL_VERSION,
        role: options.role,
        token: options.token,
        ...(options.source ? { source: options.source } : {}),
      }
      this.write(hello)
    }
  }

  private write(message: any) {
    if (this.closed) return false
    try {
      this.socket.write(JSON.stringify(encodeValue(message)) + '\n')
      return true
    } catch (error) {
      this.fail(error as Error)
      return false
    }
  }

  private onData(chunk: Buffer | string) {
    if (this.closed) return
    this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    if (Buffer.byteLength(this.buffer) > MAX_FRAME) {
      this.fail(new Error('IPC frame too large'))
      return
    }
    for (;;) {
      const index = this.buffer.indexOf('\n')
      if (index < 0) break
      const line = this.buffer.slice(0, index)
      this.buffer = this.buffer.slice(index + 1)
      if (!line.trim()) continue
      let message: any
      try { message = decodeValue(JSON.parse(line)) }
      catch (error) { this.fail(error as Error); return }
      void this.dispatch(message)
    }
  }

  private async dispatch(message: any) {
    if (!message || typeof message !== 'object') return
    if (message.type === 'hello') {
      if (message.protocol !== IPC_PROTOCOL_VERSION) {
        this.fail(new Error('IPC protocol mismatch'))
        return
      }
      const welcome: RpcWelcome = {
        type: 'welcome',
        protocol: IPC_PROTOCOL_VERSION,
        role: this.role,
        pid: this.pid,
        ...(this.source ? { source: this.source } : {}),
      }
      this.write(welcome)
      this.handshakeResolve?.(welcome)
      this.emit('hello', message)
      return
    }
    if (message.type === 'welcome') {
      if (this.handshakeTimer) clearTimeout(this.handshakeTimer)
      this.handshakeTimer = undefined
      this.handshakeResolve?.(message)
      return
    }
    if (message.type === 'request') {
      const request = message as RpcRequest
      const response: RpcResponse = { type: 'response', id: request.id, ok: true }
      try {
        if (!this.onRequest) throw new Error('No IPC request handler')
        response.result = await this.onRequest(request.method, request.params)
      } catch (error) {
        response.ok = false
        response.error = errorShape(error)
      }
      this.write(response)
      return
    }
    if (message.type === 'response') {
      const response = message as RpcResponse
      const pending = this.pending.get(response.id)
      if (!pending) return
      this.pending.delete(response.id)
      clearTimeout(pending.timer)
      if (response.ok) pending.resolve(response.result)
      else pending.reject(Object.assign(new Error(response.error?.message || 'IPC request failed'), response.error?.code ? { code: response.error.code } : {}))
      return
    }
    if (message.type === 'eventAck') {
      this.emit('eventAck', message as RpcEventAck)
      return
    }
    if (message.type === 'event') {
      const event = message as RpcEvent
      let ok = true
      let error: string | undefined
      try { await this.onEvent?.(event) }
      catch (failure) { ok = false; error = String((failure as any)?.message || failure) }
      const ack: RpcEventAck = { type: 'eventAck', id: event.id, ok, ...(error ? { error } : {}) }
      this.write(ack)
    }
  }

  async waitWelcome(): Promise<RpcWelcome> {
    if (!this.handshake) throw new Error('Connection did not start a handshake')
    return this.handshake
  }

  request(method: string, params?: any, timeoutMs = 30000): Promise<any> {
    if (this.closed) return Promise.reject(new Error('IPC connection closed'))
    const id = crypto.randomUUID()
    const promise = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`IPC request timeout: ${method}`))
      }, Math.max(1, timeoutMs))
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
    })
    if (!this.write({ type: 'request', id, method, params })) {
      const pending = this.pending.get(id)
      if (pending) { this.pending.delete(id); clearTimeout(pending.timer); pending.reject(new Error('IPC write failed')) }
    }
    return promise
  }

  /** Sends an event and waits for the peer's acknowledgement (used by the host's durable queue). */
  sendEvent(event: Omit<RpcEvent, 'type'> & { id?: string }, timeoutMs = 30000): Promise<void> {
    if (this.closed) return Promise.reject(new Error('IPC connection closed'))
    const id = event.id || `${process.pid}-${++this.eventSeq}`
    const full: RpcEvent = { type: 'event', ...event, id }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off('eventAck', onAck)
        reject(new Error(`IPC event ack timeout: ${event.name}`))
      }, Math.max(1, timeoutMs))
      timer.unref?.()
      const onAck = (ack: RpcEventAck) => {
        if (ack.id !== id) return
        clearTimeout(timer)
        this.off('eventAck', onAck)
        if (ack.ok) resolve()
        else reject(new Error(ack.error || 'IPC event rejected'))
      }
      this.on('eventAck', onAck)
      if (!this.write(full)) {
        clearTimeout(timer)
        this.off('eventAck', onAck)
        reject(new Error('IPC write failed'))
      }
    })
  }

  private fail(error: Error) {
    if (this.closed) return
    this.closed = true
    this.handshakeReject?.(error)
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  destroy() {
    this.fail(new Error('IPC connection destroyed'))
    this.socket.destroy()
  }

  close() {
    if (this.closed) return
    this.socket.end()
  }

  get isClosed() { return this.closed }
}

export interface RpcServerOptions {
  socketPath: string
  tokenFile: string
  role: IpcRole
  source?: string
  expectedRoles?: IpcRole[]
  onRequest?: (method: string, params: any, connection: RpcConnection) => Promise<any> | any
  onEvent?: (event: RpcEvent, connection: RpcConnection) => Promise<void> | void
  onConnection?: (connection: RpcConnection) => void
  onDisconnect?: (connection: RpcConnection) => void
}

export class RpcServer extends EventEmitter {
  readonly options: RpcServerOptions
  readonly token: string
  private server?: net.Server
  private connections = new Set<RpcConnection>()
  private closing?: Promise<void>

  constructor(options: RpcServerOptions) {
    super()
    this.options = options
    this.token = crypto.randomBytes(32).toString('hex')
  }

  async listen(): Promise<void> {
    await fs.mkdir(path.dirname(this.options.socketPath), { recursive: true, mode: 0o700 })
    await fs.writeFile(this.options.tokenFile, this.token, { mode: 0o600 })
    await fs.chmod(this.options.tokenFile, 0o600).catch(() => {})
    await fs.rm(this.options.socketPath, { force: true }).catch(() => {})
    const server = net.createServer(socket => this.accept(socket))
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.options.socketPath, () => resolve())
    })
    await fs.chmod(this.options.socketPath, 0o600).catch(() => {})
  }

  private accept(socket: net.Socket) {
    let authenticated = false
    let connection!: RpcConnection
    connection = new RpcConnection({
      socket,
      role: this.options.role,
      source: this.options.source,
      onRequest: async (method, params): Promise<any> => {
        if (!authenticated) throw new Error('IPC peer is not authenticated')
        return this.options.onRequest?.(method, params, connection)
      },
      onEvent: async (event): Promise<void> => {
        if (!authenticated) throw new Error('IPC peer is not authenticated')
        await this.options.onEvent?.(event, connection)
      },
      onClose: () => {
        this.connections.delete(connection)
        if (authenticated) this.options.onDisconnect?.(connection)
        this.emit('disconnect', connection)
      },
    })
    const timer = setTimeout(() => {
      if (!authenticated) connection.destroy()
    }, 5000)
    timer.unref?.()
    connection.once('hello', (hello: RpcHello) => {
      clearTimeout(timer)
      if (hello.token !== this.token) {
        connection.destroy()
        return
      }
      if (this.options.expectedRoles && !this.options.expectedRoles.includes(hello.role)) {
        connection.destroy()
        return
      }
      authenticated = true
      this.connections.add(connection)
      this.options.onConnection?.(connection)
      this.emit('connection', connection, hello)
    })
    connection.once('close', () => clearTimeout(timer))
  }

  get peers(): RpcConnection[] { return [...this.connections] }

  close(): Promise<void> {
    if (this.closing) return this.closing
    this.closing = (async () => {
      for (const connection of this.connections) connection.destroy()
      this.connections.clear()
      const server = this.server
      this.server = undefined
      if (server) await new Promise<void>(resolve => server.close(() => resolve()))
      await fs.rm(this.options.socketPath, { force: true }).catch(() => {})
      await fs.rm(this.options.tokenFile, { force: true }).catch(() => {})
    })()
    return this.closing
  }
}

export async function connectRpc(options: {
  socketPath: string
  tokenFile: string
  role: IpcRole
  source?: string
  onRequest?: (method: string, params: any) => Promise<any> | any
  onEvent?: (event: RpcEvent) => Promise<void> | void
  timeoutMs?: number
}): Promise<RpcConnection> {
  const token = (await fs.readFile(options.tokenFile, 'utf8')).trim()
  if (!token) throw new Error('IPC token file is empty')
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const client = net.connect(options.socketPath)
    const timer = setTimeout(() => {
      client.destroy(new Error('IPC connect timeout'))
    }, options.timeoutMs ?? 5000)
    timer.unref?.()
    client.once('error', error => { clearTimeout(timer); reject(error) })
    client.once('connect', () => { clearTimeout(timer); resolve(client) })
  })
  const connection = new RpcConnection({
    socket,
    role: options.role,
    source: options.source,
    token,
    onRequest: options.onRequest,
    onEvent: options.onEvent,
  })
  try {
    await connection.waitWelcome()
  } catch (error) {
    connection.destroy()
    throw error
  }
  return connection
}

export async function waitForFile(file: string, timeoutMs = 30000, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (signal?.aborted) throw new Error('Aborted')
    try { await fs.access(file); return } catch {}
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${file}`)
    await new Promise(resolve => setTimeout(resolve, Math.min(250, Math.max(1, deadline - Date.now()))))
  }
}
