import { predicate } from './checks.js'

// Keep archival event time, raw segments and the diagnostic "mixed" dimension intact.
export const waterType = `CASE WHEN f.reply_count>0 OR m.is_reply=1 THEN 'reply'
 WHEN f.mention_count+f.mention_all_count>0 THEN 'at'
 WHEN f.image_count+f.gif_count>0 THEN 'image'
 WHEN f.video_count>0 THEN 'video' WHEN f.voice_count>0 THEN 'voice'
 WHEN f.file_count>0 THEN 'file' WHEN f.card_count+f.forward_count>0 THEN 'card'
 WHEN f.face_count+f.animated_face_count>0 THEN 'face'
 WHEN f.text_parts>0 THEN 'text' ELSE 'unknown' END`
export const hidden = "(coalesce(b.membership_state,'')='left' OR coalesce(b.visibility,'')='hidden')"
const instant = 'coalesce(m.received_at,m.event_at)'
const date = 'datetime(' + instant + "/1000,'unixepoch','+8 hours')"
const avatarSql = (col: any) =>
  `CASE WHEN ${col} IS NULL OR ${col}='' THEN NULL ELSE ${col} END`
const memberAvatarSql = `coalesce(${avatarSql('b.avatar_url')},${avatarSql('u.avatar_url')})`

// The projection lives only on this SQLite connection. A generation change or a
// retroactive exclusion rebuilds it. Delayed admissions below the cursor are replayed once.
export function project(db: any, batch: any = Infinity, inTransaction = false) {
  if (!db.get("SELECT 1 FROM sqlite_temp_schema WHERE name='water_cursor'"))
    db.sql.exec(`
 CREATE TEMP TABLE water_cursor(g INTEGER, high INTEGER);
 INSERT INTO water_cursor VALUES (0,0);
 CREATE TEMP TABLE water_pending(id INTEGER PRIMARY KEY);
 CREATE TEMP TABLE water(day TEXT,conversation_id INTEGER,uid INTEGER,kind TEXT,hour TEXT,n INTEGER,words INTEGER,last INTEGER,first INTEGER,
 PRIMARY KEY(day,conversation_id,uid,kind,hour)) WITHOUT ROWID;
 CREATE INDEX temp.water_member ON water(uid,day);
 CREATE INDEX temp.water_group ON water(conversation_id,day);
 CREATE TEMP TRIGGER water_admission AFTER UPDATE OF processing_state ON main.messages
 WHEN old.processing_state='pending' AND new.processing_state NOT IN ('pending','unverified') AND new.id<=(SELECT high FROM water_cursor)
 BEGIN INSERT OR IGNORE INTO water_pending VALUES(new.id); END;
 CREATE TEMP TRIGGER water_repair AFTER UPDATE OF processing_state,recalled_at,parser_version ON main.messages
 WHEN new.id<=(SELECT high FROM water_cursor) AND (new.processing_state='blacklist' AND old.processing_state<>'pending'
 OR new.recalled_at IS NOT old.recalled_at OR new.parser_version IS NOT old.parser_version)
 BEGIN UPDATE water_cursor SET g=0; END;`)
  const update = () => {
    const { g, high } = db.get('select * from water_cursor')
    const reset = g !== db.active.id
    const end = db.get('SELECT coalesce(max(id),0) n FROM messages').n
    const start = reset ? 0 : high
    const max = Math.min(end, start + batch)
    if (reset) db.run('DELETE FROM water')
    const fill = (filter: any) =>
      db.run(
        `INSERT INTO water
 SELECT substr(${date},1,10),m.conversation_id,CASE WHEN m.direction='out' THEN 0 ELSE m.sender_identity_id END,
 ${waterType},substr(${date},12,2),count(*),
 sum(f.content_weight+CASE WHEN m.parser_version=1 THEN classic_length(m.plain_text)-f.visible_chars+f.reply_count ELSE 0 END),max(${instant}),min(${instant})
 FROM messages m CROSS JOIN message_features f CROSS JOIN conversations c
 WHERE ${filter} AND f.message_id=m.id AND f.parser_version=m.parser_version AND c.id=m.conversation_id AND c.scene='group'
 AND (m.direction='out' OR (m.direction='in' AND m.sender_kind='human' AND m.sender_identity_id IS NOT NULL AND ${predicate(db.rules)}))
 GROUP BY 1,2,3,4,5
 ON CONFLICT DO UPDATE SET n=n+excluded.n,words=words+excluded.words,last=max(last,excluded.last),first=min(first,excluded.first)`,
        ...(filter.includes('?') ? [start, max] : []),
      )
    if (reset || high < max) fill('m.id>? AND m.id<=?')
    if (!reset && db.get('select 1 from water_pending limit 1'))
      fill('m.id IN (SELECT id FROM water_pending)')
    db.run('DELETE FROM water_pending')
    db.run('UPDATE water_cursor SET g=?,high=?', db.active.id, max)
    return max < end
  }
  return inTransaction ? update() : db.tx(update)
}
const share = (rows: any[]) => {
  const sum = rows.reduce((s: any, x: any) => s + x.msgCount, 0)
  for (const x of rows) x.share = sum ? Math.round((x.msgCount / sum) * 10000) / 10000 : 0
  return sum
}
const base = ` FROM water w JOIN conversations c ON c.id=w.conversation_id
 JOIN accounts a ON a.id=c.account_id LEFT JOIN user_identities u ON u.id=w.uid
 LEFT JOIN members b ON b.conversation_id=c.id AND b.identity_id=w.uid WHERE a.bot_id=?`
