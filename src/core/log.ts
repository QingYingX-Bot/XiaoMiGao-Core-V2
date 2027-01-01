import { runtimePaths } from '../../src/bootstrap/paths.js'
/**
 * 日志系统，兼容云崽 logger 形态
 * logger.logger.{defaultLogger,commandLogger,errorLogger} 各只放行自己的等级，并统一提供 isLevelEnabled。
 */
import { Chalk } from 'chalk'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { currentLoadingKey } from './loading.js'

const installationLogs = fileURLToPath(new URL('../../runtime/logs', import.meta.url))

export const chalk = new Chalk({ level: 3 })

/** 统一的来源标签格式：用于消息日志和统计日志共享，避免统计进程加载完整 util。 */
export function formatOriginLabel(adapter: any, account: any, colored = true) {
  let name = String(adapter ?? '').trim()
  if (/^(?:qq|icqq)$/i.test(name)) name = 'ICQQ'
  else if (/^qqbot$/i.test(name)) name = 'QBot'
  let id = account == null || account === '' ? '' : String(account)
  if (name && id && name === id) id = ''
  if (!name && !id) return ''
  if (!colored) return `[${[name, id].filter(Boolean).join(' ')}]`
  const adapterColor = name === 'ICQQ'
    ? chalk.cyanBright
    : name === 'QBot'
      ? chalk.magentaBright
      : chalk.gray
  const open = chalk.gray('[')
  const close = chalk.gray(']')
  return `${open}${name ? adapterColor(name) : ''}${name && id ? chalk.gray(' ') : ''}${id ? chalk.gray(id) : ''}${close}`
}

export type LogLevel = 'trace' | 'debug' | 'info' | 'command' | 'mark' | 'warn' | 'error' | 'fatal' | 'off'

const LEVEL_RANK: Record<string, number> = {
  trace: 0,
  debug: 1,
  info: 2,
  /** 只记录真正命中指令的消息（介于 info 与 mark 之间，普通聊天不落日志） */
  command: 2.5,
  mark: 3,
  warn: 4,
  error: 5,
  fatal: 6,
  off: 7,
}

export type LogChannelName = 'framework' | 'process' | 'stats' | 'adapter' | 'sdk'
export type LogSinkLevel = LogLevel | false
export interface LogChannelConfig {
  console: LogSinkLevel
  file: LogSinkLevel
}
interface ResolvedChannel {
  category: LogChannelName
  adapter?: string
  account?: string
  key: string
}

const CHANNEL_DEFAULTS: Record<LogChannelName, LogChannelConfig> = {
  framework: { console: 'info', file: 'info' },
  /** 独立宿主进程的生命周期、IPC、配置重读与副作用日志，按进程角色分文件。 */
  process: { console: 'info', file: 'info' },
  /** 统计进程与统计计数日志；消息计数直接以 INFO 输出。 */
  stats: { console: 'info', file: 'info' },
  adapter: { console: 'info', file: 'debug' },
  /** SDK 协议与原始消息只进 SDK 文件，终端只保留 SDK 自身的警告和错误。 */
  sdk: { console: 'warn', file: 'debug' },
}
const CHANNEL_NAMES = Object.keys(CHANNEL_DEFAULTS) as LogChannelName[]

export type LogProcessRole = 'core' | 'icqq' | 'qqbot' | 'stats'

/** 从独立进程的 PM2 环境推导日志角色。Core 进程没有 HOST_KIND，默认 core。 */
export function detectProcessRole(env: NodeJS.ProcessEnv = process.env): LogProcessRole {
  const kind = String(env.MIGAO_HOST_KIND || '').trim().toLowerCase()
  const source = String(env.MIGAO_ADAPTER_SOURCE || '').trim().toLowerCase()
  if (kind === 'stats') return 'stats'
  if (kind === 'adapter' && (source === 'icqq' || source === 'qqbot')) return source
  if (source === 'icqq' || source === 'qqbot') return source
  return 'core'
}

let processRole: LogProcessRole = detectProcessRole()

