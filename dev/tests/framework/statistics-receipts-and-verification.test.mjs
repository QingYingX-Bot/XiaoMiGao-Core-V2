import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, cpSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { settings, Statistics } from '../../../lib/statistics/service.js'
import { snapshot, hash } from '../../../lib/statistics/parser.js'
import { schema } from '../../../lib/storage/sqlite/schema.js'
import { execFileSync } from 'node:child_process'
import { meta, messageEvent, profileEvent, noticeEvent, auditEvent } from '../fixtures/statistics-events.mjs'

function init(t) {
  const root = mkdtempSync(join(tmpdir(), 'migao-stats2-'))
  const dir = join(root, 'data/framework/statistics')
  const paths = { config: join(root, 'config'), pending: join(dir, 'pending') }
  const cfg = settings(paths)
  cfg.media.mode = 'metadata'
  cfg.database.batch_size = 1
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const open = (readonly = false) => new Database(dir, cfg, readonly)
  return { dir, root, cfg, paths, open }
}

test('Z166–171 generic receipts, dedupe, index and sensitive snapshots', (t) => {
  const { open } = init(t), db = open()
  try {
    const row = messageEvent('a', { index: 12 })
    const a = db.ingest({ ...row, request: 'one' })
    db.ingest({ ...row, request: 'one' })
    const b = db.ingest({ ...messageEvent('a', { sequence: 7 }), request: 'two' })
    assert.equal(a.id, b.id)
    assert.equal(db.get('select count(*) n from message_receipts').n, 2)
    assert.equal(db.get('select msg_idx from messages').msg_idx, '12')
    assert.equal(db.get('select platform_id from user_identities').platform_id, 'alice')
    const p = { id: a.id, request: 'p', reason: 'overflow', result: 'ignored' }
    db.process(p)
    db.process(p)
    assert.equal(db.get('select count(*) n from message_processing').n, 1)
    assert.equal(db.get('select outcome from message_receipts where duplicate=0').outcome, 'overflow')
    assert.ok(!JSON.stringify(snapshot(messageEvent('x', { content: '#设置主人 TOPSECRET' }))).includes('TOPSECRET'))
  } finally {
    db.close()
  }
})

test('Z172/190 migrate a v1 fixture, reject schema drift and leave offline reads byte identical', (t) => {
  const { open, root, dir } = init(t)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'statistics.sqlite')
  const v1 = new DatabaseSync(file)
  v1.exec(schema)
  v1.prepare('insert into schema_migrations(version,checksum) values(1,?)').run(hash(schema))
  v1.exec("insert into stat_policies(id,version,rules_json,timezone) values(1,1,'{}','Asia/Shanghai');insert into stat_generations(id,policy_id,status) values(1,1,'active')")
  v1.close()
  const db = open()
  db.ingest(messageEvent('x'))
  db.close()
  const before = readFileSync(file)
  const env = {
    ...process.env,
    MIGAO_RUNTIME_DIR: root,
    MIGAO_DATA_DIR: join(root, 'data'),
    MIGAO_CONFIG_DIR: join(root, 'config'),
    MIGAO_RUN_DIR: join(root, 'runtime/run'),
  }
  for (const args of [['status'], ['verify', '--deep']]) {
    const r = JSON.parse(execFileSync(process.execPath, ['migao.mjs', 'stats', ...args], { env, encoding: 'utf8' }))
    assert.equal(r.readonly, true)
    assert.equal(r.schema, 6)
  }
  assert.deepEqual(readFileSync(file), before)
  assert.deepEqual(readdirSync(dir).sort(), ['backups', 'statistics.sqlite'])
  assert.equal(readdirSync(join(dir, 'backups')).length, 1)
  const tampered = new DatabaseSync(file)
  tampered.exec('drop index message_identity')
  tampered.close()
  assert.throws(() => open(), /drift/)
})

