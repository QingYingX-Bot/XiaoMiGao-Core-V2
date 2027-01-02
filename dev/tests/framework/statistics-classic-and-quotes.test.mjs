import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { project, waterAdmin } from '../../../lib/storage/sqlite/water.js'
import { settings } from '../../../lib/statistics/service.js'
import { snapshot } from '../../../lib/statistics/parser.js'
import { Media } from '../../../lib/statistics/media.js'
import { avatar, clearAvatars } from '../../../plugins/system/message-stats/avatar.mjs'
import { parseRange } from '../../../plugins/system/message-stats/range.mjs'
import { messageEvent, noticeEvent } from '../fixtures/statistics-events.mjs'

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'z225-'))
  const cfg = settings({ config: dir })
  cfg.ranking.avatar = false
  const db = new Database(dir, cfg)
  const account = '456'
  const opts = { account, from: '1970-01-01', to: '2099-01-01' }
  const rank = (o = {}) => {
    const { topN, ...rest } = o
    const result = db.waterMembers({
      ...opts,
      page: 1,
      pageSize: topN || 50,
      sort: 'msgCount',
      order: 'desc',
      includeHidden: true,
      ...rest,
    })
    return { ...result, users: result.items }
  }
  let seq = 0
  const add = (extras = {}, g = 'g', u = 'me', meta = {}) => db.ingest(messageEvent(extras.messageId ?? String(++seq), {
    scene: g ? 'group' : 'private',
    conversation: g || u,
    user: u,
    nickname: extras.nickname ?? '同名',
    content: extras.content ?? '文',
    parts: extras.parts,
    index: extras.index,
    replyTo: extras.replyTo,
    replyIndex: extras.replyIndex,
    timestamp: extras.timestamp ?? meta.at ?? Date.now(),
    account: { app: meta.app ?? account, bot: meta.bot ?? account, self: meta.bot ?? account },
    sender: extras.sender,
    requireDispatch: meta.requireDispatch,
    messageId: extras.messageId,
    message: extras.message,
  }))
  const old = globalThis.Bot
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
      waterAdmin: (o) => db.tx(() => waterAdmin(db, o)),
      dir,
    },
  }
  t.after(() => {
    globalThis.Bot = old
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { cfg, db, dir, add, rank, opts }
}

test('Z208–211 pending quotes resolve once, ambiguous indexes, sensitive inputs and recalled targets never preview', (t) => {
  const { db, add } = setup(t)
  const ask = (extras) => db.admit(add(extras, 'g', 'me', { requireDispatch: true }))?.preview
  const one = add({ index: 7, content: '精确引用' })
  add({ index: 7 }, 'other')
  assert.equal(ask({ replyIndex: 7 }), '精确引用')
  add({ index: 7 })
  assert.equal(ask({ replyIndex: 7 }), undefined)
  assert.equal(db.get("select count(*) n from message_references where resolution_state='ambiguous'").n, 2)
  assert.equal(ask({ replyIndex: 7, replyTo: '1' }), '精确引用')
  db.patch('messages', one.id, { recalled_at: Date.now() })
  assert.equal(ask({ replyTo: '1' }), undefined)
  add({ content: 'token=SECRET', messageId: 'secret' })
  assert.equal(ask({ replyTo: 'secret' }), undefined)
  assert.ok(!JSON.stringify(snapshot(messageEvent('secret', { content: 'MIGAO-VERIFY-HIDDEN' }))).includes('HIDDEN'))
})

test('Z212–215 classic receiver day and human-only totals survive concurrent warmup, early admission, filters and rebuild', async (t) => {
  const { db, rank, opts, add } = setup(t)
  const at = Date.parse('2026-03-01T16:00:00Z')
  const first = add({ timestamp: at - 500, content: '#水群总榜' }, 'g', 'me', { at, requireDispatch: true })
  add({}, 'h', 'me', { at })
  add({}, '', 'me', { at })
  add({ sender: { id: 'robot', memberId: 'robot', nickname: 'robot', isBot: true } }, 'g', 'me', { at })
  add({}, 'g', 'me', { bot: 'other', app: 'other', at })
  assert.equal(project(db, 1), true)
  db.admit(first)
  assert.equal(project(db, 1), true)
  assert.equal(rank().summary.msgCount, 2)
  assert.equal(rank({ to: '2026-03-01' }).summary.msgCount, 0)
  assert.equal(rank().users[0].activeDays, 1)
  db.admit(first)
  db.process({ ...first, result: 'handled' })
  const second = add({}, 'h', 'me', { requireDispatch: true })
  rank()
  db.admit(second)
  db.process({ ...second, result: 'ignored', reason: 'limit' })
  assert.equal(rank().summary.msgCount, 3)
  assert.equal(db.overview({ account: opts.account }).groupUsers, 1)
  assert.equal(db.overview({ account: opts.account }).identities, 3)
  db.process({ ...second, result: 'ignored', reason: 'blacklist' })
  assert.equal(rank().summary.msgCount, 2)
  await db.rebuild({ reparse: true })
  assert.equal(rank().summary.msgCount, 2)
  assert.equal(db.verify({ deep: true }).ok, true)
  assert.equal(parseRange('本周', { now: at }).from, '2026-03-02')
})

test('Z212,222 mixed messages count once by old priority. Personal periods share one daily projection', (t) => {
  const { add, db, opts } = setup(t)
  const image = [{ type: 'image', attachment: { content_type: 'image/gif' } }, { type: 'video', attachment: { content_type: 'video/mp4' } }]
  add({ replyTo: 'x', content: '', parts: [{ type: 'reply' }, { type: 'mention', id: 'q' }, ...image] })
  add({ content: '', parts: [{ type: 'mention', id: 'q' }, ...image] })
  add({ content: '', parts: image })
  add({ content: '', parts: [{ type: 'video', attachment: { content_type: 'video/mp4' } }, { type: 'voice', attachment: { content_type: 'audio/amr' } }] })
  add({ content: '', parts: [{ type: 'voice', attachment: { content_type: 'audio/amr' } }, { type: 'file', attachment: { content_type: 'application/pdf' } }] })
  add({ content: '', parts: [{ type: 'file', attachment: { content_type: 'application/pdf' } }, { type: 'card', data: {} }] })
  add({ content: '', parts: [{ type: 'face', id: 1 }, { type: 'card', data: {} }] })
  add({ content: '', parts: [{ type: 'text', text: 'a' }, { type: 'face', id: 1 }] })
  add({ content: 'a' })
  add({ content: '', parts: [] })
  const result = Array.from({ length: 5 }, () => db.waterMember({ ...opts, user: 'me' }))
  for (const r of result) {
    assert.equal(r.summary.msgCount, 10)
    assert.deepEqual(r.segments.map((x) => x.key).sort(), ['at', 'card', 'face', 'file', 'image', 'reply', 'text', 'unknown', 'video', 'voice'])
    assert.ok(r.segments.every((x) => x.msgCount === 1))
  }
})

test('Z216–221 old commands, hidden count, out-of-list self, escaped names, permissions, private fallback and member refresh', async (t) => {
  const { add, db, rank, cfg } = setup(t)
  const { default: Plugin } = await import('../../../plugins/system/message-stats.js')
  const p = new Plugin()
  p.render = (_, v) => v.documentHtml
  p.reply = (x) => x
  const show = (cmd, extra = {}) => p.show({
    msg: '#' + cmd,
    isGroup: true,
    account: { id: '456' },
    group_id: 'g',
    user_id: 'me',
    statisticsIdentity: { account: '456', group: 'g', user: 'me' },
    sender: { user_id: 'me' },
    ...extra,
  })
  cfg.ranking.max_rows = 1
  assert.match(await show('水群榜'), /这段时间没有可统计的消息/)
  add({ nickname: '<script>1</script>' }, 'g', 'a')
  add({}, 'g', 'a')
  add()
  const html = await show('水群总榜')
  assert.ok(html.includes('dashed') && !html.includes('<script>'))
  assert.equal(html.split('（你）').length, 2)
  assert.match(html, /全部 · /)
  assert.match(html, /统计范围：不限/)
  assert.match(await show('水群周榜', { isGroup: false, isPrivate: true, group_id: undefined, statisticsIdentity: { account: '456', user: 'me' } }), /周榜 · 全部群/)
  assert.match(await show('水群帮助'), /前缀 #/)
  assert.match(await show('水群清理缓存'), /仅主人/)
  assert.match(await show('水群刷新昵称', {
    isMaster: true,
    group: { getMemberMap: async (force) => new Map([['a', { member_id: 'a', nickname: '新名字', card: force ? '新名片' : '' }]]) },
  }), /1 位/)
  assert.equal(rank().users[0].card, '新名片')
  db.ingest(noticeEvent('member.remove', { conversation: 'g', member: { id: 'a', memberId: 'a' }, account: { app: '456', bot: '456', self: '456' } }))
  assert.match(await show('水群总榜'), /已隐藏 1 位退群成员的 2 条/)
  assert.match(await show('水群可见性 本群'), /隐藏 2 条/)
  assert.match(await show('水群可见性 恢复 g a'), /主人命令/)
  assert.match(await show('水群可见性 恢复 g a', { isMaster: true }), /已恢复可见/)
  assert.match(await show('水群可见性 历史'), /隐藏历史/)
  assert.equal(rank().summary.msgCount, 3)
  cfg.ranking.format = 'text'
  for (const cmd of ['水群年榜', '水群日榜', '水群月榜', '昨日水群榜', '上月水群榜', '统计范围', '水群机器人 收发 all', '水群查询群列表', '水群机器人 群', '水群机器人 活跃', '水群统计', '水群查询', '水群帮助'])
    assert.ok((await show(cmd)).length > 5, cmd)
})

test('Z218–223 avatar disk reuse, scoped cleanup and media host checks', async (t) => {
  const { dir, cfg } = setup(t)
  let n = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    n++
    if (url.pathname === '/404') return new Response(null, { status: 404 })
    if (url.pathname === '/empty') return new Response(null)
    return new Response(Buffer.from('image'), { headers: { 'Content-Type': 'image/png' } })
  })
  const url = 'https://cdn.example.test/avatar'
  assert.equal(await avatar('http://localhost/', dir), '')
  assert.equal(await avatar('https://127.0.0.1/avatar', dir), '')
  assert.match(await avatar(url, dir), /^data:image/)
  assert.match(await avatar(url, dir), /^data:image/)
  assert.equal(n, 1)
  assert.equal(await avatar(url, dir, { hosts: ['q1.qlogo.cn'] }), '')
  assert.match(await avatar('https://q1.qlogo.cn/avatar', dir, { hosts: ['Q1.QLOGO.CN'] }), /^data:image/)
  assert.equal(n, 2)
  const keep = join(dir, 'avatars', 'keep')
  writeFileSync(keep, 'safe')
  symlinkSync(keep, join(dir, 'avatars', 'a'.repeat(64) + '.uri'))
  assert.equal(await clearAvatars(dir), 2)
  assert.equal(readFileSync(keep, 'utf8'), 'safe')
  cfg.media.hosts = ['media.example.test']
  const m = new Media(dir, cfg.media, async () => {})
  assert.equal((await m.download('https://media.example.test/404')).status, 'http_404')
  assert.equal((await m.download('https://media.example.test/empty')).status, 'empty')
  await m.close()
})