const people = " AND w.uid>0 AND u.platform_id<>''"
function personal(rows: any, ranges: any) {
  return ranges.map(({ from, to }: any) => {
    const days = new Set(),
      types = new Map()
    let msgCount = 0,
      wordCount = 0,
      hours = Array<number>(24).fill(0),
      firstAt = Infinity,
      lastAt = 0,
      last,
      streak = 0,
      best = 0,
      prev: any
    for (const row of rows) {
      if (row.day < from || row.day > to) continue
      if (!days.has(row.day)) {
        const t = Date.parse(row.day)
        streak = t - prev === 86400000 ? streak + 1 : 1
        prev = t
        best = Math.max(best, streak)
        days.add(row.day)
      }
      firstAt = Math.min(firstAt, row.first)
      hours[Number(row.hour)] += row.n
      msgCount += row.n
      wordCount += row.words
      types.set(row.kind, (types.get(row.kind) || 0) + row.n)
      if (row.last > lastAt) {
        lastAt = row.last
        last = row
      }
    }
    const segments = Array.from(types, ([key, msgCount]) => ({ key, msgCount }))
    share(segments)
    return {
      segments,
      users: last
        ? [
            {
              key: last.key,
              avatar: last.avatar,
              name: last.name,
              card: last.card,
              msgCount,
              wordCount,
              lastAt, firstAt, hours,
              activeDays: days.size,
              continuousDays: best,
            },
          ]
        : [],
    }
  })
}
export function waterQuery(db: any, { account, group, user, from, to, senderKind, topN, rankFor, granularity, ranges, view }: any) {
  if (!account) throw Error('Missing water account')
  project(db)
  const args = [String(account)]
  if (view === 'scope') {
    return db.get(
      `SELECT min(w.day) earliest,count(distinct c.id) groups,count(distinct u.platform_id) users` +
        base +
        people,
      ...args,
    )
  }
  if (view === 'visibility' || view === 'history') return visibility(db, account, group, view)
  const bot = senderKind === 'self'
  let source = base + (bot ? ' AND w.uid=0' : people)
  if (group) {
    source += ' AND c.platform_id=?'
    args.push(String(group))
  }
  if (user) {
    source += ' AND u.platform_id=?'
    args.push(String(user))
  }
  const visible = bot || !db.rules.hide_left_members ? '' : ' AND NOT ' + hidden
  if (ranges) {
    if (!user || ranges.length !== 5) throw Error('Missing member or periods')
    return personal(
      db.all(
        `SELECT w.*,u.platform_id key,u.nickname name,b.card,${memberAvatarSql} avatar` +
          source +
          visible +
          ' ORDER BY w.day,w.last',
        ...args,
      ),
      ranges,
    )
  }
  source += ' AND w.day BETWEEN ? AND ?'
  args.push(from, to)
  const excluded =
    visible && view === 'rank'
      ? db.get('SELECT count(distinct b.id) members,sum(w.n) messages' + source + ' AND ' + hidden, ...args)
      : null
  source += visible
  const limit = Math.max(1, Math.min(500, Number(topN) || 10))
  const result: any = { hidden: excluded, targets: [], users: [], series: [], segments: [], platforms: [] }
  if (view === 'rank' || user) {
    const rows = db.all(
      `WITH totals AS (SELECT u.platform_id key,u.nickname name,b.card,${memberAvatarSql} avatar,
 sum(w.n) msgCount,sum(w.words) wordCount,count(distinct w.day) activeDays,max(w.last) lastAt
 ${source} GROUP BY u.platform_id), ranked AS (SELECT *,rank() OVER(ORDER BY msgCount DESC) position,
 row_number() OVER(ORDER BY msgCount DESC,key) rn,count(*) OVER() activeUsers,sum(msgCount) OVER() total FROM totals)
 SELECT * FROM ranked WHERE rn<=? OR key=? ORDER BY rn`,
      ...args,
      limit,
      rankFor,
    )
    result.users = rows.slice(0, limit)
    const denominator = share(result.users)
    const mine = rows.find((x: any) => x.key === rankFor)
    if (mine) {
      mine.share = denominator ? Math.round((mine.msgCount / denominator) * 10000) / 10000 : 0
      result.rankFor = { user: mine, rank: mine.position }
    }
    result.summary = { msgCount: rows[0]?.total || 0, activeUsers: rows[0]?.activeUsers || 0 }
    if (view === 'rank') return result
  }
  result.summary = db.get(
    'SELECT coalesce(sum(w.n),0) msgCount,coalesce(sum(w.words),0) wordCount,count(distinct u.platform_id) activeUsers' +
      source,
    ...args,
  )
  if (view === 'active') return result
  if (granularity === 'total') {
    result.targets = db.all(
      `SELECT c.platform_id key,c.name,${avatarSql('c.avatar_url')} avatar,sum(w.n) msgCount` +
        source +
        ' GROUP BY c.id ORDER BY msgCount DESC,c.platform_id LIMIT ?',
      ...args,
      limit,
    )
    share(result.targets)
  } else {
    const bucket = granularity === 'hourOfDay' ? 'w.hour' : granularity === 'hour' ? "w.day||' '||w.hour||':00'" : 'w.day'
    result.series = db.all(
      'SELECT ' + bucket + ' bucket,sum(w.n) msgCount' + source + ' GROUP BY 1 ORDER BY 1',
      ...args,
    )
  }
  result.segments = db.all(
    'SELECT w.kind key,sum(w.n) msgCount' + source + ' GROUP BY 1 ORDER BY 2 DESC,1',
    ...args,
  )
  share(result.segments)
  result.platforms = db.all(
    'SELECT a.adapter key,sum(w.n) msgCount' + source + ' GROUP BY a.adapter ORDER BY 2 DESC,1',
    ...args,
  )
  share(result.platforms)
  return result
}
const members = ` FROM members b JOIN conversations c ON c.id=b.conversation_id JOIN accounts a ON a.id=c.account_id
 JOIN user_identities u ON u.id=b.identity_id`
