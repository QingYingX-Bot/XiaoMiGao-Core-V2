import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { Statistics, settings } from '../../../lib/statistics/service.js'
import { meta, messageEvent } from '../fixtures/statistics-events.mjs'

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
  assert.equal(db.version, 7)
  assert.equal(result.total, 1)
  assert.equal(result.uniqueCommands, 1)
  assert.equal(db.commandStats({ account: '456', group: 'g' }).total, 1)
  assert.equal(db.commandStats({ account: '456', group: 'other' }).total, 0)
  assert.equal(db.commandStats({ account: '456', user: 'alice' }).total, 1)
  assert.equal(db.commandStats({ account: '456', user: 'bob' }).total, 0)
  assert.deepEqual({ ...result.commands[0] }, {
    command: '#水群查询',
    plugin: '水群统计',
    handler: 'show',
    count: 1,
    users: 1,
  })
  assert.equal(result.outcomes.handled, 1)
  assert.equal(result.outcomes.permission, 1)
  const second = db.ingest(messageEvent('other-chat', { ...base, scene: 'private', conversation: 'alice' })).id
  db.process({ id: second, result: 'handled', plugin: '水群统计', command: 'show', commandText: '#水群查询' })
  const both = db.commandStats({ account: '456' })
  assert.equal(both.users, 1)
  assert.equal(both.commands[0].users, 1)
  assert.equal(both.total, 2)
  const row = db.get('select command_text,rule_name,permission from message_processing where message_id=?', ok)
  assert.deepEqual({ ...row }, { command_text: '#水群查询', rule_name: '^[#/]水群查询', permission: 'all' })
})

test('commandStats counts completed no-prefix handlers and ignores unfinished outcomes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'migao-cmdstats-'))
  const cfg = settings({ config: root })
  cfg.media.mode = 'metadata'
  const db = new Database(root, cfg)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const base = { account: { app: '456', bot: '456', self: '456' } }
  const add = (key, content) => db.ingest(messageEvent(key, { ...base, content })).id

  const noPrefix = add('no-prefix', 'jrzz')
  db.process({ id: noPrefix, result: 'handled', plugin: '今日猪猪', command: 'today' })
  const prefixed = add('prefixed', '#今日猪猪')
  db.process({ id: prefixed, result: 'handled', plugin: '今日猪猪', command: 'today', commandText: '#今日猪猪' })
  const legacy = add('legacy', 'jrys')
  db.process({ id: legacy, result: 'handled', plugin: '每日运势', command: 'sign' })
  db.run('UPDATE message_processing SET command_text=NULL WHERE message_id=?', legacy)
  const denied = add('denied', '#今日猪猪')
  db.process({ id: denied, result: 'ignored', reason: 'permission', plugin: '今日猪猪', command: 'today', commandText: '#今日猪猪' })
  const failed = add('failed', 'jrzz')
  db.process({ id: failed, result: 'failed', plugin: '今日猪猪', command: 'today' })

  const result = db.commandStats({ account: '456', from: '0001-01-01', to: db.day(), limit: 10 })
  assert.equal(result.total, 3)
  assert.equal(result.outcomes.handled, 3)
  assert.equal(result.outcomes.permission, 1)
  assert.deepEqual(result.commands.map((x) => [x.command, x.plugin, x.count]), [
    ['#今日猪猪', '今日猪猪', 1],
    ['今日猪猪/today', '今日猪猪', 1],
    ['每日运势/sign', '每日运势', 1],
  ])
  assert.deepEqual(result.plugins.map((x) => [x.plugin, x.count]), [
    ['今日猪猪', 2],
    ['每日运势', 1],
  ])
  assert.equal(db.dashboard().all[2].commands, 3)
})