/** Host 入口在初始化日志前显式设置角色；测试也可用于模拟子进程。 */
export function setLogProcess(role?: LogProcessRole | null) {
  processRole = role || detectProcessRole()
}

export function getLogProcess(): LogProcessRole {
  return processRole
}

function defaultSourceId() {
  if (processRole === 'icqq') return 'ICQQ'
  if (processRole === 'qqbot') return 'QQBot'
  if (processRole === 'stats') return 'Stats'
  return DEFAULT_ID
}
let channelConfigs: Record<LogChannelName, LogChannelConfig> = cloneChannels(CHANNEL_DEFAULTS)

export interface LoggerChannel {
  isLevelEnabled(level: string): boolean
  trace(...args: any[]): void
  debug(...args: any[]): void
  info(...args: any[]): void
  mark(...args: any[]): void
  warn(...args: any[]): void
  error(...args: any[]): void
  fatal(...args: any[]): void
}

let logLevel: LogLevel = 'info'
let logDir = runtimePaths().logs
let writeFile = true

function cloneChannels(source: Record<LogChannelName, LogChannelConfig>): Record<LogChannelName, LogChannelConfig> {
  return Object.fromEntries(CHANNEL_NAMES.map((name) => [name, { ...source[name] }])) as Record<LogChannelName, LogChannelConfig>
}
function normalizeSink(value: any, fallback: LogSinkLevel): LogSinkLevel {
  if (value === false || value === 'off' || value === 'none' || value === null) return false
  if (typeof value === 'string' && value in LEVEL_RANK && value !== 'off') return value as LogLevel
  return fallback
}
function normalizeChannels(raw: any): Record<LogChannelName, LogChannelConfig> {
  const out = cloneChannels(CHANNEL_DEFAULTS)
  if (!raw || typeof raw !== 'object') return out
  for (const name of CHANNEL_NAMES) {
    if (!Object.hasOwn(raw, name)) continue
    const item = raw[name]
    if (item === false || item === 'off') {
      out[name] = { console: false, file: false }
      continue
    }
    if (item && typeof item === 'object') {
      out[name] = {
        console: item.console !== undefined ? normalizeSink(item.console, out[name].console) : out[name].console,
        file: item.file !== undefined ? normalizeSink(item.file, out[name].file) : out[name].file,
      }
    }
  }
  return out
}
function channelsAt(level: LogLevel): Record<LogChannelName, LogChannelConfig> {
  const sink: LogSinkLevel = level === 'off' ? false : level
  return Object.fromEntries(CHANNEL_NAMES.map((name) => [name, { console: sink, file: sink }])) as Record<LogChannelName, LogChannelConfig>
}
function safeSegment(value: any) {
  return String(value ?? '').trim().replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 64)
}
function resolveChannel(explicit?: string, id?: any): ResolvedChannel {
  const raw = typeof explicit === 'string' ? explicit.trim() : ''
  if (raw) {
    const [kind, source, account] = raw.split(':')
    const category = (CHANNEL_NAMES as string[]).includes(kind) ? (kind as LogChannelName) : 'framework'
    if (category === 'adapter' || category === 'sdk') {
      const adapter = safeSegment(source || id || (category === 'sdk' ? 'sdk' : 'adapter')) || 'adapter'
      const acct = safeSegment(account || '')
      return { category, adapter, account: acct, key: [category, adapter, acct].filter(Boolean).join(':') }
    }
    if (category === 'process') {
      const role = safeSegment(source || processRole) || 'core'
      return { category, adapter: role, key: `process:${role}` }
    }
    return { category, key: category }
  }
  // 子进程自身没有显式 channel 的日志全部归到自己的进程日志，避免污染 Core 的 framework。
  if (processRole === 'stats') return { category: 'stats', key: 'stats' }
  if (processRole === 'icqq' || processRole === 'qqbot')
    return { category: 'process', adapter: processRole, key: `process:${processRole}` }
  const name = String(id ?? '').trim()
  const lower = name.toLowerCase()
  if (lower === 'icqq' || lower === 'qqbot') {
    const adapter = lower === 'icqq' ? 'ICQQ' : 'QQBot'
    return { category: 'adapter', adapter, key: `adapter:${adapter}` }
  }
  if (lower === 'stats') return { category: 'stats', key: 'stats' }
  return { category: 'framework', key: 'framework' }
}
function levelAllowed(level: string, threshold: LogSinkLevel | LogLevel) {
  if (threshold === false) return false
  return (LEVEL_RANK[level] ?? -1) >= (LEVEL_RANK[threshold] ?? Infinity)
}
function channelFileAllowed(level: string, info: ResolvedChannel) {
  if (!writeFile || logLevel === 'off') return false
  const conf = channelConfigs[info.category]
  return conf ? levelAllowed(level, conf.file) : false
}
function channelConsoleAllowed(level: string, info: ResolvedChannel) {
  if (logLevel === 'off') return false
  const conf = channelConfigs[info.category]
  return conf ? levelAllowed(level, conf.console) : false
}
function anySinkAllowed(level: string) {
  if (logLevel === 'off') return false
  for (const name of CHANNEL_NAMES) {
    const conf = channelConfigs[name]
    if (conf.console !== false && levelAllowed(level, conf.console)) return true
    if (writeFile && conf.file !== false && levelAllowed(level, conf.file)) return true
  }
  return false
}
export function logEnabled(level: string, id?: any, channel?: string) {
  const info = resolveChannel(channel, id)
  return channelConsoleAllowed(level, info) || channelFileAllowed(level, info)
}