test('Z173–174 partial profile retains owner, reply before original resolves', (t) => {
  const db = init(t).open()
  try {
    db.ingest(profileEvent('g', { ownerId: 'owner' }))
    db.ingest(profileEvent('g', { name: 'g' }))
    assert.ok(db.get('select owner_identity_id from conversations').owner_identity_id)
    db.ingest(messageEvent('reply', { replyIndex: 11 }))
    db.ingest(messageEvent('target', { index: '11' }))
    assert.equal(db.get('select resolution_state from message_references').resolution_state, 'resolved')
  } finally {
    db.close()
  }
})

test('Z175–176 early and late audits preserve content and confirmed sends across rebuild', async (t) => {
  const db = init(t).open()
  try {
    for (const early of [true, false]) {
      const key = String(early)
      const audit = () => db.ingest(auditEvent('audit.pass', { auditId: key, messageId: 'done' + key }))
      if (early) audit()
      db.delivery({
        normalized: true,
        source: 'test',
        type: 'message',
        scene: 'group',
        conversation: 'g',
        out: true,
        origin: 'reply',
        request: key,
        at: Date.now(),
        account: { app: '123', bot: '456', self: 'platform' },
        message: { id: 'pending-' + key, content: 'original', parts: [{ type: 'text', text: 'original' }] },
        result: { status: 'unknown', audit_id: key },
      })
      audit()
    }
    assert.equal(db.get("select count(*) n from messages where content='original'").n, 2)
    assert.equal(db.get('select unknown_results n from account_daily').n, 0)
    await db.rebuild({ reparse: true })
    assert.equal(db.verify({ deep: true }).ok, true)
    assert.equal(db.get('select unknown_results n from account_daily where generation_id=2').n, 0)
  } finally {
    db.close()
  }
})

test('Z178–183 excluded user, duplicate, rebuilds, corrupted member and payload checks', async (t) => {
  const db = init(t).open()
  try {
    db.ingest(messageEvent('a'))
    db.ingest(messageEvent('a'))
    db.process({ id: 1, reason: 'blacklist', result: 'ignored' })
    const daily = () => db.get('select active_users,active_groups,duplicate_count from account_daily where generation_id=?', db.active.id)
    assert.deepEqual(Object.values(daily()), [0, 0, 1])
    db.ingest(messageEvent('b'))
    const initial = daily()
    for (let i = 0; i < 3; i++) {
      await db.rebuild({ reparse: i === 1 })
      assert.deepEqual(daily(), initial)
      assert.ok(db.verify({ deep: true }).ok)
    }
    db.run('update member_daily set message_count=900 where generation_id=?', db.active.id)
    assert.equal(db.verify().checks.member, 1)
    db.run("update message_payloads set payload_json='{}' where message_id=2")
    assert.equal(db.verify({ deep: true }).checks.invalidPayloads, 1)
    const previous = db.all('select id,message_id from message_parts')
    await assert.rejects(db.rebuild({ reparse: true }), /checksum mismatch/)
    assert.deepEqual(db.all('select id,message_id from message_parts'), previous)
  } finally {
    db.close()
  }
})

test('Z184–189 trend fills dates, coverage survives changes, group-specific caches stay valid', async (t) => {
  const { paths, cfg } = init(t)
  const store = new Map()
  const service = new Statistics(paths, {
    get: async (k) => store.get(String(k)),
    set: async (k, v) => { store.set(String(k), v); return true },
  }, cfg)
  await service.start()
  try {
    const opts = { group: 'g', account: '456' }
    await service.capture(meta, messageEvent('a'))
    await service.rank(opts)
    await service.capture(meta, messageEvent('b', { conversation: 'second' }))
    await service.rank(opts)
    assert.equal((await service.health()).cache.hits, 1)
    assert.equal((await service.trend(opts)).rows.length, 7)
    assert.equal((await service.rank({ account: '456', mode: 'summary' })).summary.groups, 2)
    assert.equal((await service.rank({ account: '456', mode: 'list' })).rows.length, 2)
    for (let i = 0; i < 25; i++)
      await service.capture(meta, profileEvent('g', { receiveScope: i ? 'all' : 'only_mention' }, { id: String(i) }))
    assert.equal((await service.rank(opts)).partial, true)
  } finally {
    await service.close()
  }
})