function visibility(db: any, account: any, group: any, view: any) {
  const past = view === 'history'
  const filter = " WHERE c.scene='group' AND a.bot_id=?" + (group ? ' AND c.platform_id=?' : '')
  const args = group ? [account, group] : [account]
  const count =
    '(SELECT coalesce(sum(w.n),0) FROM water w WHERE w.uid=b.identity_id AND w.conversation_id=c.id)'
  const stats = db.get(
    'SELECT count(*) active,coalesce(sum(' +
      count +
      '),0) hiddenMessages' +
      members +
      filter +
      ' AND ' +
      hidden,
    ...args,
  )
  const rows = db.all(
    `SELECT c.name,c.platform_id targetId,u.platform_id userId,coalesce(b.card,u.nickname) nickname,${count} hiddenCount,` +
      (past ? 'h.reason,h.effective_at' : "'membership.remove' reason,coalesce(b.left_at,b.updated_at)") +
      ' sinceMs' +
      members +
      (past ? ' JOIN membership_history h ON h.member_id=b.id' : '') +
      filter +
      ' AND ' +
      (past ? "h.current_state='left'" : hidden) +
      ' ORDER BY sinceMs DESC LIMIT 200',
    ...args,
  )
  return { rows, stats }
}
export function waterAdmin(db: any, { account, group, user, profiles }: any) {
  if (!account || !group || (!user && !profiles)) throw Error('Missing water member scope')
  let changed = 0
  for (const x of profiles || [{ user }]) {
    const row = db.get(
      'SELECT b.*' +
        members +
        " WHERE a.bot_id=? AND c.scene='group' AND c.platform_id=? AND u.platform_id=?" +
        (profiles ? '' : ' AND ' + hidden),
      account,
      group,
      x.user,
    )
    if (!row) continue
    const now = Date.now()
    if (profiles) {
      const fields = { card: x.card, nickname: x.nickname }
      if (!fields.card && !fields.nickname) continue
      db.entity(
        'members',
        { conversation_id: row.conversation_id, identity_id: row.identity_id },
        fields,
        now,
      )
      if (x.nickname) db.entity('user_identities', { id: row.identity_id }, { nickname: x.nickname }, now)
    } else {
      db.patch('members', row.id, { membership_state: 'present', visibility: 'visible' })
      db.add('membership_history', {
        conversation_id: row.conversation_id,
        member_id: row.id,
        current_state: 'present',
        previous_state: row.membership_state,
        reason: 'manual_restore',
        visibility: 'visible',
        effective_at: now,
      })
    }
    changed++
  }
  return changed
}