/** 某个通道当前所有可用输出中允许的最详细等级；用于适配器决定 SDK 是否生成调试日志。 */
export function effectiveChannelLevel(channel?: string, id?: any): LogLevel {
  if (logLevel === 'off') return 'off'
  const info = resolveChannel(channel, id)
  const conf = channelConfigs[info.category]
  let best: LogLevel | undefined
  const consider = (threshold: LogSinkLevel | LogLevel, enabled = true) => {
    if (!enabled || threshold === false) return
    const level = threshold as LogLevel
    if (!best || LEVEL_RANK[level] < LEVEL_RANK[best]) best = level
  }
  if (conf) {
    consider(conf.console)
    if (writeFile) consider(conf.file)
  }
  return best ?? 'off'
}

/** 交互式终端提示符钩子：写日志前擦除当前行，写完后再恢复提示符与已输入内容。 */
export interface TerminalPrompt {
  clear(): void
  restore(): void
}
let terminalPrompt: TerminalPrompt | null = null
export function setTerminalPrompt(prompt: TerminalPrompt | null) {
  terminalPrompt = prompt
}

/** 仅写入交互式终端，不落日志文件；写入前后擦除并恢复 readline 提示符。 */
export function writeTerminalNotice(text: string) {
  const prompt = terminalPrompt
  prompt?.clear()
  try {
    process.stderr.write(text)
  } finally {
    prompt?.restore()
  }
}

/** 兼容旧接口：主日志现在就是 framework 通道文件；错误日志同样按通道分散保存。 */
export function runtimeLogPath(day: string, _kind: 'main' | 'error' = 'main') {
  return path.join(logDir, 'debug', `framework.${day}.log`)
}

/** 列出某天的通道日志文件，供日志发送等只读工具聚合使用。 */
export function logFilesForDay(day: string, scope: 'business' | 'all' = 'business'): string[] {
  const suffix = `.${day}.log`
  const groups = scope === 'all' ? ['debug', 'adapters', 'sdk', 'process'] : ['debug', 'adapters', 'process']
  const files: string[] = []
  for (const group of groups) {
    let names: string[]
    try {
      names = fs.readdirSync(path.join(logDir, group))
    } catch {
      continue
    }
    for (const name of names) {
      if (!name.endsWith(suffix)) continue
      if (scope === 'business' && group === 'debug' && !name.startsWith('framework.')) continue
      files.push(path.join(logDir, group, name))
    }
  }
  return files.sort()
}

