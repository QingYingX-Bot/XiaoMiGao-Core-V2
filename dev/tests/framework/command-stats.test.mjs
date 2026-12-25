import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { settings } from '../../../lib/statistics/service.js'
import { messageEvent } from '../fixtures/statistics-events.mjs'

test('commandStats aggregates handled commands and permission outcomes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'migao-cmdstats-'))
  const cfg = settings({ config: root })
  cfg.media.mode = 'metadata'
  const db = new Database(root, cfg)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const base = { account: { app: '456', bot: '456', self: '456' } }
  const ok = db.ingest(messageEvent('a', { ...base, content: '#水群查询 @x' })).id
  db.process({
    id: ok,
    result: 'handled',
    plugin: '水群统计',
    command: 'show',
    commandText: '#水群查询',
    rule: '^[#/]水群查询',
    permission: 'all',
    master: false,
    request: 'cmd-1',
  })
  const denied = db.ingest(messageEvent('b', { ...base, content: '#状态' })).id
  db.process({
    id: denied,
    result: 'ignored',
    reason: 'permission',
    plugin: '状态统计',
    command: 'status',
    commandText: '#状态',
    rule: '^#状态$',
    permission: 'master',
    master: false,
    request: 'cmd-2',
  })
  const result = db.commandStats({ account: '456', from: '0001-01-01', to: db.day(), limit: 10 })
  assert.equal(db.version, 5)
  assert.equal(result.total, 1)
  assert.equal(result.uniqueCommands, 1)
  assert.deepEqual({ ...result.commands[0] }, {
    command: '#水群查询',
    plugin: '水群统计',
    handler: 'show',
    count: 1,
    users: 1,
  })
  assert.equal(result.outcomes.handled, 1)
  assert.equal(result.outcomes.permission, 1)
  const row = db.get('select command_text,rule_name,permission from message_processing where message_id=?', ok)
  assert.deepEqual({ ...row }, { command_text: '#水群查询', rule_name: '^[#/]水群查询', permission: 'all' })
})

test('command stats plugin renders a card and falls back to text', async () => {
  const { default: Plugin } = await import('../../../plugins/system/command-stats.js')
  const old = globalThis.Bot
  globalThis.Bot = {
    statistics: {
      config: { enabled: true },
      commands: async () => ({
        from: '2026-12-01',
        to: '2026-12-25',
        total: 3,
        users: 2,
        uniqueCommands: 2,
        uniquePlugins: 1,
        commands: [
          { command: '#帮助', plugin: '帮助', handler: 'help', count: 2, users: 2 },
          { command: '#状态', plugin: '状态统计', handler: 'status', count: 1, users: 1 },
        ],
        plugins: [{ plugin: '帮助', count: 2 }, { plugin: '状态统计', count: 1 }],
        outcomes: { handled: 3, failed: 0, permission: 0, unknown: 0 },
        series: [{ day: '2026-12-24', count: 3 }],
      }),
    },
  }
  const p = new Plugin()
  p.e = { msg: '#命令统计 月 10', self_id: '456', account: { id: '456' }, isMaster: true }
  p.reply = (value) => value
  p.render = async (_, data) => data.documentHtml
  const html = await p.show()
  assert.match(html, /bot\.message\.card/)
  assert.match(html, /命令调用统计/)
  assert.match(html, /命令排行/)
  assert.match(html, /#帮助/)

  p.render = async () => false
  const text = await p.show()
  assert.match(text, /命令调用统计/)
  assert.match(text, /1\. #帮助 · 2 次 · 帮助\/help/)
  assert.match(text, /插件分布：帮助 2 · 状态统计 1/)
  globalThis.Bot = old
})

test('loader records only the final handled rule metadata and permission reason', async () => {
  const { PluginsLoader } = await import('../../../lib/core/loader.js')
  const { default: Plugin } = await import('../../../lib/core/plugin.js')
  const { setLog } = await import('../../../lib/core/log.js')
  setLog('off')
  const l = new PluginsLoader()
  l.pushCount = () => {}
  l.checkBlack = () => true
  l.checkLimit = () => true
  l.dealEvent = (e) => { e.only_reply_at = true; e.msg = '#测试 参数' }
  l.reply = () => {}
  l.setLimit = () => {}
  class Skip extends Plugin {
    constructor() { super({ name: 'skip', priority: 1, event: 'message', rule: [{ reg: '^#测试', fnc: 'handle' }] }) }
    handle() { return false }
  }
  class Hit extends Plugin {
    constructor() { super({ name: 'hit', priority: 2, event: 'message', rule: [{ reg: '^#测试', fnc: 'handle', permission: 'all' }] }) }
    handle() { return true }
  }
  await l.loadPlugin({ name: 'skip', path: 'skip' }, Skip)
  await l.loadPlugin({ name: 'hit', path: 'hit' }, Hit)
  l.buildEventIndex()
  const old = globalThis.Bot
  let captured
  globalThis.Bot = { statistics: { process: async (data) => { captured = data } } }
  try {
    await l.deal({ post_type: 'message', message_type: 'private', self_id: 'bot', user_id: 'u', message: [], __statId: 1 })
    assert.equal(captured.result, 'handled')
    assert.equal(captured.plugin, 'hit')
    assert.equal(captured.command, 'handle')
    assert.equal(captured.commandText, '#测试')
    assert.equal(captured.permission, 'all')
    assert.equal(captured.rule, '/^#测试/')

    class Denied extends Plugin {
      constructor() { super({ name: 'denied', priority: 3, event: 'message', rule: [{ reg: '^#拒绝', fnc: 'handle', permission: 'master' }] }) }
      handle() { return true }
    }
    await l.loadPlugin({ name: 'denied', path: 'denied' }, Denied)
    l.buildEventIndex()
    l.dealEvent = (e) => { e.only_reply_at = true; e.msg = '#拒绝' }
    await l.deal({ post_type: 'message', message_type: 'private', self_id: 'bot', user_id: 'u', message: [], __statId: 2 })
    assert.equal(captured.result, 'ignored')
    assert.equal(captured.reason, 'permission')
    assert.equal(captured.plugin, 'denied')
    assert.equal(captured.commandText, '#拒绝')
    assert.equal(captured.permission, 'master')
  } finally {
    globalThis.Bot = old
    await l.stop()
  }
})
