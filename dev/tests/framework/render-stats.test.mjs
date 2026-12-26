import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { settings } from '../../../lib/statistics/service.js'

test('render_events records samples and renderStats aggregates them', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'migao-render-stats-'))
  const cfg = settings({ config: root })
  const db = new Database(root, cfg)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  db.recordRenderEvent({ ok: true, account: '456', templateKey: 'system/help', pluginKey: '帮助', backend: 'shotium', format: 'png', inputBytes: 1000, outputBytes: 500000, durationMs: 191, queueMs: 0, prepareMs: 16, backendMs: 175, encodeMs: 40 })
  db.recordRenderEvent({ ok: true, templateKey: 'system/status', pluginKey: '状态统计', backend: 'shotium', format: 'png', cacheHit: true, inputBytes: 900, outputBytes: 150000, durationMs: 180 })
  db.recordRenderEvent({ ok: false, templateKey: 'system/help', pluginKey: '帮助', backend: 'shotium', format: 'png', durationMs: 300, errorCode: 'render_failed' })
  const result = db.renderStats({ from: '0001-01-01', to: db.day(), limit: 5 })
  assert.equal(db.version, 6)
  assert.equal(db.renderStats({ account: "456" }).summary.count, 1)
  assert.equal(db.renderStats({ account: "789" }).summary.count, 0)
  assert.equal(result.summary.count, 3)
  assert.equal(result.summary.ok, 2)
  assert.equal(result.summary.fail, 1)
  assert.equal(result.summary.cacheHits, 1)
  assert.ok(Math.abs(result.summary.cacheHitRate - 100 / 3) < 1e-6)
  assert.equal(result.templates[0].key, 'system/help')
  assert.equal(result.templates[0].count, 2)
  assert.equal(result.plugins[0].key, '帮助')
  assert.equal(result.backends[0].key, 'shotium')
  assert.equal(result.formats[0].format, 'png')
  assert.equal(result.errors[0].code, 'render_failed')
})

test('render stats plugin renders a card and falls back to text', async () => {
  const { default: Plugin } = await import('../../../plugins/system/render-stats.js')
  const old = globalThis.Bot
  globalThis.Bot = {
    statistics: {
      config: { enabled: true },
      renderStats: async () => ({
        from: '2026-12-01',
        to: '2026-12-25',
        summary: {
          count: 2,
          ok: 2,
          fail: 0,
          successRate: 100,
          avgMs: 185,
          p50Ms: 180,
          p95Ms: 190,
          maxMs: 191,
          inputBytes: 1900,
          outputBytes: 650000,
          cacheHits: 1,
          cacheHitRate: 50,
        },
        series: [{ day: '2026-12-25', count: 2 }],
        templates: [{ key: 'system/help', count: 1, plugin: '帮助' }],
        plugins: [{ key: '帮助', count: 1, share: 0.5 }, { key: '状态统计', count: 1, share: 0.5 }],
        backends: [{ key: 'shotium', count: 2 }],
        formats: [{ format: 'png', count: 2, outputBytes: 650000 }],
        errors: [],
      }),
    },
  }
  const p = new Plugin()
  p.e = { msg: '#渲染统计 月 10', self_id: '456', account: { id: '456' }, isMaster: true }
  p.reply = (value) => value
  p.render = async (_, data) => data.documentHtml
  const html = await p.show()
  assert.match(html, /bot\.stats\.report/)
  assert.match(html, /渲染统计/)
  assert.match(html, /模板排行/)
  assert.match(html, /缓存命中 1（50.0%）/)
  p.render = async () => false
  const text = await p.show()
  assert.match(text, /渲染 2 次/)
  assert.match(text, /模板排行/)
  assert.match(text, /缓存命中 1（50.0%）/)
  globalThis.Bot = old
})

test('render worker derives daily template, plugin and global counts from committed non-probe events', async t => {
  const { Statistics } = await import('../../../lib/statistics/service.js')
  const root = mkdtempSync(join(tmpdir(), 'migao-render-daily-'))
  const paths = { pending: join(root, 'pending'), config: root }
  const cfg = settings(paths)
  cfg.media.mode = 'metadata'
  let s = new Statistics(paths, null, cfg)
  t.after(async () => {
    await s.close()
    rmSync(root, { recursive: true, force: true })
  })
  await s.start()
  const emit = (options = {}) => s.renderEvent({ templateKey: 'system/help', pluginKey: '帮助', ok: true, ...options })
  assert.equal((await emit({ isProbe: true })).counts, undefined)
  const [first, other, cached] = await Promise.all([emit(), emit({ templateKey: 'other', ok: false }), emit({ cacheHit: true })])
  assert.equal(first.counts.total, 1)
  assert.equal(other.counts.template, 1)
  assert.equal(other.counts.plugin, 2)
  assert.deepEqual(cached.counts, { day: '今日', template: 2, plugin: 3, total: 3, cache: 1 })
  await s.close()
  s = new Statistics(paths, null, cfg)
  await s.start()
  assert.equal((await emit({ ts: Date.now() - 86400000 })).counts.total, 1)
  assert.deepEqual((await emit({ cacheHit: true, pluginKey: 'other' })).counts,
    { day: '今日', template: 3, plugin: 1, total: 4, cache: 2 })
})
