// Never opens an instance database. Synthetic fixtures exercise real indexes and query plans.
import { project } from '../../../lib/storage/sqlite/water.js'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { settings } from '../../../lib/statistics/service.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const root = mkdtempSync(join(tmpdir(), 'migao-benchmark-'))
const db = new Database(root, settings({ config: root }))
try {
  const start = performance.now()
  db.tx(() => {
    for (let u = 1; u <= 1000; u++)
      db.ingest({
        normalized: true,
        source: 'test',
        type: 'message',
        scene: 'group',
        conversation: 'g',
        account: { app: 'test', bot: 'test', self: 'test' },
        sender: { id: String(u), memberId: String(u), nickname: 'User' },
        message: { id: String(u), content: 'test', parts: [{ type: 'text', text: 'test' }] },
        timestamp: Date.now(),
      })
    const cols = db
      .all('pragma table_info(message_features)')
      .map((r) => r.name)
      .filter((k) => !['id', 'message_id'].includes(k))
    db.sql.exec(`WITH RECURSIVE seq(n) AS (VALUES(1001) UNION ALL SELECT n+1 FROM seq WHERE n<1000000)
   INSERT INTO messages(account_id,conversation_id,sender_identity_id,sender_kind,dedupe_key,direction,content,event_at,parser_version,primary_type,processing_state)
    SELECT 1,1,1+n%1000,'human',printf('sample%d',n),'in','test',unixepoch()*1000-(n%31)*86400000,(SELECT parser_version FROM messages WHERE id=1),'text','recorded' FROM seq;
   INSERT INTO message_payloads(message_id,payload_json,payload_checksum) SELECT m.id,p.payload_json,p.payload_checksum FROM messages m CROSS JOIN message_payloads p WHERE m.id>1000 AND p.message_id=1;
   INSERT INTO message_features(message_id,${cols}) SELECT m.id,${cols.map((k) => 'f.' + k)} FROM messages m CROSS JOIN message_features f WHERE m.id>1000 AND f.message_id=1;
   DELETE FROM member_daily; DELETE FROM conversation_daily;DELETE FROM account_daily;DELETE FROM dimension_daily;
   INSERT INTO member_daily(generation_id,day,conversation_id,sender_identity_id,sender_kind,message_count,text_chars,content_weight,image_count,gif_count,emoji_count,face_count,voice_count,voice_duration_ms,video_count,file_count,link_count,card_count,mention_count,reply_count,forward_count,command_count)
   SELECT 1,local_day(event_at),1,sender_identity_id,'human',count(*),count(*)*4,count(*)*4,0,0,0,0,0,0,0,0,0,0,0,0,0,0 FROM messages GROUP BY 2,4;
   INSERT INTO conversation_daily(generation_id,day,conversation_id,received_count,sent_count,human_count,bot_count,text_chars,image_count,voice_count,video_count,command_count,active_users)
   SELECT 1,day,1,sum(message_count),0,sum(message_count),0,sum(message_count)*4,0,0,0,0,count(*) FROM member_daily GROUP BY day;
   INSERT INTO account_daily(generation_id,day,account_id,group_received,active_groups,active_users) SELECT 1,day,1,received_count,1,active_users FROM conversation_daily;
   INSERT INTO dimension_daily(generation_id,day,conversation_id,account_id,subject_key,dimension,dimension_value,metric,value)
   SELECT 1,day,1,1,'in','message_type','text','count',received_count FROM conversation_daily
   UNION ALL SELECT 1,local_day(event_at),1,1,'in','hour',local_hour(event_at),'count',count(*) FROM messages GROUP BY 2,7;`)
  })
  const before = performance.now()
  const r = db.rank({ account: 'test', group: 'g', range: 'total' })
  const rank = performance.now() - before
  assert.equal(r.rows[0].total, 1000000)
  assert.equal(r.rows[0].active, 1000)
  const global = db.rank({ account: 'test', range: 'total', user: '999' })
  assert.equal(global.rows[0].total, 1000000)
  assert.equal(global.rows[0].active, 1000)
  assert.equal(global.rows.filter((x) => x.platform_id === '999').length, 1)
  const opts = {
    mode: 'water',
    view: 'rank',
    from: '1970-01-01',
    to: db.day(),
    account: 'test',
    rankFor: '999',
  }
  const t = performance.now()
  const cold = db.rank(opts)
  assert.equal(cold.summary.msgCount, 1000000)
  assert.equal(cold.summary.activeUsers, 1000)
  assert.equal(cold.rankFor.user.msgCount, 1000)
  const warm = performance.now()
  assert.deepEqual(db.rank(opts), cold)
  const detail = performance.now()
  const periods = db.rank({ ...opts, user: '999', ranges: Array(5).fill(opts) })
  assert.equal(periods[4].users[0].wordCount, 4000)
  assert.equal(periods[4].segments[0].msgCount, 1000)
  console.log({ coldMs: warm - t, warmMs: detail - warm, personalMs: performance.now() - detail })
  db.run('UPDATE water_cursor SET g=0')
  const started = performance.now()
  let slices = 0,
    more = true,
    maxMs = 0
  while (more) {
    const start = performance.now()
    more = project(db, 2000)
    maxMs = Math.max(maxMs, performance.now() - start)
    slices++
  }
  assert.equal(slices, 500)
  assert.deepEqual(db.rank(opts), cold)
  console.log({ slices, maxMs, prewarmMs: performance.now() - started })
  const result = db.verify({ deep: true })
  assert.equal(result.ok, true, JSON.stringify(result))
  console.log({ result, rankMs: rank, totalMs: performance.now() - start })
} finally {
  db.close()
  rmSync(root, { recursive: true, force: true })
}
