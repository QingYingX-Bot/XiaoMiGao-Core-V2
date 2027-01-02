import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { settings } from '../../../lib/statistics/service.js'
import { parseEvent } from '../../../lib/statistics/parser.js'
import { messageEvent } from '../fixtures/statistics-events.mjs'

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'migao-z207-'))
  const cfg = settings({ config: root })
  cfg.media.mode = 'metadata'
  cfg.ranking.avatar = false
  const db = new Database(root, cfg)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  let n = 0
  function add(user, group = 'g', day = 0, extras = {}, bot = '456') {
    const id = String(++n)
    return db.ingest(messageEvent(extras.messageId ?? id, {
      conversation: group || user,
      scene: group ? 'group' : 'private',
      user,
      nickname: extras.nickname ?? '同名',
      content: extras.content ?? '测试',
      parts: extras.parts,
      index: extras.index,
      replyTo: extras.replyTo,
      replyIndex: extras.replyIndex,
      timestamp: Date.now() - day * 86400000,
      account: { app: bot, bot, self: bot },
      extra: extras.out ? { out: true } : undefined,
    }))
  }
  return { db, cfg, add }
}
test('Z199 reply IDs take precedence over reused indexes and backfill only in their own conversation', (t) => {
  const { db, add } = setup(t)
  add('u', 'g', 0, { replyTo: 'correct', replyIndex: 7 })
  add('v', 'g', 0, { messageId: 'wrong', index: 7 })
  add('v', 'h', 0, { messageId: 'correct' })
  const nested = parseEvent(messageEvent('nested', { content: '答复', parts: [{ type: 'text', text: '答复' }, { type: 'reply', children: [{ type: 'text', text: '旧消息' }] }] }))
  assert.equal(nested.f.reply_count, 1)
  assert.equal(nested.plain, '答复')
  const ref = () => db.get('select * from message_references')
  assert.equal(ref().resolution_state, 'pending')
  const { id } = add('v', 'g', 0, { messageId: 'correct' })
  assert.equal(ref().target_message_id, id)
  add('u', 'g', 0, { replyTo: 'correct' })
  assert.equal(db.get('select count(*) n from message_references where target_message_id=?', id).n, 2)
  assert.equal(db.get('select count(*) n from messages where is_reply=1').n, 2)
})
test('Z200–201 aggregate across groups, dedupe days, retain scope, names and visibility through rebuild', async (t) => {
  const { db, add } = setup(t)
  add('me')
  add('me', 'h')
  add('me', 'g', 1)
  add('me', 'h', 3)
  add('other')
  add('me', '')
  add('me', 'g', 0, {}, '789')
  const opt = { account: '456', user: 'me', range: 'total' }
  for (const reparse of [false, true]) {
    await db.rebuild({ reparse })
    const rows = db.rank(opt).rows
    assert.deepEqual(
      rows.map((x) => [x.platform_id, x.n, x.days, x.chars, x.total]),
      [
        ['me', 4, 3, 8, 5],
        ['other', 1, 1, 2, 5],
      ],
    )
    assert.equal(db.rank({ ...opt, group: 'g' }).rows[0].n, 2)
    assert.equal(db.rank({ ...opt, mode: 'summary' }).summary.users, 2)
    const detail = db.rank({ ...opt, mode: 'detail' })
    assert.equal(detail.totals.streak, 2)
    assert.equal(
      detail.types.reduce((s, x) => s + x.n, 0),
      4,
    )
    assert.equal(db.rank({ ...opt, mode: 'activity' }).rows.length, 2)
    assert.equal(db.verify({ deep: true }).ok, true)
  }
  db.run(
    "update members set visibility='hidden' where conversation_id=(select id from conversations where platform_id='h')",
  )
  assert.equal(db.rank(opt).rows[0].n, 2)
  assert.equal(db.rank({ ...opt, mode: 'detail' }).types[0].n, 2)
})
test('Z202–203 member rank pagination, total shares, caller outside the top, escaped names and original content weight', (t) => {
  const raw = messageEvent('weight', { content: '👩‍💻 A', parts: [{ type: 'text', text: '👩‍💻 A' }, { type: 'image', attachment: { content_type: 'image/png' } }] })
  assert.equal(parseEvent(raw).f.content_weight, 4)
  assert.equal(parseEvent(raw, 1).f.content_weight, 3)
  const { db, add } = setup(t)
  add('x', 'g', 4, { nickname: '<script>1</script>' })
  add('x')
  add('me')
  const v = db.waterMembers({
    account: '456',
    rankFor: 'me',
    from: '1970-01-01',
    to: db.day(),
    page: 1,
    pageSize: 1,
    includeHidden: true,
  })
  assert.equal(v.items[0].share, 0.6667)
  assert.equal(v.rankFor.rank, 2)
  assert.equal(v.rankFor.user.share, 0.3333)
})
test('Z201–204 commands use actual aggregates, cross-group personal periods and classic templates', async (t) => {
  const { db, cfg, add } = setup(t)
  add('me')
  add('me', 'h')
  add('me', '')
  add('x')
  const { default: Plugin } = await import('../../../plugins/system/message-stats.js')
  const old = globalThis.Bot
  t.after(() => (globalThis.Bot = old))
  globalThis.Bot = {
    statistics: {
      config: cfg,
      rank: (o) => db.rank(o),
      waterScope: (o) => db.waterScope(o),
      waterOverview: (o) => db.waterOverview(o),
      waterMembers: (o) => db.waterMembers(o),
      waterMember: (o) => db.waterMember(o),
      waterGroups: (o) => db.waterGroups(o),
      waterGroup: (o) => db.waterGroup(o),
      waterVisibility: (o) => db.waterVisibility(o),
      overview: () => ({ recvAll: 12, sendAll: 3, recv: 1, send: 0, users: 1, groups: 0, groupUsers: 0, privateUsers: 1, identities: 1 }),
      trend: (o) => db.rank({ ...o, mode: 'trend', range: 7 }),
    },
  }
  const p = new Plugin()
  p.render = async (_, data) => {
    assert.equal(data.selector, '#container')
    return data.documentHtml
  }
  p.reply = (text) => text
  const show = (msg, extra = {}) =>
    p.show({
      msg: '#' + msg,
      isMaster: true,
      group_id: 'display',
      self_id: '456',
      statisticsIdentity: { user: 'me', group: 'g' },
      ...extra,
    })
  const html = await show('水群总榜')
  assert.match(html, /总榜 · 全部群/)
  assert.equal(html.split('（你）').length, 2)
  assert.match(html, /4 字/)
  assert.match(await show('水群榜'), /月榜 · 本群/)
  const groupStatsHtml = await show('水群统计')
  assert.match(groupStatsHtml, /bot.message.card/)
  assert.doesNotMatch(groupStatsHtml, /私聊消息|私聊用户/)
  assert.match(await show('水群查询'), /bot.message.detail/)
  assert.match(await show('水群信息'), /记录用户数：2 人/)
  db.ingest(messageEvent('bot1', {
    scene: 'group',
    conversation: 'g',
    user: 'self',
    nickname: '机器人',
    content: '机器人',
    account: { app: '456', bot: '456', self: '456' },
    extra: { out: true },
  }))
  const bot = db.rank({ account: '456', group: 'g', mode: 'botDetail', range: 'today' })
  assert.equal(bot.rows.length, 24)
  assert.equal(bot.botTotals.chars, 3)
  assert.equal(
    bot.rows.reduce((s, x) => s + x.n, 0),
    1,
  )
  assert.match(await show('水群机器人 活跃'), /24 小时分布/)
  assert.match(await show('水群机器人 本周'), /本周/)
  assert.match(await show('水群机器人 本月'), /本月/)
  assert.match(await show('水群机器人 近7天'), /近 7 天/)
  assert.match(await show('水群机器人 群'), /机器人发言 · 群排行/)
  assert.match(await show('水群帮助'), /bot.message.help/)
  assert.match(await show('水群查询群列表'), /活跃群列表/)
  const globalStatsHtml = await show('水群机器人 收发')
  assert.match(globalStatsHtml, /机器人统计 · 全部机器人/)
  assert.match(globalStatsHtml, /私聊消息/)
  assert.match(await show('我的统计'), /我的消息统计/)
  assert.match(await show('水群周榜'), /周榜 · 本群/)
  assert.match(await show('水群统计 帮助'), /bot.message.help/)
  assert.match(await show('水群查询 消息'), /我的消息统计/)
  assert.match(await show('水群查询 群列表'), /活跃群列表/)
  assert.match(await show('水群机器人 收发'), /机器人统计 · 全部机器人/)
  globalThis.Bot.statistics.robots = o => db.robotStats(o)
  assert.match(await p.robots({ msg: '#机器人统计', isMaster: true }), /全局消息统计/)
  assert.equal(await p.robots({ msg: '#机器人统计', isMaster: false }), false)
  assert.match(globalStatsHtml, /总接收/)
  assert.match(await show('水群总榜', { isMaster: false }), /总榜 · 全部群/)
  cfg.ranking.format = 'text'
  assert.match(await show('水群查询'), /发言 2 条/)
  assert.match(await show('水群查询', { statisticsIdentity: { user: 'me', mention: 'x' } }), /发言 1 条/)
})
test('Z205–206 readline Ctrl+C signals once, EOF only disconnects, shutdown never prints a misleading prompt', () => {
  const result = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
 import {bindTerminationSignals} from './lib/core/process-signals.js'
 import {PassThrough} from 'node:stream'
 Object.defineProperty(process,'stdin',{value:new PassThrough()})
 import assert from 'node:assert/strict'
 const logs=[]
 globalThis.Bot={adapter:[],uin:[],stat:{},mkdir:async()=>{},makeLog:(level,line)=>logs.push(String(line)),em:()=>{}}
 await import('./plugins/adapter/stdin.js')
 const a=Bot.adapter[0]
 let n=0,done=[]
 const unbind=bindTerminationSignals(async()=>{n++;await a.stop()},code=>done.push(code))
 await a.load(true)
 a.sdk.emit('SIGINT')
 process.emit('SIGTERM')
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(n,1)
 assert.deepEqual(done,[0])
 assert.ok(!logs.some(x=>/EOF|继续运行/.test(x)))
 await a.load(true)
 a.sdk.close()
 assert.ok(logs.some(x=>x.includes('EOF')))
 assert.equal(n,1)
 unbind()
 console.log('done')
 `,
    ],
    { timeout: 5000, encoding: 'utf8' },
  )
  assert.match(result, /done/)
})

test('Z206 foreground waits for child drain, forwards one signal and propagates cleanup failure', async () => {
  const { waitForForeground } = await import('../../../src/bootstrap/foreground.js')
  const { EventEmitter } = await import('node:events')
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const target = new EventEmitter(),
      child = new EventEmitter(),
      signals = []
    child.kill = (s) => signals.push(s)
    let closed = false
    const done = waitForForeground(child, target).then((code) => {
      closed = true
      return code
    })
    target.emit(signal)
    target.emit('SIGINT')
    await Promise.resolve()
    assert.equal(closed, false)
    assert.deepEqual(signals, [signal])
    child.emit('exit', 1, null)
    assert.equal(await done, 1)
    assert.equal(target.eventNames().length, 0)
  }
})
test('Z207 v1 weights match the new display without altering features and after full reparse', async (t) => {
  const { db, add } = setup(t)
  const { id } = add('u', 'g', 0, { content: '👩‍💻 A', replyTo: 'ref' })
  db.run('update messages set parser_version=1 where id=?', id)
  db.run('update message_parts set parser_version=1 where message_id=?', id)
  db.run('update message_features set parser_version=1,content_weight=2 where message_id=?', id)
  db.run('update member_daily set content_weight=2')
  db.reload()
  const opt = { user: 'u', account: '456', range: 'total' }
  const check = () => {
    assert.equal(db.rank(opt).rows[0].chars, 4)
    assert.equal(db.rank({ ...opt, mode: 'detail' }).totals.chars, 4)
    assert.equal(db.rank({ ...opt, mode: 'activity' }).totals.chars, 4)
    assert.ok(db.verify({ deep: true }).ok)
  }
  check()
  assert.equal(db.get('select content_weight n from message_features').n, 2)
  await db.rebuild({ reparse: true })
  check()
  assert.equal(db.get('select content_weight n from message_features').n, 4)
})

test('robot, group and personal scopes separate shared IDs across accounts and exclude private messages from group commands', t => {
  const { db, add } = setup(t)
  for (const [user, group, bot] of [['me', 'g', '456'], ['me', '', '456'], ['other', 'g', '456'], ['me', 'g', '789']]) {
    const { id } = add(user, group, 0, { content: '#帮助' }, bot)
    db.process({ id, commandText: '#帮助', result: 'handled', request: 'request-' + id })
  }
  add('self', 'g', 0, { out: true }, '789')
  assert.equal(db.commandStats().total, 4)
  assert.equal(db.commandStats({ account: '456' }).total, 3)
  assert.equal(db.commandStats({ account: '456', group: 'g' }).total, 2)
  assert.equal(db.commandStats({ account: '456', user: 'me' }).total, 2)
  assert.deepEqual(db.robotStats({ from: db.day(), to: db.day() }).map(a => [a.bot, a.received, a.sent]),
    [['456', 3, 0], ['789', 1, 1]])
})

test('dashboard aggregates account periods, recent trend, commands and render totals', t => {
  const { db, add } = setup(t)
  const first = add('me', 'g', 0, { content: '#帮助' }, '456')
  db.process({ id: first.id, commandText: '#帮助', result: 'handled', request: 'dash-1' })
  const second = add('other', 'g', 1, { content: '#状态' }, '456')
  db.process({ id: second.id, commandText: '#状态', result: 'handled', request: 'dash-2' })
  db.recordRenderEvent({ account: '456', templateKey: 'system/help', pluginKey: '帮助', backend: 'shotium', format: 'png', ok: true, cacheHit: true, durationMs: 80 })
  const d = db.dashboard()
  assert.equal(d.accounts.length, 1)
  assert.deepEqual(d.accounts[0].periods.map((p) => [p.day, p.received, p.commands]), [
    [d.today, 1, 1], [d.yesterday, 1, 1], ['total', 2, 2],
  ])
  assert.equal(d.all[0].received, 1)
  assert.equal(d.all[1].received, 1)
  assert.equal(d.all[2].received, 2)
  assert.equal(d.trend.reduce((n, row) => n + row.received, 0), 1)
  assert.equal(d.render.n, 1)
  assert.equal(d.render.hits, 1)
})