function channelFilePath(info: ResolvedChannel, day: string) {
  if (info.category === 'framework') return path.join(logDir, 'debug', `framework.${day}.log`)
  if (info.category === 'stats') return path.join(logDir, 'debug', `stats.${day}.log`)
  if (info.category === 'process') return path.join(logDir, 'process', `${info.adapter || 'core'}.${day}.log`)
  const name = [info.adapter || info.category, info.account].filter(Boolean).join('-')
  return path.join(logDir, info.category === 'sdk' ? 'sdk' : 'adapters', `${name}.${day}.log`)
}

export function channelLogPath(channel: string | undefined, day: string, id?: any) {
  return channelFilePath(resolveChannel(channel, id), day)
}

const LOG_RETENTION_DIRS = ['debug', 'adapters', 'sdk', 'process'] as const
const DATED_LOG_FILE = /\.(\d{4}-\d{2}-\d{2})\.log$/

function parseLogDay(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  if (
    date.getFullYear() !== Number(match[1]) ||
    date.getMonth() !== Number(match[2]) - 1 ||
    date.getDate() !== Number(match[3])
  ) return null
  return date
}

/** 日志保留天数：默认 7，0/false/off 关闭自动清理。 */
export function logRetentionDays() {
  const raw = (globalThis as any).cfg?.bot?.log_retention_days
  if (raw === 0 || raw === false || String(raw).toLowerCase() === 'off') return 0
  const days = Number(raw ?? 7)
  return Number.isSafeInteger(days) && days > 0 ? days : 7
}

/** 按日期删除超过保留天数的通道日志；保留今天和前 N-1 天。 */
export function cleanupOldLogs({ dir = logDir, day = dateStr() }: { dir?: string; day?: string } = {}) {
  const days = logRetentionDays()
  const current = parseLogDay(day)
  if (!days || !current) return { removed: 0, days, cutoff: '' }
  if (process.env.NODE_TEST_CONTEXT && path.resolve(dir) === installationLogs)
    return { removed: 0, days, cutoff: '' }
  const cutoff = new Date(current.getFullYear(), current.getMonth(), current.getDate())
  cutoff.setDate(cutoff.getDate() - (days - 1))
  const root = path.resolve(dir)
  let removed = 0
  for (const group of LOG_RETENTION_DIRS) {
    const folder = path.join(root, group)
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue
      const matched = DATED_LOG_FILE.exec(entry.name)
      if (!matched) continue
      const fileDay = parseLogDay(matched[1])
      if (!fileDay || fileDay.getTime() >= cutoff.getTime()) continue
      const file = path.join(folder, entry.name)
      if (!path.resolve(file).startsWith(folder + path.sep)) continue
      try {
        fs.unlinkSync(file)
        removed++
      } catch {
        /* 单个文件清理失败不影响日志写入 */
      }
    }
  }
  return { removed, days, cutoff: dateStr(cutoff) }
}

/** 流式追加写日志，按天分文件 */
class FileWriter {
  streams = new Map<string, fs.WriteStream>()
  /**
   * 已交给流、尚未确认落盘的行：进程 exit 时用它同步补齐。
   * 写回调触发后立刻移除 —— 以前只加不减，日志量一大（或被请求刷日志）就是无界内存泄漏。
   */
  pending = new Map<string, Array<{ id: number; line: string }>>()
  private pendingBytes = new Map<string, number>()
  private seq = new Map<string, number>()
  /** 已切到同步追加的文件：切了之后不再走流，避免同一批数据被写两次 */
  synced = new Set<string>()
  private rotationKey = ''

