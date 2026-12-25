import { randomUUID } from 'node:crypto'
import { MiGaoPlugin } from 'migao'
import { renderService } from 'migao/core'
import { botMessageCard } from './message-stats/classic/bot-card.mjs'
import { wrapHtml } from './message-stats/classic/templates.mjs'
import { parseRange, chinaDayOf } from './message-stats/range.mjs'

const fmt = (n) => Number(n ?? 0).toLocaleString('zh-CN')
const fmtMs = (n) => `${Number(n ?? 0).toFixed(Number(n ?? 0) >= 100 ? 0 : 1)}ms`
const fmtBytes = (bytes) => {
  const n = Number(bytes ?? 0)
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(2)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${Math.round(n)} B`
}
const RANGE_KEYS = new Set(['日', '今天', '今日', '当天', '周', '本周', '这周', '月', '本月', '这个月', '年', '今年', '本年', '总', '全部', '累计', '历史', '所有'])

function parseArgs(msg) {
  const args = String(msg ?? '').replace(/^#渲染统计/, '').trim().split(/\s+/).filter(Boolean)
  let rangeKey = '日'
  let limit = 10
  for (const arg of args) {
    if (RANGE_KEYS.has(arg) || /^近?\d+[天日]$/.test(arg)) rangeKey = arg
    else if (arg.toLowerCase() === 'all') limit = 200
    else if (/^\d+$/.test(arg)) limit = Math.max(1, Math.min(200, Number(arg)))
  }
  return { rangeKey, limit }
}

/**
 * #渲染统计 / #渲染重启
 *
 * 渲染统计读取 render_events 明细（模板、后端、耗时、字节、失败码），仅主人可用。
 */
export default class RenderStats extends MiGaoPlugin {
  constructor() {
    super({
      name: '渲染统计',
      dsc: '#渲染统计 #渲染重启',
      event: 'message',
      priority: 4000,
      rule: [
        { reg: /^#渲染统计(?:\s+.*)?$/, fnc: 'show', permission: 'master' },
        { reg: /^#渲染重启$/, fnc: 'restart', permission: 'master' },
      ],
    })
  }

  async show() {
    const stats = Bot.statistics
    if (!stats?.config?.enabled) return this.reply('消息统计未开启，渲染统计不可用')
    if (typeof stats.renderStats !== 'function') return this.reply('渲染统计不可用：统计服务尚未更新')

    const { rangeKey, limit } = parseArgs(this.e?.msg)
    const range = parseRange(rangeKey)
    const data = await stats.renderStats({ from: range.from, to: range.to, limit })
    const s = data.summary || {}
    const rangeLabel = range.allTime ? '全部时间' : `${range.from} ~ ${range.to}`
    const templates = (data.templates || []).map((item) => ({ label: item.key, count: Number(item.count || 0) }))
    const plugins = (data.plugins || []).map((item) => ({
      label: item.key,
      count: Number(item.count || 0),
      pct: Number(item.share || 0) * 100,
    }))
    const backends = (data.backends || []).map((item) => `${item.key} ${fmt(item.count)}`).join(' · ')
    const errors = (data.errors || []).map((item) => `${item.code} ${fmt(item.count)}`).join(' · ')
    const series = data.series || []
    const trend = series.length
      ? {
          title: '渲染趋势',
          labels: series.slice(-31).map((item) => String(item.day).slice(5)),
          values: series.slice(-31).map((item) => Number(item.count || 0)),
        }
      : undefined
    const empty = !Number(s.count || 0)
    const rangeNote = [
      `成功 ${fmt(s.ok)} · 失败 ${fmt(s.fail)} · P50 ${fmtMs(s.p50Ms)} · 最大 ${fmtMs(s.maxMs)}`,
      `输入 ${fmtBytes(s.inputBytes)} · 输出 ${fmtBytes(s.outputBytes)}`,
      backends ? `后端：${backends}` : '',
      errors ? `错误：${errors}` : '',
    ].filter(Boolean).join(' · ')

    const html = botMessageCard({
      title: '渲染统计',
      eyebrow: 'Render Stats',
      subtitle: `${rangeLabel} · 模板 ${fmt((data.templates || []).length)} 个 · 插件 ${fmt((data.plugins || []).length)} 个`,
      metrics: empty
        ? []
        : [
            { label: '渲染次数', value: fmt(s.count) },
            { label: '成功率', value: `${Number(s.successRate || 0).toFixed(1)}%` },
            { label: '平均耗时', value: fmtMs(s.avgMs) },
            { label: 'P95 耗时', value: fmtMs(s.p95Ms) },
            { label: '输出体积', value: fmtBytes(s.outputBytes) },
          ],
      groups: templates.length ? templates : undefined,
      groupsTitle: `模板排行（Top ${templates.length}）`,
      segments: plugins,
      platforms: [],
      segmentsTitle: '插件分布',
      trend,
      rangeNote,
      emptyNote: empty ? '该范围内没有渲染记录' : undefined,
      emptyHint: '渲染统计只记录实际调用渲染服务出图的请求',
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
      `渲染统计 · ${rangeLabel}`,
      '',
      `渲染 ${fmt(s.count)} 次（成功 ${fmt(s.ok)} / 失败 ${fmt(s.fail)}）· 成功率 ${Number(s.successRate || 0).toFixed(1)}%`,
      `平均 ${fmtMs(s.avgMs)} · P50 ${fmtMs(s.p50Ms)} · P95 ${fmtMs(s.p95Ms)} · 最大 ${fmtMs(s.maxMs)}`,
      `输入 ${fmtBytes(s.inputBytes)} · 输出 ${fmtBytes(s.outputBytes)}`,
    ]
    if (templates.length) {
      lines.push('', '模板排行')
      for (const [i, item] of templates.entries()) lines.push(`${i + 1}. ${item.label} · ${fmt(item.count)} 次`)
    }
    if (plugins.length) lines.push('', `插件分布：${plugins.map((p) => `${p.label} ${fmt(p.count)}`).join(' · ')}`)
    if (backends) lines.push(`后端分布：${backends}`)
    if (errors) lines.push(`错误：${errors}`)
    return this.reply(lines.join('\n'))
  }

  async restart() {
    try {
      const ids = await renderService.restart()
      return this.reply(`渲染器已重启：${(ids || []).join(' / ') || '无'}`)
    } catch (err) {
      return this.reply(`渲染器重启失败：${err?.message || err}`)
    }
  }
}
