import { AsyncLocalStorage } from 'node:async_hooks'
import { writeLog } from '../core/log.js'

export type CaptureTrace = {
  start: number
  queued?: number
  writing?: number
  stored?: number
  ready?: number
  dequeued?: number
}

// Monotonic, process-local timings. Never serialize these in the recovery journal.
export function receiveTiming(trace: CaptureTrace | undefined, dispatch: number, admission: number) {
  if (!trace) return ''
  const { start, queued, writing, stored, ready } = trace
  if (queued == null || writing == null || stored == null || ready == null) return ''
  const total = dispatch - start + admission
  if (total < 250) return ''
  const wait: [string, number][] = trace.dequeued == null
    ? [['待分发', dispatch - ready]]
    : [['账号排队', trace.dequeued - ready], ['分发准备', dispatch - trace.dequeued]]
  const parts = [['预处理', queued - start], ['暂存', writing - queued], ['入库', stored - writing],
    ['回执清理', ready - stored], ...wait, ['准入', admission]] as const
  return ' · 入站 ' + Math.round(total) + 'ms（' + parts.filter(([, ms]) => ms >= 1)
    .map(([name, ms]) => name + ' ' + Math.round(ms) + 'ms').join(' · ') + '）'
}

export type MessageCounts = {
  trace?: CaptureTrace
  day: string
  scene: string
  total: number
  conversation?: number
  global?: number
  user?: number
  member?: number
  excluded?: boolean
}

export function delta(n: number) {
  return `${n - 1} → ${n}`
}

export function messageLine(row: MessageCounts, out: boolean, reason?: string) {
  const group = row.scene === 'group'
  const parts = [`${out ? '发 ▶' : '收 ◀'} ${row.day}${out ? '发送' : '接收'}`]
  if (group && row.member) parts.push('本群成员 ' + delta(row.member))
  if (!group && row.conversation) parts.push((row.scene === 'private' ? '当前私聊 ' : '当前频道 ') + delta(row.conversation))
  if (row.user) parts.push('用户全会话 ' + delta(row.user))
  if (group && row.conversation) parts.push('本群 ' + delta(row.conversation))
  parts.push('本机 ' + delta(row.total))
  if (row.global) parts.push('全局 ' + delta(row.global))
  if (reason === 'blacklist') parts.push('黑名单')
  if (reason === 'limit') parts.push('已限频')
  if (reason === 'scope') parts.push('范围外')
  if (row.excluded) parts.push('未计入水群榜')
  return parts.join(' · ')
}

// The adapter confirms delivery before the loader prints its send summary.
// Give each concurrent reply its own buffer; proactive sends log immediately.
export type ReplyTrace = { lines: string[]; plugin?: string; archiveMs?: number; adapterMs?: number }
export const replyLogs = new AsyncLocalStorage<ReplyTrace>()
export function logDelivery(row: MessageCounts, origin?: string) {
  const line = messageLine(row, true)
  const buffer = replyLogs.getStore()
  if (buffer) buffer.lines.push(line)
  else writeLog('info', 'Stats', origin ? [origin, line] : [line])
}
