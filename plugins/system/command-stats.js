import { randomUUID } from 'node:crypto'
import { MiGaoPlugin } from 'migao'
import { botMessageCard } from './message-stats/classic/bot-card.mjs'
import { wrapHtml } from './message-stats/classic/templates.mjs'
import { parseRange, shiftDays, chinaDayOf } from './message-stats/range.mjs'

const raw = (x) => (x == null ? undefined : String(x).replace(/^\d+:/, ''))
const fmt = (n) => Number(n ?? 0).toLocaleString('zh-CN')
const DAY_MS = 86_400_000
const RANGE_KEYS = new Set(['日', '今天', '今日', '当天', '周', '本周', '这周', '月', '本月', '这个月', '年', '今年', '本年', '总', '全部', '累计', '历史', '所有'])

function daySpan(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`)
  const b = Date.parse(`${to}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 1
  return Math.round((b - a) / DAY_MS) + 1
}

function parseArgs(msg) {
  const args = String(msg ?? '').replace(/^#命令统计/, '').trim().split(/\s+/).filter(Boolean)
  let rangeKey = '月'
  let limit = 10
  for (const arg of args) {
    if (RANGE_KEYS.has(arg) || /^近?\d+[天日]$/.test(arg)) rangeKey = arg
    else if (arg.toLowerCase() === 'all') limit = 200
    else if (/^\d+$/.test(arg)) limit = Math.max(1, Math.min(200, Number(arg)))
  }
  return { rangeKey, limit }
}

/**
 * #命令统计 [日|周|月|年|总] [N|all]
 *
 * 统计实际命中的命令调用，不记录聊天正文和参数；仅主人可用。
 */
export default class CommandStats extends MiGaoPlugin {
  constructor() {
    super({
      name: '命令统计',
      dsc: '#命令统计',
      event: 'message',
      priority: 4000,
      rule: [{ reg: /^#命令统计(?:\s+.*)?$/, fnc: 'show', permission: 'master' }],
    })
  }

  async show() {
    const stats = Bot.statistics
    if (!stats?.config?.enabled) return this.reply('消息统计未开启')
    if (typeof stats.commands !== 'function') return this.reply('命令统计不可用：统计服务尚未更新')

    const { rangeKey, limit } = parseArgs(this.e?.msg)
    const range = parseRange(rangeKey)
    const account = raw(this.e?.account?.id || this.e?.self_id)
    const data = await stats.commands({ account, from: range.from, to: range.to, limit })
    const rangeLabel = range.allTime ? '全部时间' : `${range.from} ~ ${range.to}`
    const total = Number(data.total || 0)
    const failed = Number(data.outcomes?.failed || 0)
    const permission = Number(data.outcomes?.permission || 0)
    const unknown = Number(data.outcomes?.unknown || 0)

    const commands = (data.commands || []).map((item) => ({
      label: item.command,
      count: Number(item.count || 0),
      plugin: item.plugin || '',
      handler: item.handler || '',
    }))
    const plugins = (data.plugins || []).map((item) => ({
      label: item.plugin || '未知',
      count: Number(item.count || 0),
      pct: total ? (Number(item.count || 0) / total) * 100 : 0,
    }))

    let trend
    if (!range.allTime && total > 0 && daySpan(range.from, range.to) <= 31) {
      const byDay = new Map((data.series || []).map((item) => [String(item.day), Number(item.count || 0)]))
      const labels = []
      const values = []
      const days = daySpan(range.from, range.to)
      for (let i = 0; i < days; i += 1) {
        const day = shiftDays(range.from, i)
        labels.push(day.slice(5))
        values.push(byDay.get(day) ?? 0)
      }
      const peak = values.reduce((best, value, index) => (value > best.value ? { value, index } : best), { value: -1, index: 0 })
      trend = {
        title: '调用趋势',
        labels,
        values,
        note: peak.value > 0 ? `峰值 ${labels[peak.index]} · ${fmt(peak.value)} 次` : undefined,
      }
    }

    const html = botMessageCard({
      title: '命令调用统计',
      eyebrow: 'Command Stats',
      subtitle: `${rangeLabel} · 仅统计最终命中的命令`,
      metrics: total
        ? [
            { label: '调用总数', value: fmt(total) },
            { label: '独立命令', value: fmt(data.uniqueCommands) },
            { label: '独立插件', value: fmt(data.uniquePlugins) },
            { label: '调用用户', value: fmt(data.users) },
          ]
        : [],
      groups: commands.length ? commands : undefined,
      groupsTitle: `命令排行（Top ${commands.length}）`,
      segments: plugins,
      platforms: [],
      segmentsTitle: '插件分布',
      trend,
      rangeNote: `失败 ${fmt(failed)} · 无权限 ${fmt(permission)} · 未识别 ${fmt(unknown)} · 参数与聊天内容不记录`,
      emptyNote: total ? undefined : '该范围内没有命令调用记录',
      emptyHint: '命令调用统计只记录带前缀并实际命中的指令',
    })

    try {
      const img = await this.render('ranking', {
        selector: '#container',
        documentHtml: wrapHtml(html, ''),
        imgType: 'png',
        saveId: randomUUID(),
      })
      if (img) return this.reply(img)
    } catch {}

    const lines = [
      `命令调用统计 · ${rangeLabel}`,
      '',
      `调用总数 ${fmt(total)} · 独立命令 ${fmt(data.uniqueCommands)} · 独立插件 ${fmt(data.uniquePlugins)} · 调用用户 ${fmt(data.users)}`,
      `失败 ${fmt(failed)} · 无权限 ${fmt(permission)} · 未识别 ${fmt(unknown)}`,
      '',
    ]
    if (!commands.length) lines.push('该范围内没有命令调用记录')
    for (const [i, item] of commands.entries()) {
      lines.push(`${i + 1}. ${item.label} · ${fmt(item.count)} 次${item.plugin ? ` · ${item.plugin}/${item.handler || '—'}` : ''}`)
    }
    if (plugins.length) lines.push('', `插件分布：${plugins.map((p) => `${p.label} ${fmt(p.count)}`).join(' · ')}`)
    return this.reply(lines.join('\n'))
  }
}