test('Z192 shutdown waits for receipts and backup, then restoration passes deep verification', async (t) => {
  const { paths, cfg, dir, open } = init(t)
  const service = new Statistics(paths, null, cfg)
  await service.start()
  await service.capture(meta, messageEvent('first'))
  const backup = service.call('backup')
  const inflight = Array.from({ length: 12 }, (_, i) => service.capture(meta, messageEvent('id' + i)))
  await Promise.all([service.close(), service.close(), ...inflight])
  const db = open(true)
  assert.equal(db.verify({ deep: true }).messages, 13)
  db.close()
  const restored = join(dir, 'restored')
  mkdirSync(restored)
  cpSync(await backup, join(restored, 'statistics.sqlite'))
  const other = new Database(restored, cfg)
  try {
    assert.equal(other.verify({ deep: true }).ok, true)
    assert.ok(other.overview().recvAll >= 1)
  } finally {
    other.close()
  }
})

test('Z177 media hash mismatch is detected', (t) => {
  const { open, dir } = init(t), db = open()
  try {
    db.ingest(messageEvent('a', { parts: [{ type: 'image', attachment: { content_type: 'image/png' } }] }))
    const digest = hash('a')
    mkdirSync(join(dir, 'media'))
    writeFileSync(join(dir, 'media', digest), 'invalid')
    db.run("update message_attachments set media_status='saved',local_path=?,file_checksum=?", 'media/' + digest, digest)
    assert.equal(db.verify({ deep: true }).checks.invalidFiles, 1)
  } finally {
    db.close()
  }
})

test('Z170 unacknowledged capture and processing journals replay exactly once', async (t) => {
  const { open, paths, cfg } = init(t)
  const s = new Statistics(paths, null, cfg)
  await s.start()
  s.recovery.acknowledge = async () => { throw Error('lost ack') }
  const r = await s.capture(meta, messageEvent('delivered'))
  await s.process({ id: r.id, result: 'handled' })
  await s.close()
  const next = new Statistics(paths, null, cfg)
  await next.start()
  assert.equal((await next.health()).recovery, 0)
  await next.close()
  const db = open(true)
  try {
    assert.equal(db.get('select count(*) n from message_receipts').n, 1)
    assert.equal(db.get('select count(*) n from message_processing').n, 1)
    assert.equal(db.verify({ deep: true }).ok, true)
  } finally {
    db.close()
  }
})

test('Z175 split sends keep distinct per-part content', async (t) => {
  const { open, paths, cfg } = init(t)
  const s = new Statistics(paths, null, cfg)
  await s.start()
  await s.delivery(
    { ...meta, scene: 'group', target: 'g', origin: 'proactive' },
    [{ status: 'sent', id: 'a' }, { status: 'sent', id: 'b' }],
    'both',
    ['part1', 'part2'],
  )
  await s.close()
  const db = open(true)
  try {
    assert.deepEqual(db.all('select content from messages order by id').map((r) => r.content), ['part1', 'part2'])
    assert.equal(db.verify().ok, true)
  } finally {
    db.close()
  }
})

test('Z182 interrupted reparse holds old details, concurrent corrections survive switch', async (t) => {
  const { open } = init(t), db = open()
  try {
    for (let i = 1; i <= 5; i++) db.ingest(messageEvent(String(i)))
    db.run("update messages set plain_text='old' where id=1")
    const job = db.rebuild({ reparse: true })
    assert.equal(db.get('select plain_text from messages where id=1').plain_text, 'old')
    db.process({ id: 1, reason: 'blacklist', result: 'ignored' })
    db.ingest(messageEvent('6'))
    await job
    assert.equal(db.get('select plain_text from messages where id=1').plain_text, 'hello')
    assert.equal(db.rank().rows[0].n, 5)
    assert.equal(db.verify({ deep: true }).ok, true)
    assert.equal(db.get('select count(*) n from parse_history').n, 6)
  } finally {
    db.close()
  }
})