  rotate(dir: string, day: string) {
    if (!writeFile) return
    const root = path.resolve(dir)
    const key = `${root}\0${day}`
    if (this.rotationKey === key) return
    this.rotationKey = key
    cleanupOldLogs({ dir, day })
    const keep = (file: string) => {
      const resolved = path.resolve(file)
      return resolved.startsWith(root + path.sep) && path.basename(file).endsWith(`.${day}.log`)
    }
    for (const [file, stream] of [...this.streams]) {
      if (keep(file)) continue
      if (!stream.writableEnded) stream.end()
      this.streams.delete(file)
      this.cleanupRetired(file)
    }
    for (const file of [...this.synced]) if (!keep(file)) this.cleanupRetired(file)
  }

  private release(file: string, stream: fs.WriteStream) {
    if (this.streams.get(file) === stream) this.streams.delete(file)
    this.cleanupRetired(file)
  }

  /** 已轮转掉的日文件：流关闭 + pending 清空后把整套簿记一起释放 */
  private cleanupRetired(file: string) {
    if (this.streams.has(file)) return
    if (this.pending.get(file)?.length) return
    this.pending.delete(file)
    this.pendingBytes.delete(file)
    this.seq.delete(file)
    this.synced.delete(file)
  }

  /** 单文件待补写上限：超出丢最旧的（这些行早已交给流，正常运行不受影响） */
  private static MAX_PENDING_BYTES = 512 * 1024
  private static MAX_PENDING_LINES = 512
  /** 写流积压上限：磁盘慢时宁可丢日志，也不让写缓冲把内存拖垮 */
  private static MAX_STREAM_BUFFER = 2 * 1024 * 1024

  write(file: string, line: string) {
    if (!writeFile) return
    try {
      if (this.synced.has(file)) {
        fs.appendFileSync(file, line)
        return
      }
      let stream = this.streams.get(file)
      if (!stream || stream.writableEnded || stream.destroyed) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        stream = fs.createWriteStream(file, { flags: 'a' })
        const opened = stream
        stream.on('error', () => {})
        stream.once('close', () => this.release(file, opened))
        this.streams.set(file, stream)
      }
      if (stream.writableLength > FileWriter.MAX_STREAM_BUFFER) return

      const id = (this.seq.get(file) || 0) + 1
      this.seq.set(file, id)
      let queue = this.pending.get(file)
      if (!queue) this.pending.set(file, (queue = []))
      queue.push({ id, line })
      let bytes = (this.pendingBytes.get(file) || 0) + line.length
      while (queue.length > FileWriter.MAX_PENDING_LINES || bytes > FileWriter.MAX_PENDING_BYTES) {
        const dropped = queue.shift()!
        bytes -= dropped.line.length
      }
      this.pendingBytes.set(file, bytes)

      stream.write(line, err => {
        const list = this.pending.get(file)
        if (err || list !== queue || !list?.length) return
        const index = list.findIndex(entry => entry.id === id)
        if (index < 0) return
        const [removed] = list.splice(index, 1)
        this.pendingBytes.set(file, Math.max(0, (this.pendingBytes.get(file) || 0) - removed.line.length))
      })
    } catch {
      /* 日志写入失败不影响运行 */
    }
  }

  /**
   * 把还没落盘的行同步写入，并把该文件切到同步追加。
   *
   * process.exit 不会等 WriteStream 的异步写，退出前不补齐就会丢掉最后几行
   * ——端口冲突这类「打一行就退出」的场景，丢的恰好是死因。
   * 流已经接过的那部分由流自己刷，这里只补它还没拿到的；切换后不再混用两种写，
   * 否则同一批数据会被写两遍。
   */
  flushSync() {
    for (const [file, entries] of this.pending) {
      if (!entries.length) {
        this.pendingBytes.delete(file)
        continue
      }
      const text = entries.map(i => i.line).join('')
      entries.length = 0
      this.pendingBytes.delete(file)
      if (this.synced.has(file)) continue
      this.synced.add(file)
      try {
        fs.appendFileSync(file, text)
      } catch {
        /* 日志写入失败不影响退出 */
      }
      /** 流里还压着先前的数据：先让流收尾，再同步写会把顺序打乱，故不主动 end */
      const stream = this.streams.get(file)
      if (stream && !stream.closed) {
        this.streams.delete(file)
        stream.on('error', () => {})
        try {
          stream.end()
        } catch {}
      }
      this.cleanupRetired(file)
    }
  }

  close() {
    this.flushSync()
    for (const stream of this.streams.values()) stream.end()
    this.streams.clear()
    // 关闭后不再写：把按文件累积的簿记一并释放，重新开启时从干净状态开始
    this.pending.clear()
    this.pendingBytes.clear()
    this.seq.clear()
    this.synced.clear()
    this.rotationKey = ''
  }
}

