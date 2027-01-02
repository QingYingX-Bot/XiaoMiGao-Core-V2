import { predicate } from './checks.js'
import { hidden } from './water.js'

// Read the row immediately after ingest, not at dispatch: several messages can
// be archived together while an earlier plugin is still sending its reply.
function messageCounts(db: any, id: number) {
  const m = db.get('SELECT account_id,conversation_id,event_at,direction,sender_identity_id FROM messages WHERE id=?', id)
  const day = db.day(m.event_at)
  const out = m.direction === 'out'
  const suffix = out ? 'sent' : 'received'
  const row = db.get(
    `SELECT c.scene,coalesce(a.group_${suffix},0)+coalesce(a.private_${suffix},0)+coalesce(a.guild_${suffix},0) total,
     d.${suffix}_count conversation FROM account_daily a JOIN conversation_daily d
     ON d.generation_id=a.generation_id AND d.day=a.day JOIN conversations c ON c.id=d.conversation_id
     WHERE a.generation_id=? AND a.day=? AND a.account_id=? AND d.conversation_id=?`,
    db.active.id, day, m.account_id, m.conversation_id,
  )
  if (!row) return
  row.global = db.get(
    `SELECT sum(coalesce(group_${suffix},0)+coalesce(private_${suffix},0)+coalesce(guild_${suffix},0)) n
     FROM account_daily WHERE generation_id=? AND day=?`, db.active.id, day,
  ).n
  if (!out && m.sender_identity_id) {
    const user = db.get('SELECT platform_id id FROM user_identities WHERE id=?', m.sender_identity_id)?.id
    if (user) {
      // Catch up from the last archived id, including intervals with DEBUG disabled.
      const key = [db.active.id, m.account_id, day]
      db.sql.exec(`CREATE TEMP TABLE IF NOT EXISTS log_received(
        g INTEGER, account INTEGER, day TEXT, user TEXT, conversation INTEGER, n INTEGER,
        PRIMARY KEY(g,account,day,user,conversation)) WITHOUT ROWID`)
      const last = db.get("SELECT n FROM log_received WHERE g=? AND account=? AND day=? AND user='' AND conversation=0", ...key)?.n
      if (!last) db.run('DELETE FROM log_received WHERE g<>? OR day<>?', db.active.id, day)
      const midnight = Date.parse(day + 'T00:00:00Z')
      const where = last ? 'm.id>? AND m.id<=?' : 'm.event_at BETWEEN ? AND ?'
      db.run(`INSERT INTO log_received SELECT ?,?,?,u.platform_id,m.conversation_id,count(*)
        FROM messages m JOIN user_identities u ON u.id=m.sender_identity_id
        WHERE ${where} AND m.account_id=? AND m.direction='in' AND u.platform_id<>'' AND local_day(m.event_at)=?
        GROUP BY u.platform_id,m.conversation_id ON CONFLICT DO UPDATE SET n=n+excluded.n`,
        ...key, ...(last ? [last,id] : [midnight-86400000,midnight+172800000]), m.account_id, day)
      db.run("INSERT OR REPLACE INTO log_received VALUES(?,?,?,'',0,?)", ...key, id)
      Object.assign(row, db.get(`SELECT sum(n) user,sum(n) FILTER(WHERE conversation=?) member
        FROM log_received WHERE g=? AND account=? AND day=? AND user=?`, m.conversation_id, ...key, user))
    }
  }
  return { ...row, day: day === db.day() ? '今日' : day }
}

// Water uses reception time (UTC+8) and excludes invisible members. Only
// display a +1 when this particular message qualified for the projection.
function groupCounts(db: any, m: any) {
  const visible = db.rules.hide_left_members ? ' AND NOT ' + hidden : ''
  const eligible = db.get(
    `SELECT 1 FROM messages m JOIN message_features f ON f.message_id=m.id AND f.parser_version=m.parser_version
     JOIN user_identities u ON u.id=m.sender_identity_id
     LEFT JOIN members b ON b.conversation_id=m.conversation_id AND b.identity_id=u.id
     WHERE m.id=? AND m.sender_kind='human' AND u.platform_id<>''
     AND ${predicate(db.rules)}${visible}`, m.id,
  )
  if (!eligible) return { excluded: true }
  return {}
}

