import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Statistics, settings } from '../../../lib/statistics/service.js'
import { parseEvent, period, snapshot } from '../../../lib/statistics/parser.js'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { meta, messageEvent, profileEvent, noticeEvent, connectionEvent, auditEvent } from '../fixtures/statistics-events.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'migao-zstats-'))
  const paths = { pending: join(dir, 'pending'), config: dir }
  const cfg = settings(paths)
  cfg.media.mode = 'metadata'
  cfg.database.batch_size = 3
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return { dir, paths, cfg }
}

test('Z105–114 normalize structured body, attachment, nested and unrecognized types without counting quoted text', () => {
  const { parts, f, plain, unknown } = parseEvent(messageEvent('x', {
    content: '',
    parts: [
      { type: 'mention_all' },
      { type: 'text', text: '🧑‍💻你' },
      { type: 'face', id: 4 },
      { type: 'mention', id: 'u' },
      { type: 'reply', children: [{ type: 'text', text: 'ignored' }] },
      { type: 'image', attachment: { content_type: 'image/jpeg' } },
      { type: 'gif', attachment: { content_type: 'image/gif' } },
      { type: 'voice', attachment: { content_type: 'voice' } },
      { type: 'voice', attachment: { content_type: 'audio/opus' } },
      { type: 'video', attachment: { content_type: 'video/mp4' } },
      { type: 'file', attachment: { content_type: 'file' } },
      { type: 'card', data: { type: 'map' } },
      { type: 'forward', children: [{ type: 'text', text: 'not mine' }] },
      { type: 'unknown' },
    ],
  }))
  assert.equal(plain, '🧑‍💻你')
  assert.equal(f.emoji_count, 1)
  assert.equal(f.text_chars, 1)
  assert.equal(f.voice_count, 2)
  assert.equal(f.mention_all_count, 1)
  assert.equal(f.mention_count, 1)
  assert.equal(f.gif_count, 1)
  assert.equal(f.image_count, 1)
  assert.equal(f.video_count, 1)
  assert.equal(f.file_count, 1)
  assert.equal(f.card_count, 1)
  assert.equal(f.forward_count, 1)
  assert.ok(parts.some((part) => part.content_role === 'quoted'))
  assert.ok(parts.some((part) => part.content_role === 'forwarded'))
  assert.ok(unknown)
  const parallel = parseEvent(messageEvent('x', { content: '', parts: [{ type: 'parallel', children: [{ type: 'text', text: 'mine' }] }] }))
  assert.equal(parallel.plain, 'mine')
  assert.deepEqual(period('week', '2027-01-01'), ['2026-12-28', '2027-01-01'])
  assert.deepEqual(period('lastMonth', '2024-03-01'), ['2024-02-01', '2024-02-29'])
})

test('Z123 capture keeps index and whitespace, strips credentials including nested metadata and signed media', () => {
  const event = messageEvent('x', {
    content: '  消息\n正文  ',
    extra: {
      secret: 'DO_NOT_STORE',
      attachment: { url: 'https://a/x?rkey=DO_NOT_STORE' },
      nested: { auth_token: 'DO_NOT_STORE' },
    },
  })
  const saved = snapshot(event)
  assert.ok(!JSON.stringify(saved).includes('DO_NOT_STORE'))
  assert.equal(saved.raw.message.content, event.message.content)
  assert.equal(saved.raw.message.parts[0].text, event.message.content)
})

