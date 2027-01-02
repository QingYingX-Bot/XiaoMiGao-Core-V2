import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { Statistics, settings } from '../../../lib/statistics/service.js'
import { meta, messageEvent } from '../fixtures/statistics-events.mjs'

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'migao-water-panel-'))
  const cfg = settings({ config: root })
  cfg.media.mode = 'metadata'
  cfg.ranking.avatar = false
  const db = new Database(root, cfg)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  let seq = 0
  const add = (user, group, at, extras = {}) => db.ingest(messageEvent(extras.messageId ?? String(++seq), {
    scene: group ? 'group' : 'private',
    conversation: group || user,
    user,
    nickname: extras.nickname ?? '用户' + user,
    content: extras.content ?? '测试',
    parts: extras.parts,
    timestamp: at,
    account: { app: '456', bot: '456', self: '456' },
    extra: { at },
  }))
  return { db, add }
}

const day1 = Date.parse('2026-03-01T04:00:00Z') // 2026-03-01 12:00 +08
const day2 = Date.parse('2026-03-02T04:00:00Z') // 2026-03-02 12:00 +08

test('water panel queries expose overview, paginated rankings and details', (t) => {
  const { db, add } = setup(t)
  add('me', 'g', day2)
  add('me', 'g', day2)
  add('me', 'h', day1)
  add('other', 'g', day2)
  add('other', 'h', day1)

  const range = { from: '2026-03-01', to: '2026-03-02', account: '456' }
  const overview = db.waterOverview({ ...range, granularity: 'day', top: 5 })
  assert.equal(overview.summary.msgCount, 5)
  assert.equal(overview.summary.activeUsers, 2)
  assert.equal(overview.summary.activeGroups, 2)
  assert.equal(overview.series.length, 2)
  assert.deepEqual(overview.topUsers.map((x) => [x.key, x.msgCount, x.share]), [
    ['me', 3, 0.6],
    ['other', 2, 0.4],
  ])
  assert.deepEqual(overview.topGroups.map((x) => [x.key, x.msgCount, x.share]), [
    ['g', 3, 0.6],
    ['h', 2, 0.4],
  ])
  assert.equal(overview.topUsers[0].rn, undefined)
  assert.equal(overview.topGroups[0].conversationId, undefined)

  const page2 = db.waterMembers({ ...range, page: 2, pageSize: 1, sort: 'msgCount', order: 'desc' })
  assert.equal(page2.total, 2)
  assert.equal(page2.page, 2)
  assert.deepEqual(page2.items.map((x) => x.key), ['other'])
  const searched = db.waterMembers({ ...range, search: 'other', page: 1, pageSize: 20 })
  assert.deepEqual(searched.items.map((x) => x.key), ['other'])

  const detail = db.waterMember({ ...range, user: 'me' })
  assert.equal(detail.user.key, 'me')
  assert.equal(detail.summary.msgCount, 3)
  assert.equal(detail.summary.activeDays, 2)
  assert.equal(detail.summary.continuousDays, 2)
  assert.equal(detail.hours[12], 3)
  assert.deepEqual(detail.groups.map((x) => [x.key, x.msgCount]), [['g', 2], ['h', 1]])
  assert.equal(detail.segments[0].key, 'text')

  const groups = db.waterGroups({ ...range, search: 'g', page: 1, pageSize: 20, sort: 'msgCount', order: 'desc' })
  assert.equal(groups.total, 1)
  assert.deepEqual(groups.items.map((x) => [x.key, x.activeUsers]), [['g', 2]])

  const group = db.waterGroup({ ...range, group: 'g', granularity: 'day' })
  assert.equal(group.group.key, 'g')
  assert.equal(group.summary.msgCount, 3)
  assert.deepEqual(group.topMembers.map((x) => [x.key, x.msgCount]), [['me', 2], ['other', 1]])
  assert.equal(group.hidden.count, 0)
  assert.equal(group.history.count, 0)
})


test('water service methods run through the stats worker and support fresh reads', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'migao-water-service-'))
  const paths = { pending: join(dir, 'pending'), config: dir }
  const cfg = settings(paths)
  cfg.media.mode = 'metadata'
  cfg.ranking.avatar = false
  const stats = new Statistics(paths, null, cfg)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await stats.start()
  try {
    for (const [id, user, group, at] of [
      ['a', 'me', 'g', day1],
      ['b', 'me', 'g', day2],
      ['c', 'other', 'h', day2],
    ]) {
      await stats.capture(meta, messageEvent(id, {
        scene: 'group',
        conversation: group,
        user,
        content: '测试',
        timestamp: at,
        account: { app: '456', bot: '456', self: '456' },
        extra: { at },
      }))
    }
    const range = { from: '2026-03-01', to: '2026-03-02', account: '456' }
    const overview = await stats.waterOverview({ ...range, granularity: 'day', top: 5 })
    assert.equal(overview.summary.msgCount, 3)
    assert.equal(overview.topUsers[0].key, 'me')
    const members = await stats.waterMembers({ ...range, page: 1, pageSize: 1 })
    assert.equal(members.total, 2)
    assert.equal(members.items[0].key, 'me')
    const group = await stats.waterGroup({ ...range, group: 'g', fresh: true })
    assert.equal(group.group.key, 'g')
    assert.equal(group.summary.msgCount, 2)
  } finally {
    await stats.close()
  }
})
