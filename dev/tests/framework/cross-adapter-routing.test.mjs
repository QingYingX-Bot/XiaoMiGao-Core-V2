import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { settings } from '../../../lib/statistics/service.js'
import { dedupeMessages } from '../../../lib/storage/sqlite/water.js'
import { messageEvent, noticeEvent } from '../fixtures/statistics-events.mjs'

test('cross-adapter group ranks merge bound identities and do not duplicate messages', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cross-routing-'))
  const cfg = settings({ config: dir })
  cfg.ranking.avatar = false
  cfg.identity_aliases = [
    { adapter: 'qqbot', openid: 'B-GROUP', number: '780710871' },
    { adapter: 'qqbot', openid: 'B-USER', number: '2621529331' },
  ]
  const db = new Database(dir, cfg)
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const add = (id, group, user, app, userId, memberId) => db.ingest(messageEvent(id, {
    scene: 'group', conversation: group, user, userId, memberId,
    nickname: '清影', content: 'hello', timestamp: Date.now(),
    account: { app, bot: app, self: app },
  }))
  add('q1', 'B-GROUP', 'B-USER', '4015469418', 'B-USER', 'B-MEMBER')
  add('i1', '780710871', '2621529331', '3911591474', '2621529331', '2621529331')
  db.run("UPDATE accounts SET adapter='qqbot' WHERE bot_id='4015469418'")
  db.run("UPDATE accounts SET adapter='icqq' WHERE bot_id='3911591474'")
  const rank = db.rank({ mode: 'water', account: '3911591474', group: '780710871', from: '1970-01-01', to: '2099-01-01', granularity: 'total', view: 'rank' })
  assert.equal(rank.users.filter((row) => row.key === '2621529331').length, 1)
  const grouped = db.rank({ mode: 'water', account: '3911591474', from: '1970-01-01', to: '2099-01-01', granularity: 'total', view: 'active' })
  assert.equal(grouped.targets.length, 1)
  assert.equal(grouped.targets[0].key, '780710871')
  assert.equal(grouped.targets[0].msgCount, 1)
})

test('cross-adapter visibility aggregates hidden users and messages once', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cross-visibility-'))
  const cfg = settings({ config: dir })
  cfg.ranking.avatar = false
  cfg.identity_aliases = [
    { adapter: 'qqbot', openid: 'B-GROUP', number: '780710871' },
    { adapter: 'qqbot', openid: 'B-USER', number: '2621529331' },
  ]
  const db = new Database(dir, cfg)
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const add = (id, group, user, app, userId, memberId) => db.ingest(messageEvent(id, {
    scene: 'group', conversation: group, user, userId, memberId,
    nickname: '清影', content: 'hello', timestamp: Date.now(),
    account: { app, bot: app, self: app },
  }))
  add('q1', 'B-GROUP', 'B-USER', '4015469418', 'B-USER', 'B-MEMBER')
  add('i1', '780710871', '2621529331', '3911591474', '2621529331', '2621529331')
  db.run("UPDATE accounts SET adapter='qqbot' WHERE bot_id='4015469418'")
  db.run("UPDATE accounts SET adapter='icqq' WHERE bot_id='3911591474'")
  const qconv = db.get("SELECT id FROM conversations WHERE platform_id='B-GROUP'").id
  const qmember = db.get('SELECT id FROM members WHERE conversation_id=?', qconv).id
  db.patch('members', qmember, { membership_state: 'left', left_at: Date.now() })
  const args = { mode: 'water', account: '3911591474', group: '780710871', from: '1970-01-01', to: '2099-01-01', granularity: 'total' }
  const result = db.rank({ ...args, view: 'visibility' })
  assert.equal(result.stats.active, 1)
  assert.equal(result.stats.hiddenMessages, 2)
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].targetId, '780710871')
  assert.equal(result.rows[0].userId, '2621529331')
  const combined = db.rank({ ...args, account: undefined, view: 'visibility' })
  assert.equal(combined.stats.hiddenMessages, 2)
})

test('water total sums both adapters; bound groups dedupe once while unbound groups keep both', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cross-total-'))
  const cfg = settings({ config: dir })
  cfg.ranking.avatar = false
  const aliases = [
    { adapter: 'qqbot', openid: 'B-GROUP', number: '780710871' },
    { adapter: 'qqbot', openid: 'B-USER', number: '2621529331' },
  ]
  cfg.identity_aliases = aliases
  const db = new Database(dir, cfg)
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const at = Date.now()
  const add = (id, group, user, app, content = 'hello') => db.ingest(messageEvent(id, {
    scene: 'group', conversation: group, user, userId: user, memberId: user,
    nickname: '清影', content, timestamp: at,
    account: { app, bot: app, self: app },
  }))
  add('q-bound', 'B-GROUP', 'B-USER', '4015469418')
  add('i-bound', '780710871', '2621529331', '3911591474')
  add('q-unbound', 'UB-GROUP', 'U1', '4015469418', 'unbound-q')
  add('i-unbound', '999999999', 'U2', '3911591474', 'unbound-i')
  db.run("UPDATE accounts SET adapter='qqbot' WHERE bot_id='4015469418'")
  db.run("UPDATE accounts SET adapter='icqq' WHERE bot_id='3911591474'")

  assert.equal(dedupeMessages(db, aliases), 1)
  const all = db.rank({ mode: 'water', from: '1970-01-01', to: '2099-01-01', granularity: 'total', view: 'active' })
  const targets = new Map(all.targets.map((row) => [row.key, row.msgCount]))
  assert.equal(targets.get('780710871'), 1)
  assert.equal(targets.get('UB-GROUP'), 1)
  assert.equal(targets.get('999999999'), 1)
  const bound = db.rank({ mode: 'water', group: 'B-GROUP', from: '1970-01-01', to: '2099-01-01', granularity: 'total', view: 'active' })
  assert.equal(bound.summary.msgCount, 1)
  const ranked = db.rank({ mode: 'water', group: 'B-GROUP', rankFor: 'B-USER', from: '1970-01-01', to: '2099-01-01', granularity: 'total', view: 'rank' })
  assert.equal(ranked.rankFor.user.key, '2621529331')
})