test('Z210 native owner challenge is local, one-use and scoped to the requesting account', async (t) => {
  const { default: Master } = await import('../../../plugins/system/master.js')
  const m = new Master()
  const replies = []
  m.reply = (x) => replies.push(x)
  m.setContext = () => {}
  m.getContext = () => true
  m.finish = () => {}
  m.getTargetQQ = () => undefined
  let saved = 0
  m.edit = async () => { saved++ }
  m.e = { user_id: 'u', self_id: '456' }
  const tty = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY')
  t.after(() => {
    if (tty) Object.defineProperty(process.stderr, 'isTTY', tty)
    else delete process.stderr.isTTY
  })
  Object.defineProperty(process.stderr, 'isTTY', { value: false, configurable: true })
  m.master()
  assert.match(replies.at(-1), /本机/)
  Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true })
  let local = ''
  t.mock.method(process.stderr, 'write', (x) => { local += x; return true })
  m.master()
  const token = local.match(/MIGAO-VERIFY-[A-Z0-9]{26}/)[0]
  assert.match(local, /设置主人验证码 · 机器人 456 · 用户 u · 2 分钟内有效/)
  assert.doesNotMatch(local, /\["456","u"\]/)
  assert.ok(!replies.join('').includes(token))
  m.e.msg = token
  m.e.self_id = '789'
  await m.verify()
  assert.equal(saved, 0)
  m.e.self_id = '456'
  await m.verify()
  await m.verify()
  assert.equal(saved, 1)
})