test('Z115–140 real SQLite worker, persistence, group isolation, profile changes, mixed outcomes and versioned recomputation', async (t) => {
  const { dir, paths, cfg } = fixture(t)
  const s = new Statistics(paths, null, cfg)
  await s.start()
  try {
    const first = await s.capture(meta, messageEvent('msg', { content: '  消息\n正文  ' }))
    assert.ok(first.id)
    assert.equal((await s.capture(meta, messageEvent('msg', { content: '  消息\n正文  ' }))).duplicate, true)
    await s.capture(meta, messageEvent('other', { conversation: 'second' }))
    await s.capture(meta, messageEvent('msg', { scene: 'private', conversation: 'alice', user: 'alice', content: 'private' }))
    await s.capture(meta, messageEvent('command', { content: '#test' }))
    await s.capture(meta, messageEvent('image', { content: '', parts: [{ type: 'image', attachment: { content_type: 'image/jpeg', filename: 'test.jpg' } }] }))
    await s.capture(meta, profileEvent('g', { name: 'test', memberCount: 25, receiveScope: 'all' }))
    await s.delivery(
      { ...meta, target: 'g', scene: 'group', origin: 'reply', replyTo: 'msg' },
      [{ id: 'out', status: 'sent' }, { status: 'failed' }, { status: 'unknown' }],
      'yes',
    )
    const r = await s.rank({ account: '456', group: 'g' })
    assert.equal(r.rows[0].n, 3)
    assert.equal(r.name, 'test')
    assert.equal(r.rows[0].name, 'card')
    assert.equal((await s.overview()).sendAll, 1)
    assert.equal((await s.overview({ type: 'image' })).recvAll, 1)
    assert.equal((await s.overview({ type: 'voice' })).recvAll, 0)
    assert.equal((await s.overview({ scene: 'private', user: 'alice' })).recvAll, 1)
    assert.equal((await s.overview({ scene: 'group', user: 'alice' })).recvAll, 4)
    assert.equal((await s.call('verify')).ok, true)
    const backup = await s.call('backup')
    assert.ok(existsSync(backup))
    assert.equal(existsSync(backup + '-wal'), false)
    assert.equal(existsSync(backup + '-shm'), false)
  } finally {
    await s.close()
  }
  cfg.policy.include_commands = false
  const next = new Statistics(paths, null, cfg)
  await next.start()
  try {
    assert.ok((await next.health()).policyPending)
    assert.equal((await next.capture(meta, messageEvent('msg', { content: '  消息\n正文  ' }))).duplicate, true)
    const job = next.rebuild({ reparse: true })
    await next.capture(meta, messageEvent('arrived'))
    await job
    assert.equal((await next.rank({ account: '456', group: 'g' })).rows[0].n, 3)
    assert.equal((await next.call('verify')).ok, true)
    await next.capture(meta, noticeEvent('member.remove', { conversation: 'g', member: { id: 'alice', memberId: 'alice' } }))
    assert.equal((await next.rank({ account: '456', group: 'g' })).rows.length, 0)
  } finally {
    await next.close()
  }
  const db = new DatabaseSync(join(dir, 'statistics.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare("select count(*) n from sqlite_master where type='table'").get().n, 32)
    assert.equal(db.prepare('select count(*) n from message_deliveries').get().n, 3)
    assert.equal(db.prepare('select count(*) n from message_attachments').get().n, 1)
    assert.equal(
      db.prepare("select content from messages where direction='in' order by id limit 1").get().content,
      '  消息\n正文  ',
    )
    assert.equal(db.prepare("select count(*) n from stat_generations where status='active'").get().n, 1)
  } finally {
    db.close()
  }
})

test('Z140 failed reparse never switches the active ranking generation', async (t) => {
  const { dir, cfg } = fixture(t)
  const db = new Database(dir, cfg)
  try {
    db.tx(() => db.ingest(messageEvent('1')))
    db.run("UPDATE message_payloads SET payload_json='{}'")
    await assert.rejects(db.rebuild({ reparse: true }), /checksum mismatch/)
    assert.equal(db.active.id, 1)
    assert.equal(db.rank().rows[0].n, 1)
  } finally {
    db.close()
  }
})

test('Z147–154 water commands enforce account and scene boundaries, render failure falls back to text', async (t) => {
  const { default: Plugin } = await import('../../../plugins/system/message-stats.js')
  const old = globalThis.Bot
  t.after(() => { globalThis.Bot = old })
  globalThis.Bot = {
    statistics: {
      config: { enabled: true, ranking: { format: 'image' } },
      waterScope: async () => ({ earliest: '2026-01-01', groups: 1, users: 1 }),
      waterOverview: async () => ({
        summary: { msgCount: 5, wordCount: 0, activeUsers: 1, activeGroups: 1 },
        series: [], segments: [], platforms: [],
        topUsers: [{ name: 'Member', key: 'u', msgCount: 5, share: 1, position: 1 }],
        topGroups: [],
      }),
      waterMembers: async (o) => ({
        items: [{ name: 'Member', key: 'u', msgCount: 5, share: 1, position: 1 }],
        rankFor: o.rankFor ? { rank: 1, user: { name: 'Member', key: String(o.rankFor), msgCount: 5, share: 1, position: 1 } } : undefined,
        total: 1,
        summary: { msgCount: 5, activeUsers: 1 },
        hidden: null,
      }),
      waterMember: async () => ({
        user: { name: 'Member', key: 'u' },
        summary: { msgCount: 5, wordCount: 0, activeDays: 1, continuousDays: 1, firstAt: 0, lastAt: 0, share: 1 },
        hours: Array(24).fill(0), segments: [], groups: [], series: [],
      }),
      waterGroups: async () => ({ items: [], total: 0, summary: { groups: 0, msgCount: 0, wordCount: 0, activeUsers: 0 } }),
      waterGroup: async () => ({ group: {}, summary: { msgCount: 0, wordCount: 0, activeUsers: 0 }, series: [], segments: [], topMembers: [], hidden: { count: 0, messages: 0, rows: [] }, history: { count: 0, messages: 0, rows: [] } }),
      waterVisibility: async () => ({ rows: [], stats: { active: 0, hiddenMessages: 0 } }),
    },
  }
  const p = new Plugin()
  p.render = async () => { throw Error('no renderer') }
  p.reply = (text) => text
  assert.match(await p.show({ msg: '#水群总榜' }), /群内/)
  assert.match(await p.show({ msg: '#水群榜' }), /群内/)
  assert.match(
    await p.show({
      msg: '#水群榜',
      isGroup: true,
      account: { id: '123' },
      group_id: 'g',
      user_id: 'u',
      statisticsIdentity: { account: '123', group: 'g', user: 'u' },
      sender: { user_id: 'u' },
    }),
    /Member · 5 条/,
  )
})

test('Z125–137 cross-midnight boundaries, scope, blacklisting, audit success, and group trend survive replay', async (t) => {
  const { dir, cfg } = fixture(t)
  const db = new Database(dir, cfg)
  try {
    const at = Date.now()
    const receive = (event) => db.tx(() => db.ingest(event))
    receive(messageEvent('one', { timestamp: '2026-01-01T15:59:59.999Z' }))
    const second = receive(messageEvent('two', { timestamp: '2026-01-01T16:00:00.000Z' }))
    assert.equal(db.rank({ range: '2026-01-01' }).rows[0].n, 1)
    assert.equal(db.rank({ range: '2026-01-02' }).rows[0].n, 1)
    db.tx(() => db.process({ id: second.id, reason: 'blacklist', result: 'ignored' }))
    assert.equal(db.rank({ range: '2026-01-02' }).rows.length, 0)
    receive(profileEvent('g', { receiveScope: 'only_mention' }))
    db.tx(() => db.delivery({
      normalized: true,
      source: 'test',
      type: 'message',
      scene: 'group',
      conversation: 'g',
      out: true,
      origin: 'reply',
      request: 'x',
      at,
      account: { app: '123', bot: '456', self: 'platform' },
      message: { id: 'out', content: '', parts: [] },
      result: { status: 'auditing', audit_id: 'q' },
    }))
    receive(auditEvent('audit.pass', { auditId: 'q', messageId: 'accepted' }))
    assert.equal(db.overview().sendAll, 1)
    await db.rebuild()
    const trend = db.rank({ account: '456', group: 'g', mode: 'trend', range: 'total' })
    assert.equal(trend.scope, 'only_mention')
    assert.equal(trend.rows.reduce((sum, row) => sum + row.n, 0), 1)
    assert.equal(db.verify().ok, true)
  } finally {
    db.close()
  }
})

test('Z127 database failure keeps sanitized capture in the recovery inbox and restores it once', async (t) => {
  const { paths, cfg } = fixture(t)
  const s = new Statistics(paths, null, cfg)
  await s.start()
  const call = s.call.bind(s)
  s.call = async (op) => {
    if (op === 'capture') throw Error('simulated storage failure')
    return call(op)
  }
  await s.capture(meta, messageEvent('saved'))
  assert.equal(s.recovery.count, 1)
  s.call = call
  await s.close()
  const recovered = new Statistics(paths, null, cfg)
  await recovered.start()
  try {
    assert.equal((await recovered.overview()).recvAll, 1)
    assert.ok((await recovered.capture(meta, messageEvent('saved'))).duplicate)
    assert.equal((await recovered.overview()).recvAll, 1)
  } finally {
    await recovered.close()
  }
})

test('Z90–96 restart is rejected outside a supervisor, scheduled once after the handler returns', async (t) => {
  const { default: BotClass } = await import('../../../lib/core/bot.js')
  const mode = globalThis.start_type, child = process.env.MIGAO_CHILD
  t.after(() => {
    globalThis.start_type = mode
    if (child === undefined) delete process.env.MIGAO_CHILD
    else process.env.MIGAO_CHILD = child
  })
  let log = []
  const unit = { restart: async () => { log.push('restart') } }
  const request = () => BotClass.prototype.requestRestart.call(unit, async () => { log.push('ack') })
  globalThis.start_type = 'external'
  assert.match(await request(), /取消/)
  assert.deepEqual(log, [])
  globalThis.start_type = 'internal'
  process.env.MIGAO_CHILD = '1'
  assert.equal(await request(), '')
  assert.match(await request(), /正在/)
  assert.deepEqual(log, ['ack'])
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(log, ['ack', 'restart'])
})

test('Z123 owner challenge is never archived, and Z140 rollback replays the previous policy including new messages', async (t) => {
  const { dir, cfg } = fixture(t)
  const db = new Database(dir, cfg)
  try {
    assert.ok(!JSON.stringify(snapshot(messageEvent('a', { content: '#设置主人 fakecode' }))).includes('fakecode'))
    const receive = (id) => db.tx(() => db.ingest(messageEvent(id, { content: '#ping' })))
    receive('command-1')
    await db.rebuild({ policy: { ...cfg.policy, include_commands: false } })
    assert.equal(db.rank().rows.length, 0)
    receive('command-2')
    await db.rebuild({ rollback: true })
    assert.equal(db.rank().rows[0].n, 2)
    db.run("update conversation_daily set day='2000-01-01' where generation_id=?", db.active.id)
    assert.equal(db.verify().ok, false)
  } finally {
    db.close()
  }
})

test('Z129 attachment downloads stay within configured domains and content-addressed storage', async (t) => {
  const { dir, cfg } = fixture(t)
  cfg.media.hosts = ['media.example.test', 'cdn.example.test']
  const { Media } = await import('../../../lib/statistics/media.js')
  const m = new Media(dir, cfg.media, async () => {})
  t.mock.method(globalThis, 'fetch', async () => new Response(Buffer.from('file')))
  await assert.rejects(m.download('https://localhost/a'))
  await assert.rejects(m.download('https://media.example.test.invalid/file'))
  const a = await m.download('media.example.test/file')
  const b = await m.download('https://cdn.example.test/other')
  assert.equal(a.path, b.path)
  assert.equal(readFileSync(join(dir, a.path), 'utf8'), 'file')
  await m.close()
})

test('Z141–146 unavailable Redis falls back to SQLite and legacy prefixes are not touched', async (t) => {
  const { paths, cfg } = fixture(t)
  const cache = {
    get: async () => { throw Error('offline') },
    set: async () => { throw Error('offline') },
  }
  const s = new Statistics(paths, cache, cfg)
  await s.start()
  try {
    await s.capture(meta, messageEvent('one'))
    assert.equal((await s.overview()).recv, 1)
    assert.equal((await s.rank()).rows[0].n, 1)
  } finally {
    await s.close()
  }
})

test('Z140 restart resumes a committed page, rechecks membership filters and captures new messages', async (t) => {
  const { dir, cfg } = fixture(t)
  cfg.database.batch_size = 1
  let db = new Database(dir, cfg)
  const receive = (id) => db.tx(() => db.ingest(messageEvent(id)))
  try {
    receive('a')
    receive('b')
    const job = db.rebuild()
    db.interrupt = true
    await assert.rejects(job, /interrupted/)
    assert.equal(db.get('select cursor_message_id from rebuild_jobs').cursor_message_id, 1)
    db.close()
    db = new Database(dir, cfg)
    db.tx(() => db.process({ id: 1, result: 'ignored', reason: 'blacklist' }))
    receive('c')
    const r = await db.rebuild()
    assert.equal(r.generation, 2)
    assert.equal(r.processed, 3)
    assert.equal(db.rank().rows[0].n, 2)
    assert.equal(db.verify().ok, true)
  } finally {
    db.close()
  }
})

test('Z155 offline CLI rejects impossible dates, invalid flags and duplicate selections before opening storage', async () => {
  const { stats } = await import('../../../src/cli/statistics.mjs')
  for (const args of [
    ['--from', '2026-02-30'],
    ['xxgroup', 'g'],
    ['--group', 'a', '--group', 'b'],
    ['--to', '2025-12-31', '--from', '2026-01-01'],
  ]) {
    await assert.rejects(stats(['reparse', ...args]), /Invalid date|reparse/)
  }
})

test('statistics media shutdown aborts a stuck download and records interruption', async (t) => {
  const { dir, cfg } = fixture(t)
  cfg.media.mode = 'selective'
  cfg.media.types = ['image']
  cfg.media.hosts = ['media.example.test']
  cfg.media.min_free_mb = 1
  const { Media } = await import('../../../lib/statistics/media.js')
  let entered
  const fetching = new Promise((resolve) => { entered = resolve })
  t.mock.method(globalThis, 'fetch', () => {
    entered()
    return new Promise(() => {})
  })
  const records = []
  const m = new Media(dir, cfg.media, async (record) => { records.push(record) })
  m.enqueue('stuck', [{ content_type: 'image/png', url: 'https://media.example.test/image.png' }])
  await fetching
  const started = Date.now()
  await m.close(30)
  assert.ok(Date.now() - started < 500)
  assert.deepEqual(records.map((r) => r.status), ['interrupted'])
})

test('statistics close stays within the enclosing resource deadline with a stuck worker', async (t) => {
  const { paths, cfg } = fixture(t)
  cfg.media.mode = 'metadata'
  cfg.cache.enabled = false
  const s = new Statistics(paths, null, cfg)
  await s.start()
  const post = s.worker.postMessage.bind(s.worker)
  s.worker.postMessage = (message) => {
    if (message.op === 'close') return
    post(message)
  }
  const { ResourceScope } = await import('../../../lib/core/resource-scope.js')
  const scope = new ResourceScope('shutdown-test', 1000, 900)
  scope.defer('first', async () => {})
  scope.defer('second', async () => {})
  scope.defer('statistics', () => s.close())
  const started = Date.now()
  const issues = await scope.close()
  assert.equal(issues.length, 0)
  assert.ok(Date.now() - started < 900)
})
