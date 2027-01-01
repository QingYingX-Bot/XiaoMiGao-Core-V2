/** Local IPC protocol shared by Core, adapter hosts and the statistics host. */
export const IPC_PROTOCOL_VERSION = 1

export type IpcRole = 'core' | 'adapter' | 'stats'

export interface RpcHello {
  type: 'hello'
  protocol: number
  role: IpcRole
  token: string
  source?: string
}

export interface RpcWelcome {
  type: 'welcome'
  protocol: number
  role: IpcRole
  pid: number
  source?: string
}

export interface RpcRequest {
  type: 'request'
  id: string
  method: string
  params?: unknown
}

export interface RpcResponse {
  type: 'response'
  id: string
  ok: boolean
  result?: unknown
  error?: { message: string; code?: string }
}

export interface RpcEvent {
  type: 'event'
  id: string
  name: string
  selfId?: string
  eventRef?: string
  statId?: number
  data?: unknown
}

export interface RpcEventAck {
  type: 'eventAck'
  id: string
  ok: boolean
  error?: string
}

export interface RpcErrorShape { message: string; code?: string }

const BINARY = '__migao_binary__'
const MAP = '__migao_map__'
const SET = '__migao_set__'
const ERROR = '__migao_error__'
const BIGINT = '__migao_bigint__'
const CIRCULAR = '__migao_circular__'
const MAX_DEPTH = 32

function encodeInternal(value: any, seen: WeakSet<object>, depth: number): any {
  if (value === null || value === undefined) return value
  const kind = typeof value
  if (kind === 'string' || kind === 'number' || kind === 'boolean') return value
  if (kind === 'bigint') return { [BIGINT]: value.toString() }
  if (kind === 'function' || kind === 'symbol') return undefined
  if (depth > MAX_DEPTH) return undefined
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value)
    return { [BINARY]: buffer.toString('base64') }
  }
  if (value instanceof Date) return value.toISOString()
  if (value instanceof URL) return value.href
  if (value instanceof Error) {
    return { [ERROR]: { name: value.name, message: value.message, code: (value as any).code } }
  }
  if (seen.has(value)) return { [CIRCULAR]: true }
  seen.add(value)
  try {
    if (value instanceof Map) {
      const entries: any[] = []
      for (const [key, item] of value) {
        const encoded = encodeInternal(item, seen, depth + 1)
        if (encoded !== undefined) entries.push([encodeInternal(key, seen, depth + 1), encoded])
      }
      return { [MAP]: entries }
    }
    if (value instanceof Set) {
      const values: any[] = []
      for (const item of value) {
        const encoded = encodeInternal(item, seen, depth + 1)
        if (encoded !== undefined) values.push(encoded)
      }
      return { [SET]: values }
    }
    if (Array.isArray(value)) {
      return value.map(item => {
        const encoded = encodeInternal(item, seen, depth + 1)
        return encoded === undefined ? null : encoded
      })
    }
    const out: Record<string, any> = {}
    for (const key of Object.keys(value)) {
      let item
      try { item = value[key] } catch { continue }
      const encoded = encodeInternal(item, seen, depth + 1)
      if (encoded !== undefined) out[key] = encoded
    }
    return out
  } finally {
    seen.delete(value)
  }
}

function decodeInternal(value: any): any {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map(decodeInternal)
  if (typeof value !== 'object') return value
  if (Object.hasOwn(value, BINARY)) return Buffer.from(String(value[BINARY]), 'base64')
  if (Object.hasOwn(value, MAP)) {
    const map = new Map()
    for (const entry of Array.isArray(value[MAP]) ? value[MAP] : []) {
      if (!Array.isArray(entry) || entry.length < 2) continue
      map.set(decodeInternal(entry[0]), decodeInternal(entry[1]))
    }
    return map
  }
  if (Object.hasOwn(value, SET)) return new Set((value[SET] || []).map(decodeInternal))
  if (Object.hasOwn(value, ERROR)) {
    const info = value[ERROR] || {}
    const error: any = new Error(String(info.message || 'IPC error'))
    if (info.name) error.name = info.name
    if (info.code !== undefined) error.code = info.code
    return error
  }
  if (Object.hasOwn(value, BIGINT)) {
    try { return BigInt(String(value[BIGINT])) } catch { return value[BIGINT] }
  }
  if (Object.hasOwn(value, CIRCULAR)) return undefined
  const out: Record<string, any> = {}
  for (const [key, item] of Object.entries(value)) out[key] = decodeInternal(item)
  return out
}

/** JSON-safe, cycle-safe encoding for Buffers/Maps/Sets/Errors used by the local RPC. */
export function encodeValue<T = any>(value: T): any {
  return encodeInternal(value, new WeakSet(), 0)
}

export function decodeValue<T = any>(value: any): T {
  return decodeInternal(value) as T
}

export function errorShape(error: any): RpcErrorShape {
  if (error && typeof error === 'object') {
    const message = String(error.message || error.code || 'IPC request failed')
    return error.code !== undefined ? { message, code: String(error.code) } : { message }
  }
  return { message: String(error ?? 'IPC request failed') }
}

export function cleanResult<T = any>(value: T): T {
  return decodeValue(encodeValue(value))
}