test('Z178 archive precedes dispatch, only confirmed eligibility enters ranks', async (t) => {
  const { open } = init(t), db = open()
  try {
    for (let i = 1; i <= 4; i++) db.ingest(messageEvent(String(i), { requireDispatch: true }))
    assert.equal(db.overview().recvAll, 4)
    assert.equal(db.rank().rows.length, 0)
    db.process({ id: 1, result: 'ignored', reason: 'blacklist' })
    db.process({ id: 2, result: 'ignored', reason: 'expired' })
    db.process({ id: 3, result: 'ignored' })
    assert.equal(db.rank().rows[0].n, 1)
    const job = db.rebuild()
    db.process({ id: 4, result: 'handled' })
    await job
    assert.equal(db.rank().rows[0].n, 2)
    assert.equal(db.verify({ deep: true }).ok, true)
  } finally {
    db.close()
  }
})

test('delivery keeps media metadata, never archives binary bodies or signed URLs, and survives reparse', async t => {
  const { open, paths, cfg } = init(t)
  const s = new Statistics(paths, null, cfg)
  const file = Buffer.alloc(1595802, 137)
  const msg = [
    { type: 'image', file, width: 1480, height: 4604 },
    { type: 'image', data: { file: 'base64://YWJj' } },
    { type: 'record', file: new Uint8Array(2048) },
    { type: 'video', url: 'https://example.org/m.mp4?token=private' },
    { type: 'file', name: 'note.txt', file: '/private/note.txt' },
    { type: 'node', data: [{ type: 'image', file }, { type: 'image', file: '/private/path', url: 'https://example.org/image?v=private' }] },
  ]
  let journal
  const save = s.recovery.save.bind(s.recovery)
  s.recovery.save = async (op, data) => {
    if (op === 'delivery') journal = JSON.stringify(data)
    return save(op, data)
  }
  await s.start()
  try {
    await s.delivery({ ...meta, scene: 'private', target: 'u', ms: 123 }, [{ id: 'img', status: 'sent' }], msg, [msg])
    assert.equal(s.failed, 0)
  } finally { await s.close() }
  assert.equal(msg[0].file, file)
  assert.ok(journal.length < 4096)
  assert.doesNotMatch(journal, /v=private|token=|base64:|\/private\//)
  const db = open()
  try {
    const delivery = db.get('SELECT duration_ms,length(payload_json) n FROM message_deliveries')
    assert.equal(delivery.duration_ms, 123)
    assert.ok(delivery.n < 4096)
    assert.ok(db.get('SELECT payload_size FROM message_payloads').payload_size < 4096)
    const attachments = db.all('SELECT * FROM message_attachments ORDER BY id')
    assert.equal(attachments[0].file_size, file.length)
    assert.equal(attachments[0].width, 1480)
    assert.equal(attachments[0].source_url, null)
    assert.equal(attachments[1].file_size, 3)
    assert.equal(attachments[2].file_size, 2048)
    assert.equal(attachments[3].source_url, 'https://example.org/m.mp4')
    assert.equal(attachments[4].filename, 'note.txt')
    await db.rebuild({ reparse: true })
    assert.equal(db.verify({ deep: true }).ok, true)
    assert.equal(db.overview().sendAll, 1)
  } finally { db.close() }
})

test('formal start gates capture, delivery, media and rendering; exact boundary accepted without restart', async t => {
  const { statisticsStart } = await import('../../../lib/statistics/start.js')
  const { replyLogs } = await import('../../../lib/statistics/log-counts.js')
  const { paths, cfg, dir, open } = init(t)
  cfg.start_at = '2027-01-01T00:00:00+08:00'
  const boundary = statisticsStart(cfg.start_at)
  assert.equal(boundary, Date.UTC(2026, 11, 31, 16))
  assert.throws(() => statisticsStart('2027-01-01 00:00:00'))
  assert.throws(() => statisticsStart('2027-02-29T00:00:00Z'))
  const now = t.mock.method(Date, 'now', () => boundary - 1)
  const stats = new Statistics(paths, null, cfg)
  const reply = () => stats.delivery({ ...meta, scene: 'private', target: 'u', origin: 'reply' }, [{ id: 'out', status: 'sent' }], 'ok', [])
  await stats.start()
  try {
    assert.equal(stats.waitingForStart, true)
    assert.equal(await stats.capture(meta, messageEvent('early')), undefined)
    await reply()
    await stats.renderEvent({ templateKey: 'early', ts: boundary - 1 })
    assert.deepEqual(readdirSync(join(dir, 'recovery')), [])
    now.mock.mockImplementation(() => boundary)
    assert.equal(stats.waitingForStart, false)
    assert.equal(await stats.capture(meta, messageEvent('late', {timestamp: (boundary - 1000) / 1000})), undefined)
    assert.ok((await stats.capture(meta, messageEvent('exact'))).id)
    await replyLogs.run({ plugin: '帮助', lines: [] }, reply)
  } finally { await stats.close() }
  const db = open()
  try {
    assert.equal(db.overview().recvAll, 1)
    assert.equal(db.overview().sendAll, 1)
    assert.equal(db.get('SELECT plugin_name FROM message_deliveries').plugin_name, '帮助')
    assert.equal(db.get('SELECT count(*) n FROM render_events').n, 0)
  } finally { db.close() }
})

test('batched recovery retains partial commits and replays request ids only once', async t => {
  const { paths, cfg } = init(t)
  const s = new Statistics(paths, null, cfg)
  await s.start()
  const call = s.call.bind(s)
  s.call = (op, value) => op === 'capture' && value.message.id === 'lost'
    ? Promise.reject(Error('simulated lost commit')) : call(op, value)
  try {
    await Promise.all(['ok','lost','also-ok'].map(id => s.capture(meta, messageEvent(id))))
    assert.equal(s.recovery.count, 1)
    assert.equal(readdirSync(s.recovery.root).length, 1)
    assert.equal((await s.overview()).recvAll, 2)
  } finally { await s.close() }
  const restored = new Statistics(paths, null, cfg)
  await restored.start()
  try {
    assert.equal((await restored.overview()).recvAll, 3)
    assert.equal((await restored.health()).recovery, 0)
    assert.equal((await restored.call('verify', {deep:true})).ok,true)
  } finally { await restored.close() }
})

test('automatic backups are verified, bounded and never rotate manual backups', async t => {
  const { open, dir, cfg } = init(t)
  cfg.media.min_free_mb = 1
  const db = open()
  try {
    db.ingest(messageEvent('backup'))
    const manual = await db.backup()
    for (let i=0; i<4; i++) await db.backup({automatic:true})
    assert.equal(readdirSync(join(dir,'backups')).length, 4)
    const copy = new DatabaseSync(manual, { readOnly:true })
    try { assert.equal(copy.prepare('select count(*) n from messages').get().n, 1) }
    finally { copy.close() }
  } finally { db.close() }
})

test('one failed recovery entry does not block the rest of its batch', async t => {
  const { dir } = init(t)
  const { Recovery } = await import('../../../lib/statistics/recovery.js')
  const journal = new Recovery(dir)
  await Promise.all(['a', 'b', 'c'].map(request => journal.save('capture', { request })))
  const replay = new Recovery(dir)
  const restored = []
  await replay.recover(async (_, data) => {
    if (data.request === 'b') throw Error('unavailable')
    restored.push(data.request)
  })
  assert.deepEqual(restored, ['a', 'c'])
  assert.equal(replay.count, 1)
  assert.equal(readdirSync(journal.root).length, 1)
  await new Recovery(dir).recover(async () => {})
  assert.deepEqual(readdirSync(journal.root), [])
})

test('a broken temporary command counter cannot roll back processing and reseeds on the next hit', t => {
  const db = init(t).open()
  t.after(() => db.close())
  const handle = request => db.tx(() => {
    const row = db.ingest({ ...messageEvent(request), request })
    return db.process({ id: row.id, result: 'handled', commandText: '#example', request: 'process-' + request })
  })
  db.sql.exec('CREATE TEMP TABLE log_commands(incompatible INTEGER)')
  assert.equal(handle('first').commands, undefined)
  assert.equal(db.logCountFailures, 1)
  assert.equal(handle('second').commands.calls, 2)
})