// Only the first handled record for a message advances these transactional counters.
function commandCounts(db: any, m: any, token: string) {
  const day = db.day(m.event_at)
  const key = [db.active.id, day]
  const account = m.account_id
  const uid = db.get('SELECT platform_id id FROM user_identities WHERE id=?', m.sender_identity_id)?.id
  db.sql.exec(`CREATE TEMP TABLE IF NOT EXISTS log_commands(
    g INTEGER, day TEXT, account INTEGER, kind TEXT, name TEXT, n INTEGER,
    PRIMARY KEY(g,day,account,kind,name)) WITHOUT ROWID`)
  const read = (a: number, kind: string, name = '') =>
    db.get('SELECT n FROM log_commands WHERE g=? AND day=? AND account=? AND kind=? AND name=?', ...key,a,kind,name)?.n
  const dimensions = [[0,'global',''], [account,'total',''], [account,'token',token],
    [account,'conversation',String(m.conversation_id)]]
  if (uid) dimensions.push([account,'user',uid])
  if (!read(0,'global')) {
    db.run('DELETE FROM log_commands')
    const midnight = Date.parse(day + 'T00:00:00Z')
    db.run(`WITH hits AS MATERIALIZED (
      SELECT m.account_id a,cast(m.conversation_id as text) c,u.platform_id u,
        coalesce(nullif(p.command_text,''),p.plugin_name||'/'||coalesce(p.command_name,'unknown')) t,min(p.id)
      FROM accounts a CROSS JOIN messages m ON m.account_id=a.id
      CROSS JOIN message_processing p ON p.message_id=m.id LEFT JOIN user_identities u ON u.id=m.sender_identity_id
      WHERE m.event_at BETWEEN ? AND ? AND local_day(m.event_at)=?
      AND p.result='handled' AND (p.command_text<>'' OR p.plugin_name IS NOT NULL) GROUP BY m.id
    ) INSERT INTO log_commands SELECT ?,?,* FROM (
      SELECT 0,'global','',count(*) FROM hits UNION ALL
      SELECT a,'total','',count(*) FROM hits GROUP BY a UNION ALL
      SELECT a,'token',t,count(*) FROM hits GROUP BY a,t UNION ALL
      SELECT a,'conversation',c,count(*) FROM hits GROUP BY a,c UNION ALL
      SELECT a,'user',u,count(*) FROM hits WHERE u<>'' GROUP BY a,u)`,
      midnight-86400000, midnight+172800000, day,...key)
  } else {
    for (const dimension of dimensions)
      db.run('INSERT INTO log_commands VALUES(?,?,?,?,?,1) ON CONFLICT DO UPDATE SET n=n+1',...key,...dimension)
  }
  const scene = db.get('SELECT scene FROM conversations WHERE id=?',m.conversation_id).scene
  return { day: day === db.day() ? '今日' : day, scene, total: read(account,'total'), global: read(0,'global'),
    calls: read(account,'token',token), user: uid ? read(account,'user',uid) : undefined,
    conversation: read(account,'conversation',String(m.conversation_id)) }
}

// The render worker is the sole writer. Seed from the committed day once,
// then update only the dimensions touched by the newly inserted request.
export function renderCounts(db: any, id: number) {
  const event = db.get('SELECT day,template_key,plugin_key,ok,cache_hit,is_probe FROM render_events WHERE id=?', id)
  if (!event || event.is_probe) return
  const day = event.day
  db.sql.exec(`CREATE TEMP TABLE IF NOT EXISTS log_render(
    day TEXT, kind TEXT, name TEXT, n INTEGER, PRIMARY KEY(day,kind,name)) WITHOUT ROWID`)
  const read = (kind: string, name = '') =>
    db.get('SELECT n FROM log_render WHERE day=? AND kind=? AND name=?', day, kind, name)?.n
  if (!read('total')) {
    db.run('DELETE FROM log_render')
    for (const [kind, field] of [['template', 'template_key'], ['plugin', 'plugin_key']])
      db.run(`INSERT INTO log_render SELECT day,?,${field},count(*) FROM render_events
              WHERE day=? AND is_probe=0 GROUP BY day,${field}`, kind, day)
    db.run(`INSERT INTO log_render SELECT day,'total','',count(*) FROM render_events
            WHERE day=? AND is_probe=0 GROUP BY day`, day)
    db.run(`INSERT INTO log_render SELECT day,'cache','',count(*) FROM render_events
            WHERE day=? AND is_probe=0 AND cache_hit=1 GROUP BY day`, day)
  } else {
    const bump = (kind: string, name = '') =>
      db.run('INSERT INTO log_render VALUES(?,?,?,1) ON CONFLICT DO UPDATE SET n=n+1', day, kind, name)
    bump('total')
    bump('template', event.template_key)
    bump('plugin', event.plugin_key)
    if (event.cache_hit) bump('cache')
  }
  return {
    day: day === db.day() ? '今日' : day,
    total: read('total'), template: read('template', event.template_key),
    plugin: read('plugin', event.plugin_key), cache: event.cache_hit ? read('cache') : undefined,
  }
}

// Diagnostics must not roll back ingestion. Discard partial temporary
// counters so the next successful read seeds them from durable rows.
function optionalCounts<T>(db: any, read: () => T, table?: 'log_received' | 'log_commands') {
  try {
    return read()
  } catch {
    db.logCountFailures = (db.logCountFailures ?? 0) + 1
    if (table) db.sql.exec('DROP TABLE IF EXISTS temp.' + table)
    return undefined
  }
}

export const readMessageCounts = (db: any, id: number) =>
  optionalCounts(db, () => messageCounts(db, id), 'log_received')
export const readGroupCounts = (db: any, m: any) =>
  optionalCounts(db, () => groupCounts(db, m))
export const readCommandCounts = (db: any, m: any, token: string) =>
  optionalCounts(db, () => commandCounts(db, m, token), 'log_commands')