const fileWriter = new FileWriter()

function dateStr(value = new Date()) {
  const d = value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function timeStr() {
  const d = new Date()
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

/** 写文件前去除 ANSI 颜色码 */
function stripColor(str: string) {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\u001b\[[0-9;]*m/g, '')
}

function renderArgs(args: any[]): string {
  const parts: string[] = []
  for (const arg of args) {
    if (typeof arg === 'string') parts.push(arg)
    else if (arg instanceof Error) parts.push(arg.stack || String(arg))
    else {
      try {
        parts.push(
          // 动态引用，避免与 util 循环依赖
          (globalThis as any).Bot?.Loging?.(arg) ?? JSON.stringify(arg),
        )
      } catch {
        parts.push(String(arg))
      }
    }
  }
  return redactLog(parts.join(' '))
}

/** Redact credential-shaped fields and configured HTTP credentials before any sink. */
export function redactLog(text: string) {
  let safe = text.replace(/((?:access_token|authorization|password|passwd|secret|token|rkey)[\"']?\s*[:=]\s*[\"']?)([^\s&\"',}]+)/gi, '$1[REDACTED]')
  try {
    for (const value of Object.values((globalThis as any).cfg?.server?.auth ?? {}))
      if (typeof value === 'string' && value.length >= 4) safe = safe.split(value).join('[REDACTED]')
  } catch {}
  return safe
}

/**
 * 单行硬上限：log_length 只截每个参数，来源列等字段不受它约束，
 * 恶意请求行仍能让单行膨胀到几十 KB。日志队列再有限，也先在这里挡一道。
 */
const MAX_LOG_LINE = 32 * 1024

/** 等级配色，只作用于终端（写文件前会 stripColor） */
const LEVEL_STYLE: Record<string, (str: string) => string> = {
  trace: chalk.gray,
  debug: chalk.gray,
  info: chalk.cyan,
  command: chalk.greenBright,
  mark: chalk.magenta,
  warn: chalk.yellow,
  error: (str: string) => chalk.bold.red(str),
  fatal: (str: string) => chalk.bgRed.white(str),
}

/** 终端里的等级短名：command 太长会顶掉后面的来源列 */
const LEVEL_LABEL: Record<string, string> = { command: 'CMD' }

/** 没有携带 id 的日志（插件直接调 logger.xxx、第三方库）统一挂框架名 */
const DEFAULT_ID = 'MiGao'

/** 终端显示宽度：中文字符占两列 */
function displayWidth(str: string) {
  let w = 0
  for (const ch of str) w += ch.charCodeAt(0) > 0x7f ? 2 : 1
  return w
}

/** 与 util.makeLogID 同一套对齐规则；此处自带实现，避免 util ←→ log 循环依赖 */
function alignId(id: string) {
  const align: string | undefined = (globalThis as any).cfg?.bot?.log_align
  if (!align) return id
  const target = displayWidth(align)
  const width = displayWidth(id)
  const length = (target - width) / 2
  if (length > 0) return `${' '.repeat(Math.ceil(length))}${id}${' '.repeat(Math.floor(length))}`
  if (length < 0) return `${id.slice(0, Math.max(1, target - 1))}.`
  return id
}

function sizeOf(level: string): 'command' | 'error' | 'default' {
  if (level === 'command' || level === 'mark' || level === 'warn') return 'command'
  if (level === 'error' || level === 'fatal') return 'error'
  return 'default'
}

/** 重复日志折叠窗口（秒，0 关闭）：插件刷同一条日志时终端只留一条 */
function dedupeWindow() {
  const sec = (globalThis as any).cfg?.bot?.log_dedupe
  if (sec === 0 || sec === false || sec === undefined) return 0
  const n = Number(sec)
  return Number.isFinite(n) && n > 0 ? n * 1000 : 0
}

/** 上一条日志的重复情况（只用于终端折叠，文件始终完整） */
const repeat = { key: '', level: 'info', id: undefined as any, count: 0, at: 0, startedAt: 0 }

/** 判断当前这条要不要打印；返回上一条的折叠汇总（如果有） */
function trackRepeat(key: string, level: string, id: any) {
  const window = dedupeWindow()
  if (!window) return { print: true, folded: null as any }
  const now = Date.now()
  if (key === repeat.key && now - repeat.at < window) {
    repeat.count++
    repeat.at = now
    return { print: false, folded: null }
  }
  const folded = repeat.key && repeat.count > 1 ? { ...repeat } : null
  repeat.key = key
  repeat.level = level
  repeat.id = id
  repeat.count = 1
  repeat.at = now
  repeat.startedAt = now
  return { print: true, folded }
}

const PLUGIN_LOG_LABELS: Record<string, string> = {
  'Mys-plugin': '米游社',
  'ICQQ-Plugin': 'ICQQ',
  'QQBot-Plugin': 'QQBot',
  'Daily-Info-Plugin': '每日信息',
}

function resolveSourceId(id: any) {
  if (id !== undefined) return id
  try {
    const key = currentLoadingKey()
    if (key) return PLUGIN_LOG_LABELS[key] || key
  } catch {}
  return defaultSourceId()
}

function formatLine(text: string, lvl: string, sourceId: any, raw = false) {
  const levelStyle = LEVEL_STYLE[lvl] || ((str: string) => str)
  /** id 为 false 表示这行不带来源列；raw 用于长 id（如 `10001 => 20002`），不做对齐 */
  const source = sourceId ?? DEFAULT_ID
  const name = raw ? String(source) : alignId(String(source))
  const color = String(source) === DEFAULT_ID ? chalk.bold.green : chalk.blue
  const tag = sourceId === false ? '' : `${color(`[${name}]`)} `
  const label = (LEVEL_LABEL[lvl] || lvl.toUpperCase()).padEnd(5)
  const time = timeStr()
  return `${time} ${levelStyle(label)} ${tag}${text}`
}

function capLine(msg: string) {
  return msg.length > MAX_LOG_LINE
    ? `${msg.slice(0, MAX_LOG_LINE)}…[单行超限，已截断 ${msg.length - MAX_LOG_LINE} 字符]`
    : msg
}

function printConsole(msg: string, lvl: string) {
  const prompt = terminalPrompt
  prompt?.clear()
  try {
    if (sizeOf(lvl) === 'error') console.error(msg)
    else console.log(msg)
  } finally {
    prompt?.restore()
  }
}

function output(level: string, args: any[], id?: any, raw = false, channel?: string) {
  const sourceId = resolveSourceId(id)
  const info = resolveChannel(channel, typeof sourceId === 'string' ? sourceId : undefined)
  const consoleOk = channelConsoleAllowed(level, info)
  const channelFileOk = channelFileAllowed(level, info)
  if (!consoleOk && !channelFileOk) return
  const plain = renderArgs(args)
  const msg = capLine(redactLog(formatLine(plain, level, sourceId, raw)))

  if (consoleOk) {
    const { print, folded } = trackRepeat(`${level}|${String(sourceId)}|${info.key}|${plain}`, level, sourceId)
    if (folded) {
      printConsole(capLine(redactLog(formatLine(
        `↑ 相同内容 ${Math.max(1, Math.round((folded.at - folded.startedAt) / 1000))} 秒内重复 ${folded.count} 次，已折叠（完整日志见 ${logDir}）`,
        folded.level,
        folded.id,
      ))), folded.level)
    }
    if (print) printConsole(msg, level)
  }

  // Test fixtures may deliberately use a fake clock or exercise failures.
  if (!writeFile) return
  if (process.env.NODE_TEST_CONTEXT && (path.resolve(logDir) === installationLogs ||
      (process.env.MIGAO_LOG_DIR && logDir === path.resolve(process.env.MIGAO_LOG_DIR)))) return
  const line = `${stripColor(msg)}\n`
  const day = dateStr()
  fileWriter.rotate(logDir, day)
  if (channelFileOk) fileWriter.write(channelFilePath(info, day), line)
}

/** 带来源列的写入入口：框架内部（util.makeLog）用它把模块名放进日志左边那列 */
export function writeLog(level: string, id: string | false | undefined, args: any[], raw = false, channel?: string) {
  output(level, args, id, raw, channel)
}

/** 只放行本通道包含的等级 */
function createChannel(...levels: string[]): LoggerChannel {
  const channel: any = {}
  channel.isLevelEnabled = (level: string) => levels.includes(level) && anySinkAllowed(level)
  for (const level of levels) {
    channel[level] = (...args: any[]) => output(level, args)
  }
  return channel as LoggerChannel
}

const defaultLogger = createChannel('trace', 'debug', 'info')
const commandLogger = createChannel('command', 'mark', 'warn')
const errorLogger = createChannel('error', 'fatal')

/** 全等级直通通道，logger.logger 同时挂载它和三个子通道 */
const anyLogger: LoggerChannel = (() => {
  const channel: any = {
    isLevelEnabled: (level: string) => anySinkAllowed(level),
  }
  for (const level of ['trace', 'debug', 'info', 'command', 'mark', 'warn', 'error', 'fatal']) {
    channel[level] = (...args: any[]) => output(level, args)
  }
  return channel as LoggerChannel
})()

type LevelMethod = (...args: any[]) => void

type Logger = typeof chalk & {
  trace: LevelMethod
  debug: LevelMethod
  info: LevelMethod
  mark: LevelMethod
  warn: LevelMethod
  error: LevelMethod
  fatal: LevelMethod
  logger: {
    defaultLogger: LoggerChannel
    commandLogger: LoggerChannel
    errorLogger: LoggerChannel
  } & LoggerChannel
  setLevel(level: LogLevel): void
  getLevel(): LogLevel
  setWriteFile(enable: boolean): void
}

export const logger = chalk as unknown as Logger

logger.logger = Object.assign(anyLogger, {
  defaultLogger,
  commandLogger,
  errorLogger,
})

const levels: LogLevel[] = ['trace', 'debug', 'info', 'command', 'mark', 'warn', 'error', 'fatal']
for (const level of levels) {
  ;(logger as any)[level] = (...args: any[]) => (anyLogger as any)[level](...args)
}

function normalizeLevel(level: any): LogLevel {
  return typeof level === 'string' && level in LEVEL_RANK ? level as LogLevel : 'info'
}
logger.setLevel = (level: LogLevel) => {
  logLevel = normalizeLevel(level)
  channelConfigs = channelsAt(logLevel)
}
logger.getLevel = () => logLevel
logger.setWriteFile = (enable: boolean) => {
  writeFile = enable
  if (!enable) fileWriter.close()
}
export function setLogDir(dir: string) {
  logDir = path.resolve(dir)
}

/** 退出前同步补齐日志（process.exit 不等异步写，见 FileWriter.flushSync） */
export function flushLog() {
  fileWriter.flushSync()
}

/** 按配置初始化日志等级。显式传入 level 时沿用旧行为，所有通道临时跟随该等级。 */
export function setLog(level?: LogLevel, channelConfig?: any) {
  if (level) {
    logLevel = normalizeLevel(level)
    channelConfigs = channelConfig !== undefined ? normalizeChannels(channelConfig) : channelsAt(logLevel)
    return
  }
  const bot = (globalThis as any).cfg?.bot ?? {}
  logLevel = normalizeLevel(bot.log_level)
  channelConfigs = normalizeChannels(channelConfig ?? bot.log_channels)
}