test('commandStats maps legacy adapter plugin names to display names', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'migao-cmdstats-'))
  const cfg = settings({ config: root })
  cfg.media.mode = 'metadata'
  const db = new Database(root, cfg)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const base = { account: { app: '456', bot: '456', self: '456' } }
  const add = (key, plugin, command, text, rule) => {
    const id = db.ingest(messageEvent(key, { ...base, content: text })).id
    db.process({ id, result: 'handled', plugin, command, commandText: text, rule, permission: 'master', master: true })
  }
  add('legacy-qbot', 'QQBotAdapter', 'List', '#qbot账号', '^#qbot账号$')
  add('new-qbot', 'QQBot适配器', 'List', '#qbot账号', '^#qbot账号$')
  add('legacy-icqq', 'ICQQAdapter', 'List', '#QQ账号', '^#[Qq]+账号$')
  const result = db.commandStats({ account: '456', from: '0001-01-01', to: db.day(), limit: 10 })
  assert.equal(result.uniquePlugins, 2)
  assert.deepEqual(result.plugins.map((x) => ({ plugin: x.plugin, count: x.count })), [
    { plugin: 'QQBot适配器', count: 2 },
    { plugin: 'QQ适配器', count: 1 },
  ])
  assert.ok(result.commands.some((x) => x.plugin === 'QQBot适配器' && x.count === 2))
  assert.ok(result.commands.some((x) => x.plugin === 'QQ适配器' && x.count === 1))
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
  let queried
  const oldCommands = globalThis.Bot.statistics.commands
  globalThis.Bot.statistics.commands = async (o) => {
    queried = o
    return oldCommands(o)
  }
  const p = new Plugin()
  p.e = { msg: '#命令统计 月 10', user_id: 'alice', self_id: '456', account: { id: 'other' }, statisticsIdentity: { account: '456' }, isMaster: true }
  p.reply = (value) => value
  p.render = async (_, data) => data.documentHtml
  const html = await p.show()
  assert.equal(queried.account, '456')
  assert.match(html, /bot\.stats\.report/)
  assert.match(html, /命令调用统计/)
  assert.match(html, /命令排行/)
  assert.match(html, /#帮助/)

  p.render = async () => false
  const text = await p.show()
  assert.match(text, /命令调用统计/)
  assert.match(text, /1\. #帮助 · 2 次 · 帮助\/help/)
  assert.match(text, /插件分布：帮助 2 · 状态统计 1/)
  p.e.msg = '#群命令统计'
  p.e.isPrivate = true
  assert.match(await p.show(), /请在群内使用/)
  p.e.isPrivate = false
  p.e.group_id = '456:g'
  assert.match(await p.show(), /本群/)
  assert.equal(queried.group, 'g')
  assert.equal(queried.account, '456')
  p.e.msg = '#全局命令统计'
  assert.match(await p.show(), /所有机器人/)
  assert.equal(queried.account, undefined)
  assert.equal(queried.group, undefined)
  p.e.msg = '#我的命令统计'
  p.e.user_id = '456:alice'
  await p.show()
  assert.equal(queried.user, 'alice')
  p.e.msg = '#群命令统计 周 5'
  await p.show()
  assert.equal(queried.group, 'g')
  assert.equal(queried.limit, 5)
  p.e.msg = '#全局命令统计'
  await p.show()
  assert.equal(queried.account, undefined)
  p.e.isMaster = false
  assert.match(await p.show(), /仅主人/)
  p.e.msg = '#我的命令统计'
  await p.show()
  assert.equal(queried.user, 'alice')
  assert.equal(queried.account, '456')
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
  class Skip extends Plugin {
    constructor() { super({ name: 'skip', priority: 1, event: 'message', rule: [{ reg: '^#测试', fnc: 'handle' }] }) }
    handle() { return false }
  }
  class Hit extends Plugin {
    constructor() { super({ name: 'hit', priority: 2, event: 'message', rule: [{ reg: '^#测试', fnc: 'handle', permission: 'all' }] }) }
    handle() { return true }
  }
  class NoPrefix extends Plugin {
    constructor() { super({ name: 'noprefix', priority: 2, event: 'message', rule: [{ reg: '^jrzz$', fnc: 'handle', permission: 'all' }] }) }
    handle() { return true }
  }
  await l.loadPlugin({ name: 'skip', path: 'skip' }, Skip)
  await l.loadPlugin({ name: 'hit', path: 'hit' }, Hit)
  await l.loadPlugin({ name: 'noprefix', path: 'noprefix' }, NoPrefix)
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

    l.dealEvent = (e) => { e.only_reply_at = true; e.msg = 'jrzz' }
    await l.deal({ post_type: 'message', message_type: 'private', self_id: 'bot', user_id: 'u', message: [], __statId: 3 })
    assert.equal(captured.result, 'handled')
    assert.equal(captured.plugin, 'noprefix')
    assert.equal(captured.commandText, 'noprefix/handle')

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

test('loader appends command token to hit log and keeps message stats debug separate', async (t) => {
  const { PluginsLoader } = await import('../../../lib/core/loader.js')
  const { default: Plugin } = await import('../../../lib/core/plugin.js')
  const { setLog, logger, writeLog } = await import('../../../lib/core/log.js')
  const { messageLine } = await import('../../../lib/statistics/log-counts.js')
  const previousLevel = logger.getLevel()
  setLog('debug')
  logger.setWriteFile(false)
  const lines = []
  t.mock.method(console, 'log', (line) => lines.push(String(line)))
  t.after(() => {
    logger.setWriteFile(true)
    setLog(previousLevel)
  })
  const strip = (line) => line.replace(/\u001b\[[0-9;]*m/g, '')
  const l = new PluginsLoader()
  l.pushCount = () => {}
  l.checkBlack = () => true
  l.checkLimit = () => true
  l.reply = () => {}
  class Hit extends Plugin {
    displayName = '测试命中'
    constructor() { super({ name: 'hit', priority: 2, event: 'message', rule: [{ reg: '^#测试', fnc: 'handle', permission: 'all' }] }) }
    handle() { return true }
  }
  class Denied extends Plugin {
    constructor() { super({ name: 'denied', priority: 3, event: 'message', rule: [{ reg: '^#拒绝', fnc: 'handle', permission: 'master' }] }) }
    handle() { return true }
  }
  await l.loadPlugin({ name: 'hit', path: 'hit' }, Hit)
  await l.loadPlugin({ name: 'denied', path: 'denied' }, Denied)
  l.buildEventIndex()
  const old = globalThis.Bot
  assert.ok(lines.map(strip).some(line => line.includes('加载插件 [hit][测试命中]')))
  const received = new Set()
  const admitted = []
  globalThis.Bot = { statistics: {
    admit: async id => { admitted.push(id) },
    takeCounts(id, log) {
      if (received.has(id)) return
      received.add(id)
      const row = { day: '今日', scene: 'private', total: id, conversation: id }
      if (log) {
        const line = messageLine(row, false, log.reason)
        writeLog('info', 'Stats', log.origin ? [log.origin, line] : line)
      }
      return row
    },
    logStats: async (origin, line) => {
      writeLog('info', 'Stats', origin ? [origin, line] : line)
    },
    process: async ({ result }) => result === 'handled' ? { commands: { day: '今日', total: 10, calls: 5 } } : {},
  } }
  try {
    l.dealEvent = (e) => { e.only_reply_at = true; e.msg = '#测试 参数' }
    await l.deal({ post_type: 'message', message_type: 'private', self_id: 'bot', user_id: 'u', message: [], __statId: 1 })
    const hitLines = lines.map(strip)
    assert.ok(hitLines.find((line) => line.includes('中 ▶'))?.includes('命令 #测试'))
    assert.ok(!hitLines.some(line => /规则|handled|ignored|pending/.test(line)))
    assert.ok(hitLines.findIndex(line => line.includes('收 ◀ 今日')) < hitLines.findIndex(line => line.includes('中 ▶')))
    assert.ok(hitLines.find((line) => line.includes('完成 hit'))?.includes('今日命令 · 本机 9 → 10 · 本机 #测试 4 → 5'))
    assert.ok(!hitLines.some((line) => line.includes('统计处理 · 命令') || line.includes('统计处理 · 消息')))

    lines.length = 0
    l.dealEvent = (e) => { e.only_reply_at = true; e.msg = '#拒绝' }
    await l.deal({ post_type: 'message', message_type: 'private', self_id: 'bot', user_id: 'u', message: [], __statId: 2 })
    const deniedLines = lines.map(strip)
    assert.ok(deniedLines.find((line) => line.includes('中 ▶'))?.includes('命令 #拒绝'))
    assert.ok(deniedLines.find((line) => line.includes('权限不足'))?.includes('#拒绝 · 未计入调用'))
    assert.ok(!deniedLines.some((line) => line.includes('统计处理 · 命令') || line.includes('统计处理 · 消息')))

    lines.length = 0
    l.dealEvent = (e) => { e.only_reply_at = true; e.msg = '你好' }
    await l.deal({ post_type: 'message', message_type: 'private', self_id: 'bot', user_id: 'u', message: [], __statId: 3 })
    assert.equal(lines.map(strip).filter(line => line.includes('收 ◀ 今日接收 · 当前私聊 2 → 3 · 本机 2 → 3')).length, 1)
    assert.ok(!lines.some(line => /未命中|ignored|pending|捕获/.test(line)))
    assert.deepEqual(admitted, [1, 2])
    await l.deal({ post_type: 'message', message_type: 'private', reply_id: 'x', message: [], __statId: 6 })
    assert.deepEqual(admitted, [1, 2, 6])

    lines.length = 0
    l.dealEvent = e => { e.only_reply_at = true; e.msg = '#未知 参数' }
    await l.deal({ post_type: 'message', message_type: 'private', self_id: 'bot', user_id: 'u', message: [], __statId: 5 })
    assert.ok(lines.map(strip).some(line => line.endsWith('未匹配命令 · #未知')))
    assert.ok(!lines.some(line => line.includes('今日命令')))

    lines.length = 0
    l.checkBlack = () => false
    await l.deal({ post_type: 'message', message_type: 'private', self_id: 'bot', user_id: 'u', message: [], __statId: 4 })
    assert.ok(lines.map(strip).some((line) => line.includes('本机 3 → 4') && line.includes('黑名单')))
  } finally {
    globalThis.Bot = old
    await l.stop()
  }
})

test('worker returns transaction counts for delayed dispatch, replies, duplicates and restart', async (t) => {
  const { setLog, logger } = await import('../../../lib/core/log.js')
  const { replyLogs, messageLine } = await import('../../../lib/statistics/log-counts.js')
  const root = mkdtempSync(join(tmpdir(), 'migao-counts-'))
  const paths = { config: root, pending: join(root, 'pending') }
  const cfg = settings(paths)
  cfg.media.mode = 'metadata'
  const level = logger.getLevel()
  setLog('debug')
  logger.setWriteFile(false)
  let s = new Statistics(paths, null, cfg)
  t.after(async () => {
    await s.close()
    setLog(level)
    logger.setWriteFile(true)
    rmSync(root, { recursive: true, force: true })
  })
  await s.start()
  const capture = (id, options) => s.capture(meta, messageEvent(id, { requireDispatch: true, ...options }))
  const [a, b] = await Promise.all([capture('a'), capture('b')])
  assert.equal((await capture('a')).duplicate, true)
  await s.admit(b.id)
  assert.equal(messageLine(s.takeCounts(b.id), false), '收 ◀ 今日接收 · 本群成员 1 → 2 · 用户全会话 1 → 2 · 本群 1 → 2 · 本机 1 → 2 · 全局 1 → 2')
  await s.admit(a.id)
  assert.equal(messageLine(s.takeCounts(a.id), false), '收 ◀ 今日接收 · 本群成员 0 → 1 · 用户全会话 0 → 1 · 本群 0 → 1 · 本机 0 → 1 · 全局 0 → 1')
  const handle = (id, commandText) => s.process({ id, result: 'handled', commandText })
  assert.deepEqual((await handle(a.id, '#帮助')).commands, { day: '今日', scene: 'group', conversation: 1, user: 1, global: 1, total: 1, calls: 1 })
  assert.equal((await handle(a.id, '#帮助')).commands, undefined)
  assert.deepEqual((await handle(b.id, '#状态')).commands, { day: '今日', scene: 'group', conversation: 2, user: 2, global: 2, total: 2, calls: 1 })
  const lines = []
  const trace = { lines }
  await replyLogs.run(trace, () => s.delivery({ ...meta, scene: 'group', target: 'g', ms: 23 },
    [{ id: 'out', status: 'sent' }, { id: 'out', status: 'sent' }, { status: 'failed' }], 'reply', []))
  assert.equal(trace.adapterMs, 23)
  assert.ok(trace.archiveMs >= 0)
  assert.deepEqual(lines, ['发 ▶ 今日发送 · 本群 0 → 1 · 本机 0 → 1 · 全局 0 → 1'])
  const c = await capture('c', { scene: 'private' })
  s.markDequeued(c.id)
  await s.admit(c.id)
  const privateCounts = s.takeCounts(c.id)
  assert.ok(privateCounts.trace.dequeued >= privateCounts.trace.ready)
  assert.equal(messageLine(privateCounts, false), '收 ◀ 今日接收 · 当前私聊 0 → 1 · 用户全会话 2 → 3 · 本机 2 → 3 · 全局 2 → 3')
  await s.process({ id: c.id, result: 'ignored', reason: 'permission', commandText: '#帮助' })
  await s.close()
  setLog('info')
  s = new Statistics(paths, null, cfg)
  await s.start()
  const d = await capture('d')
  await s.admit(d.id)
  const dCounts = s.takeCounts(d.id)
  assert.ok(dCounts.trace)
  assert.equal(messageLine(dCounts, false), '收 ◀ 今日接收 · 本群成员 2 → 3 · 用户全会话 3 → 4 · 本群 2 → 3 · 本机 3 → 4 · 全局 3 → 4')
  assert.deepEqual((await handle(d.id, '#帮助')).commands, { day: '今日', scene: 'group', conversation: 3, user: 3, global: 3, total: 3, calls: 2 })
  const yesterday = await capture('yesterday', { timestamp: Date.now() - 86400000 })
  const prior = (await handle(yesterday.id, '#帮助')).commands
  assert.notEqual(prior.day, '今日')
  assert.equal(prior.total, 1)
  assert.equal(prior.calls, 1)
  const other = await s.capture({ ...meta, app: '987', bot: '654' }, messageEvent('other', { requireDispatch: true }))
  assert.deepEqual((await handle(other.id, '#帮助')).commands, { day: '今日', scene: 'group', conversation: 1, user: 1, global: 4, total: 1, calls: 1 })
  const last = await capture('last')
  assert.deepEqual((await handle(last.id, '#帮助')).commands, { day: '今日', scene: 'group', conversation: 4, user: 4, global: 5, total: 4, calls: 3 })
  assert.equal(s.failed, 0)
})

test('inbound timing only reports slow captures and separates waiting after archive', async () => {
  const { receiveTiming } = await import('../../../lib/statistics/log-counts.js')
  const trace = { start: 0, queued: 1, writing: 11, stored: 117, ready: 119 }
  assert.equal(receiveTiming(trace, 120, 10), '')
  assert.match(receiveTiming({ ...trace, dequeued: 200 }, 300, 50), /账号排队 81ms · 分发准备 100ms/)
  assert.equal(receiveTiming(trace, 300, 50), ' · 入站 350ms（预处理 1ms · 暂存 10ms · 入库 106ms · 回执清理 2ms · 待分发 181ms · 准入 50ms）')
})