test('Z212–Z215 unfiltered overview exposes matching identity and scene user counts', (t) => {
  const { db, add } = setup(t)
  add({}, 'g', 'a')
  add({}, '', 'b')
  const overview = db.overview()
  assert.equal(overview.identities, 2)
  assert.equal(overview.users, 2)
  assert.equal(overview.groupUsers, 1)
  assert.equal(overview.privateUsers, 1)
})

test('statistics aliases are query-local and do not create a temporary identity table', (t) => {
  const { db } = setup(t)
  db.cfg.identity_aliases = [{ adapter: 'qqbot', openid: 'openid-user', number: '2621529331' }]
  db.waterMembers({ account: '456', from: '1970-01-01', to: '2099-01-01', page: 1, pageSize: 10 })
  assert.equal(db.get("select count(*) n from sqlite_temp_schema where name='identity_aliases'").n, 0)
})

test('ICQQ archive and avatar repair keep numeric users on QQ avatars without stale placeholders', (t) => {
  const { db, add } = setup(t)
  add({ nickname: '错头像', sender: { avatar: 'https://thirdqq.qlogo.cn/bqqthird' } }, 'g', 'o1')
  db.run("UPDATE accounts SET adapter='icqq' WHERE app_id=?", '456')
  db.run("UPDATE conversations SET platform_id='780710871' WHERE platform_id='g'")
  add({ name: 'numeric', nickname: '数字用户', sender: { id: '2621529331', userId: '2621529331', memberId: '2621529331', avatar: 'https://q1.qlogo.cn/g?b=qq&s=640&nk=2621529331' } }, '780710871', '2621529331')
  const rows = db.waterMembers({ account: '456', from: '1970-01-01', to: '2099-01-01', page: 1, pageSize: 50 }).items
  assert.equal(rows.find((x) => x.key === '2621529331').avatar, 'https://q1.qlogo.cn/g?b=qq&s=640&nk=2621529331')
  assert.notEqual(rows.find((x) => x.key === 'o1')?.avatar, 'https://thirdqq.qlogo.cn/bqqthird')
})


test('QQBot group OpenID and ICQQ group number merge in water ranks and targets', (t) => {
  const { db, add, opts } = setup(t)
  db.cfg.identity_aliases = [
    { adapter: 'qqbot', openid: 'BE3DDDDFB0B526F4CB71481881E15C81', number: '780710871' },
  ]
  add({ nickname: '清影' }, 'BE3DDDDFB0B526F4CB71481881E15C81', '2621529331', { app: '4015469418', bot: '4015469418' })
  add({ nickname: '清影' }, '780710871', '2621529331', { app: '3911591474', bot: '3911591474' })
  const byGroup = db.waterMembers({ ...opts, account: '3911591474', group: '780710871', page: 1, pageSize: 50 })
  assert.equal(byGroup.summary.msgCount, 1)
  const all = db.waterGroups({ ...opts, account: '3911591474', page: 1, pageSize: 50 })
  assert.equal(all.items.length, 1)
  assert.equal(all.items[0].key, '780710871')
  assert.equal(all.items[0].msgCount, 1)
  const userRows = Array.from({ length: 5 }, () => db.waterMember({ ...opts, account: '3911591474', user: '2621529331' }))
  assert.equal(userRows[0].summary.msgCount, 1)
})
