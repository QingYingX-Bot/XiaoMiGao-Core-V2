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
const usableAvatarSql = (col: any) => `CASE WHEN lower(${col})='https://thirdqq.qlogo.cn/bqqthird' THEN NULL ELSE ${avatarSql(col)} END`
const memberAvatarSql = `coalesce(${usableAvatarSql('b.avatar_url')},${usableAvatarSql('u.avatar_url')},
 CASE WHEN a.adapter='icqq' AND u.platform_id<>'self' AND u.platform_id GLOB '[0-9]*' AND u.platform_id NOT GLOB '*[^0-9]*'
 THEN 'https://q1.qlogo.cn/g?b=qq&nk='||u.platform_id||'&s=640' END,
 CASE WHEN a.adapter='qqbot' AND a.app_id IS NOT NULL AND a.app_id<>'' AND u.platform_id<>'self' AND u.platform_id<>''
 THEN 'https://q.qlogo.cn/qqapp/'||a.app_id||'/'||u.platform_id||'/640' END)`

const isReadOnly = (db: any) => Boolean(db.sql?.readOnly) || db.get('PRAGMA query_only')?.query_only === 1
function aliasPairs(db: any, options: any = {}): any[] {
  let pairs: any[] = []
  try {
    const loaded = options?.identityAliases ?? db.cfg?.identity_aliases
    if (loaded && typeof loaded === 'object') pairs = Array.isArray(loaded) ? loaded : Object.values(loaded).flat()
    if (!pairs.length && typeof (globalThis as any).Bot?.statisticsIdentityAliases === 'function') pairs = (globalThis as any).Bot.statisticsIdentityAliases()
  } catch {}
  return normalizeAliases(pairs)
}
function normalizeAliases(pairs: any) {
  return (Array.isArray(pairs) ? pairs : []).flatMap(item => {
    const adapter = String(item?.adapter ?? '').trim().toLowerCase()
    const openid = String(item?.openid ?? item?.alias ?? '').trim()
    const number = String(item?.number ?? item?.platform_id ?? '').trim()
    if (!openid || !number || openid === number) return []
    return adapter ? [{ adapter, platformId: number, alias: openid }, { adapter, platformId: openid, alias: number }] : [{ adapter: 'qqbot', platformId: number, alias: openid }, { adapter: 'icqq', platformId: openid, alias: number }]
  })
}
function canonicalAliasValue(db: any, options: any, value: any) {
  if (value == null) return value
  const loaded = options?.identityAliases ?? db.cfg?.identity_aliases
  const pairs = Array.isArray(loaded) ? loaded : loaded && typeof loaded === 'object' ? Object.values(loaded).flat() : []
  for (const item of pairs as any[]) {
    const openid = String(item?.openid ?? '')
    const number = String(item?.number ?? '')
    if (openid && number && openid === String(value)) return number
  }
  return String(value)
}
// Keep aliases in a query-local CTE instead of TEMP tables. This is accepted by
// read-only report connections and avoids stale alias state between requests.
const aliasCte = (db: any, options: any = {}) => {
  const rows = aliasPairs(db, options)
  if (!rows.length) return 'WITH identity_aliases(adapter,platform_id,alias) AS (SELECT NULL,NULL,NULL WHERE 0) '
  const values = rows.map((x) => `('${String(x.adapter).replaceAll("'", "''")}','${String(x.platformId).replaceAll("'", "''")}','${String(x.alias).replaceAll("'", "''")}')`).join(',')
  return `WITH identity_aliases(adapter,platform_id,alias) AS (VALUES ${values}) `
}
const withAliasCtes = (cte: string, body: string) => {
  const next = body.trimStart()
  if (next.startsWith('WITH ')) return cte + next.slice(5)
  if (/^totals AS \(/i.test(next)) return cte + ', ' + next
  return cte + next
}
const canonicalIdentity = (conversation = 'c', identity = 'u') =>
  `coalesce((SELECT min(alias) FROM identity_aliases a WHERE a.adapter=lower(coalesce((SELECT adapter FROM accounts WHERE id=${identity}.account_id),'')) AND a.platform_id=${identity}.platform_id),${identity}.platform_id)`
// 群会话也使用绑定表归并：QQBot 的群 OpenID 与 ICQQ 的数字群号必须落到同一统计范围，
// 否则同一群的历史消息会在本群榜里被拆成两个 group。
const canonicalGroup = (conversation = 'c') =>
  `coalesce((SELECT min(alias) FROM identity_aliases a WHERE a.adapter=lower(coalesce((SELECT adapter FROM accounts WHERE id=${conversation}.account_id),'')) AND a.platform_id=${conversation}.platform_id),${conversation}.platform_id)`
const groupKey = `(CASE WHEN ${canonicalGroup()} GLOB '[0-9]*' AND ${canonicalGroup()} NOT GLOB '*[^0-9]*' THEN ${canonicalGroup()} ELSE (SELECT p.platform_id FROM conversations p JOIN accounts pa ON pa.id=p.account_id WHERE p.scene='group' AND pa.adapter=a.adapter AND p.platform_id GLOB '[0-9]*' AND p.platform_id NOT GLOB '*[^0-9]*' AND (p.platform_id=${canonicalGroup()} OR EXISTS(SELECT 1 FROM identity_aliases x WHERE x.adapter=lower(coalesce(pa.adapter,'')) AND x.platform_id=p.platform_id AND x.alias=${canonicalGroup()})) LIMIT 1) END)`

// Stored rows cannot retain a placeholder avatar. Fill the deterministic QQ avatar
// only when reading; this also repairs archives written before the ICQQ parser fix.
export function repairAvatars(db: any) {
  if (db.sql?.readOnly || db.get('PRAGMA query_only').query_only === 1) return 0
  return db.tx(() => {
    const current = 'https://thirdqq.qlogo.cn/bqqthird'
    const icqq = "account_id IN (SELECT id FROM accounts WHERE adapter='icqq')"
    db.run("UPDATE user_identities SET avatar_url=NULL WHERE lower(coalesce(avatar_url,''))=?", current)
    db.run("UPDATE users SET avatar_url=NULL WHERE lower(coalesce(avatar_url,''))=? AND id IN (SELECT user_id FROM user_identities WHERE lower(coalesce(avatar_url,''))=?)", current, current)
    db.run("UPDATE members SET avatar_url=NULL WHERE lower(coalesce(avatar_url,''))=? AND identity_id IN (SELECT id FROM user_identities WHERE lower(coalesce(avatar_url,''))=?)", current, current)
    db.run("UPDATE user_identities SET avatar_url='https://q1.qlogo.cn/g?b=qq&nk='||platform_id||'&s=640' WHERE (avatar_url IS NULL OR avatar_url='') AND platform_id<>'self' AND platform_id GLOB '[0-9]*' AND platform_id NOT GLOB '*[^0-9]*' AND " + icqq)
    db.run("UPDATE users SET avatar_url='https://q1.qlogo.cn/g?b=qq&nk='||(SELECT u.platform_id FROM user_identities u WHERE u.user_id=users.id AND u.platform_id<>'self' AND u.platform_id GLOB '[0-9]*' AND u.platform_id NOT GLOB '*[^0-9]*' ORDER BY u.id LIMIT 1)||'&s=640' WHERE (avatar_url IS NULL OR avatar_url='') AND id IN (SELECT u.user_id FROM user_identities u WHERE u.platform_id<>'self' AND u.platform_id GLOB '[0-9]*' AND u.platform_id NOT GLOB '*[^0-9]*' AND " + icqq.replace('account_id','u.account_id') + ")")
    db.run("UPDATE members SET avatar_url=(SELECT 'https://q1.qlogo.cn/g?b=qq&nk='||u.platform_id||'&s=640' FROM user_identities u JOIN conversations c ON c.account_id=u.account_id WHERE u.id=identity_id AND c.id=conversation_id AND u.platform_id<>'self' AND u.platform_id GLOB '[0-9]*' AND u.platform_id NOT GLOB '*[^0-9]*' AND " + icqq.replace('account_id','u.account_id') + ") WHERE (avatar_url IS NULL OR avatar_url='') AND identity_id IN (SELECT u.id FROM user_identities u WHERE u.platform_id<>'self' AND u.platform_id GLOB '[0-9]*' AND u.platform_id NOT GLOB '*[^0-9]*' AND " + icqq.replace('account_id','u.account_id') + ")")
    db.run("UPDATE user_identities SET avatar_url='https://q.qlogo.cn/qqapp/'||(SELECT a.app_id FROM accounts a WHERE a.id=user_identities.account_id)||'/'||platform_id||'/640' WHERE (avatar_url IS NULL OR avatar_url='') AND platform_id<>'self' AND platform_id<>'' AND account_id IN (SELECT id FROM accounts WHERE adapter='qqbot' AND app_id IS NOT NULL AND app_id<>'')")
    db.run("UPDATE users SET avatar_url=(SELECT ui.avatar_url FROM user_identities ui WHERE ui.user_id=users.id AND ui.avatar_url LIKE 'https://q.qlogo.cn/qqapp/%' ORDER BY ui.id LIMIT 1) WHERE (avatar_url IS NULL OR avatar_url='') AND id IN (SELECT ui.user_id FROM user_identities ui WHERE ui.avatar_url LIKE 'https://q.qlogo.cn/qqapp/%')")
    db.run("UPDATE members SET avatar_url=(SELECT ui.avatar_url FROM user_identities ui WHERE ui.id=members.identity_id) WHERE (avatar_url IS NULL OR avatar_url='') AND identity_id IN (SELECT ui.id FROM user_identities ui WHERE ui.avatar_url LIKE 'https://q.qlogo.cn/qqapp/%')")
  })
}

// The projection lives only on this SQLite connection. A generation change or a
// retroactive exclusion rebuilds it. Delayed admissions below the cursor are replayed once.
export function project(db: any, batch: any = Infinity, inTransaction = false) {
  // Live report workers use a read-only SQLite connection, where even TEMP
  // writes are rejected with SQLITE_READONLY. They only need a source view,
  // so the read-only path below rebuilds the same aggregate directly in SQL.
  if (isReadOnly(db)) return false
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
 BEGIN UPDATE water_cursor SET g=0; END;
 CREATE TEMP TRIGGER water_duplicate AFTER UPDATE OF duplicate_of ON main.messages
 WHEN new.id<=(SELECT high FROM water_cursor) AND new.duplicate_of IS NOT old.duplicate_of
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
 WHERE m.duplicate_of IS NULL AND ${filter} AND f.message_id=m.id AND f.parser_version=m.parser_version AND c.id=m.conversation_id AND c.scene='group'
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
// The base is resolved per query so the read-only report connection can use the
// same SQL without a TEMP projection.
const baseFrom = (waterSource: any) => ` FROM ${waterSource} w JOIN conversations c ON c.id=w.conversation_id
 JOIN accounts a ON a.id=c.account_id LEFT JOIN user_identities u ON u.id=w.uid
 LEFT JOIN members b ON b.conversation_id=c.id AND b.identity_id=w.uid WHERE 1=1`
const accountFilter = (account: any) => account ? ' AND a.bot_id=?' : ''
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
const readonlyWaterSource = (db: any) => `SELECT substr(${date},1,10) day,m.conversation_id,CASE WHEN m.direction='out' THEN 0 ELSE m.sender_identity_id END uid,
 ${waterType} kind,substr(${date},12,2) hour,count(*) n,
 sum(f.content_weight+CASE WHEN m.parser_version=1 THEN classic_length(m.plain_text)-f.visible_chars+f.reply_count ELSE 0 END) words,
 max(${instant}) last,min(${instant}) first
 FROM messages m CROSS JOIN message_features f CROSS JOIN conversations c
 WHERE m.duplicate_of IS NULL AND f.message_id=m.id AND f.parser_version=m.parser_version AND c.id=m.conversation_id AND c.scene='group'
 AND (m.direction='out' OR (m.direction='in' AND m.sender_kind='human' AND m.sender_identity_id IS NOT NULL AND ${predicate(db.rules)}))
 GROUP BY 1,2,3,4,5`
export function waterScope(db: any, options: any = {}) {
  const ctx = waterBase(db, { ...options, from: undefined, to: undefined })
  return ctx.qget(
    `SELECT min(w.day) earliest,count(distinct coalesce(${groupKey},c.platform_id)) groups,count(distinct ${canonicalIdentity()}) users` +
      ctx.source,
    ...ctx.args,
  )
}

export function waterVisibility(db: any, options: any = {}) {
  const ctx = waterBase(db, { ...options, from: undefined, to: undefined })
  return visibility(
    db,
    options.account,
    options.group,
    options.view === 'history' ? 'history' : 'visibility',
    ctx.waterSource,
    options.identityAliases,
  )
}

export function waterQuery(db: any, { account, group, user, from, to, senderKind, topN, rankFor, granularity, ranges, view, identityAliases }: any) {
  const readonly = isReadOnly(db)
  if (!readonly) {
    repairAvatars(db)
    project(db)
  }
  const waterSource = readonly ? '(' + readonlyWaterSource(db) + ')' : 'water'
  const cte = aliasCte(db, { identityAliases })
  const qget = (q: any, ...v: any[]): any => db.get(withAliasCtes(cte, q), ...v)
  const qall = (q: any, ...v: any[]): any => db.all(withAliasCtes(cte, q), ...v)
  const args = account ? [String(account)] : []
  const accountSql = accountFilter(account)
  const rankKey = rankFor == null ? rankFor : canonicalAliasValue(db, { identityAliases }, rankFor)
  if (view === 'scope') {
    return qget(
      `SELECT min(w.day) earliest,count(distinct coalesce(${groupKey}, c.platform_id)) groups,count(distinct ${canonicalIdentity()}) users` +
        baseFrom(waterSource) + accountSql +
        people,
      ...args,
    )
  }
  if (view === 'visibility' || view === 'history') return visibility(db, account, group, view, waterSource, identityAliases)
  const bot = senderKind === 'self'
  let source = baseFrom(waterSource) + accountSql + (bot ? ' AND w.uid=0' : people)
  if (group) {
    source += ' AND (' + canonicalGroup() + '=? OR c.platform_id=? OR EXISTS (SELECT 1 FROM identity_aliases x WHERE x.platform_id=? AND x.alias=c.platform_id))'
    args.push(String(group), String(group), String(group))
  }
  if (user) {
    source += ' AND (' + canonicalIdentity() + '=? OR u.platform_id=? OR EXISTS (SELECT 1 FROM identity_aliases x WHERE x.platform_id=? AND x.alias=u.platform_id))'
    args.push(String(user), String(user), String(user))
  }
  const visible = bot || !db.rules.hide_left_members ? '' : ' AND NOT ' + hidden
  if (ranges) {
    if (!user || ranges.length !== 5) throw Error('Missing member or periods')
    return personal(
      qall(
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
      ? qget(
          `SELECT count(*) members,coalesce(sum(hidden_count),0) messages FROM (
             SELECT ${canonicalIdentity()}, ${canonicalGroup()} group_key,
               sum(w.n) hidden_count
             ${source} AND ${hidden}
             GROUP BY 1,2
           )`,
          ...args,
        )
      : null
  source += visible
  const limit = Math.max(1, Math.min(500, Number(topN) || 10))
  const result: any = { hidden: excluded, targets: [], users: [], series: [], segments: [], platforms: [] }
  if (view === 'rank' || (user && granularity !== 'total')) {
    const rows = qall(
      `totals AS (SELECT ${canonicalIdentity()} key,
 max(u.nickname) name,max(coalesce(b.card,'')) card,${memberAvatarSql} avatar,
 sum(w.n) msgCount,sum(w.words) wordCount,count(distinct w.day) activeDays,max(w.last) lastAt
 ${source} GROUP BY ${canonicalIdentity()}), ranked AS (SELECT *,rank() OVER(ORDER BY msgCount DESC) position,
 row_number() OVER(ORDER BY msgCount DESC,key) rn,count(*) OVER() activeUsers,sum(msgCount) OVER() total FROM totals)
 SELECT * FROM ranked WHERE rn<=? OR key=? ORDER BY rn`,
      ...args,
      limit,
      rankKey,
    )
    result.users = rows.slice(0, limit)
    const denominator = share(result.users)
    const mine = rows.find((x: any) => x.key === rankKey)
    if (mine) {
      mine.share = denominator ? Math.round((mine.msgCount / denominator) * 10000) / 10000 : 0
      result.rankFor = { user: mine, rank: mine.position }
    }
    result.summary = { msgCount: rows[0]?.total || 0, activeUsers: rows[0]?.activeUsers || 0 }
    if (view === 'rank') return result
  }
  result.summary = qget(
    'SELECT coalesce(sum(w.n),0) msgCount,coalesce(sum(w.words),0) wordCount,count(distinct ' + canonicalIdentity() + ') activeUsers' +
      source,
    ...args,
  )
  if (view === 'active' && granularity !== 'total') return result
  if (granularity === 'total') {
    result.targets = qall(
      `SELECT coalesce(${groupKey},c.platform_id) key,max(c.name) name,max(${avatarSql('c.avatar_url')}) avatar,sum(w.n) msgCount` +
        source +
        ` GROUP BY 1 ORDER BY msgCount DESC,1 LIMIT ?`,
      ...args,
      limit,
    )
    share(result.targets)
  } else {
    const bucket = granularity === 'hourOfDay' ? 'w.hour' : granularity === 'hour' ? "w.day||' '||w.hour||':00'" : 'w.day'
    result.series = qall(
      'SELECT ' + bucket + ' bucket,sum(w.n) msgCount' + source + ' GROUP BY 1 ORDER BY 1',
      ...args,
    )
  }
  result.segments = qall(
    'SELECT w.kind key,sum(w.n) msgCount' + source + ' GROUP BY 1 ORDER BY 2 DESC,1',
    ...args,
  )
  share(result.segments)
  result.platforms = qall(
    'SELECT a.adapter key,sum(w.n) msgCount' + source + ' GROUP BY a.adapter ORDER BY 2 DESC,1',
    ...args,
  )
  share(result.platforms)
  return result
}

const clampInt = (value: any, min: number, max: number, fallback: number) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}
const pickEnum = (value: any, allowed: string[], fallback: string) => {
  const text = String(value ?? '').trim()
  return allowed.includes(text) ? text : fallback
}
const roundShare = (value: any, total: any) => {
  const n = Number(value) || 0
  const sum = Number(total) || 0
  return sum ? Math.round((n / sum) * 10000) / 10000 : 0
}
const waterGranularity = (value: any) => pickEnum(value, ['day', 'hour', 'hourOfDay', 'total'], 'day')

/**
 * 面板水群统计的公共查询上下文。
 *
 * 新接口不再复用旧 `waterQuery` 的 view/ranges 语义：每个方法只做一件事，
 * 共用同一套账号、群聊、日期和可见性过滤。
 */
function waterBase(db: any, options: any = {}) {
  const readonly = isReadOnly(db)
  if (!readonly) {
    repairAvatars(db)
    project(db)
  }
  const waterSource = readonly ? '(' + readonlyWaterSource(db) + ')' : 'water'
  const cte = aliasCte(db, { identityAliases: options.identityAliases })
  const qget = (q: any, ...v: any[]): any => db.get(withAliasCtes(cte, q), ...v)
  const qall = (q: any, ...v: any[]): any => db.all(withAliasCtes(cte, q), ...v)
  const args: any[] = []
  const bot = options.senderKind === 'self'
  let source = baseFrom(waterSource) + accountFilter(options.account) + (bot ? ' AND w.uid=0' : people)
  if (options.account) args.push(String(options.account))
  if (options.group) {
    source += ' AND (' + canonicalGroup() + '=? OR c.platform_id=? OR EXISTS (SELECT 1 FROM identity_aliases x WHERE x.platform_id=? AND x.alias=c.platform_id))'
    args.push(String(options.group), String(options.group), String(options.group))
  }
  if (options.user) {
    source += ' AND (' + canonicalIdentity() + '=? OR u.platform_id=? OR EXISTS (SELECT 1 FROM identity_aliases x WHERE x.platform_id=? AND x.alias=u.platform_id))'
    args.push(String(options.user), String(options.user), String(options.user))
  }
  if (options.from && options.to) {
    source += ' AND w.day BETWEEN ? AND ?'
    args.push(String(options.from), String(options.to))
  }
  const visible = bot || !db.rules.hide_left_members ? '' : ' AND NOT ' + hidden
  return { db, readonly, waterSource, cte, qget, qall, args, source, visible, bot }
}

function addWaterSearch(ctx: any, kind: 'members' | 'groups', search: any) {
  const term = String(search ?? '').trim().toLowerCase()
  if (!term) return
  if (kind === 'members') {
    ctx.source += " AND (instr(lower(coalesce(b.card,'')),?)>0 OR instr(lower(coalesce(u.nickname,'')),?)>0 OR instr(lower(coalesce(u.platform_id,'')),?)>0)"
    ctx.args.push(term, term, term)
  } else {
    ctx.source += " AND (instr(lower(coalesce(c.name,'')),?)>0 OR instr(lower(coalesce(c.platform_id,'')),?)>0)"
    ctx.args.push(term, term)
  }
}

function waterSummary(ctx: any) {
  return ctx.qget(
    `SELECT coalesce(sum(w.n),0) msgCount,coalesce(sum(w.words),0) wordCount,
      count(distinct ${canonicalIdentity()}) activeUsers,
      count(distinct coalesce(${groupKey},c.platform_id)) activeGroups` +
      ctx.source + ctx.visible,
    ...ctx.args,
  )
}

function waterHidden(ctx: any) {
  if (!ctx.db.rules.hide_left_members || ctx.bot) return null
  return ctx.qget(
    `SELECT count(*) members,coalesce(sum(hidden_count),0) messages FROM (
      SELECT ${canonicalIdentity()},${canonicalGroup()} group_key,sum(w.n) hidden_count
      ${ctx.source} AND ${hidden} GROUP BY 1,2
    )`,
    ...ctx.args,
  )
}

function waterSeries(ctx: any, granularity: any) {
  if (granularity === 'total') return []
  const bucket = granularity === 'hourOfDay'
    ? 'w.hour'
    : granularity === 'hour'
      ? "w.day||' '||w.hour||':00'"
      : 'w.day'
  return ctx.qall(
    'SELECT ' + bucket + ' bucket,sum(w.n) msgCount' + ctx.source + ctx.visible + ' GROUP BY 1 ORDER BY 1',
    ...ctx.args,
  )
}

function waterSegments(ctx: any, total: any) {
  const rows = ctx.qall(
    'SELECT w.kind key,sum(w.n) msgCount' + ctx.source + ctx.visible + ' GROUP BY 1 ORDER BY 2 DESC,1',
    ...ctx.args,
  )
  for (const row of rows) row.share = roundShare(row.msgCount, total)
  return rows
}

function waterPlatforms(ctx: any, total: any) {
  const rows = ctx.qall(
    'SELECT a.adapter key,sum(w.n) msgCount' + ctx.source + ctx.visible + ' GROUP BY a.adapter ORDER BY 2 DESC,1',
    ...ctx.args,
  )
  for (const row of rows) row.share = roundShare(row.msgCount, total)
  return rows
}

function userTotalsCte(ctx: any) {
  return `totals AS (SELECT ${canonicalIdentity()} key,
    max(u.platform_id) platformId,max(u.nickname) name,max(coalesce(b.card,'')) card,
    max(${memberAvatarSql}) avatar,
    sum(w.n) msgCount,sum(w.words) wordCount,count(distinct w.day) activeDays,max(w.last) lastAt
    ${ctx.source}${ctx.visible} GROUP BY ${canonicalIdentity()})`
}

function groupTotalsCte(ctx: any) {
  return `totals AS (SELECT coalesce(${groupKey},c.platform_id) key,
    max(c.platform_id) platformId,max(c.name) name,max(${avatarSql('c.avatar_url')}) avatar,
    max(a.adapter) platform,sum(w.n) msgCount,sum(w.words) wordCount,count(distinct ${canonicalIdentity()}) activeUsers,
    max(w.last) lastAt,max(c.member_count) memberCount,max(c.receive_scope) receiveScope,
    max(c.membership_state) membershipState,max(c.bot_role) botRole,max(c.allow_proactive) allowProactive
    ${ctx.source}${ctx.visible} GROUP BY 1)`
}

function topUsers(ctx: any, limit: number, total: any) {
  const rows = ctx.qall(
    userTotalsCte(ctx) +
      ', ranked AS (SELECT *,rank() OVER (ORDER BY msgCount DESC) position,row_number() OVER (ORDER BY msgCount DESC,key) rn FROM totals)' +
      ' SELECT * FROM ranked ORDER BY rn LIMIT ?',
    ...ctx.args,
    limit,
  )
  for (const row of rows) {
    delete row.rn
    row.share = roundShare(row.msgCount, total)
  }
  return rows
}

function topGroups(ctx: any, limit: number, total: any) {
  const rows = ctx.qall(
    groupTotalsCte(ctx) +
      ', ranked AS (SELECT *,rank() OVER (ORDER BY msgCount DESC) position,row_number() OVER (ORDER BY msgCount DESC,key) rn FROM totals)' +
      ' SELECT * FROM ranked ORDER BY rn LIMIT ?',
    ...ctx.args,
    limit,
  )
  for (const row of rows) {
    delete row.rn
    row.share = roundShare(row.msgCount, total)
  }
  return rows
}

/** 面板水群总览：汇总、趋势、类型/平台分布和 Top 列表。 */
export function waterOverview(db: any, options: any = {}) {
  const ctx = waterBase(db, options)
  const summary = waterSummary(ctx)
  const granularity = waterGranularity(options.granularity)
  const top = clampInt(options.top ?? 5, 1, 500, 5)
  return {
    from: options.from ?? null,
    to: options.to ?? null,
    summary,
    series: waterSeries(ctx, granularity),
    segments: waterSegments(ctx, summary.msgCount),
    platforms: waterPlatforms(ctx, summary.msgCount),
    topUsers: topUsers(ctx, top, summary.msgCount),
    topGroups: topGroups(ctx, top, summary.msgCount),
  }
}

/** 成员水群榜：分页、搜索、排序。 */
export function waterMembers(db: any, options: any = {}) {
  const ctx = waterBase(db, options)
  addWaterSearch(ctx, 'members', options.search)
  const totals = userTotalsCte(ctx)
  const total = ctx.qget(
    totals + ' SELECT count(*) totalUsers,coalesce(sum(msgCount),0) totalMessages FROM totals',
    ...ctx.args,
  ) || { totalUsers: 0, totalMessages: 0 }
  const sort = pickEnum(options.sort, ['msgCount', 'wordCount', 'activeDays', 'lastAt'], 'msgCount')
  const order = String(options.order ?? '').toLowerCase() === 'asc' ? 'asc' : 'desc'
  const page = clampInt(options.page, 1, 100000, 1)
  const pageSize = clampInt(options.pageSize ?? options.limit, 1, 500, 20)
  const offset = (page - 1) * pageSize
  const sortSql = sort === 'lastAt' ? 'coalesce(lastAt,0)' : sort
  const ranked = totals +
    `, ranked AS (SELECT *,rank() OVER (ORDER BY msgCount DESC) position,row_number() OVER (ORDER BY ${sortSql} ${order},key) rn FROM totals)`
  const rows = ctx.qall(
    ranked + ' SELECT * FROM ranked ORDER BY rn LIMIT ? OFFSET ?',
    ...ctx.args,
    pageSize,
    offset,
  )
  for (const row of rows) {
    delete row.rn
    row.share = roundShare(row.msgCount, total.totalMessages)
  }
  let rankFor: any = null
  if (options.rankFor != null) {
    const key = canonicalAliasValue(db, { identityAliases: options.identityAliases }, options.rankFor)
    const row = ctx.qget(ranked + ' SELECT * FROM ranked WHERE key=? LIMIT 1', ...ctx.args, String(key))
    if (row) {
      delete row.rn
      row.share = roundShare(row.msgCount, total.totalMessages)
      rankFor = { rank: row.position, user: row }
    }
  }
  return {
    from: options.from ?? null,
    to: options.to ?? null,
    items: rows,
    total: Number(total.totalUsers) || 0,
    page,
    pageSize,
    summary: { msgCount: Number(total.totalMessages) || 0, activeUsers: Number(total.totalUsers) || 0 },
    ...(rankFor ? { rankFor } : {}),
    ...(options.includeHidden ? { hidden: waterHidden(ctx) } : {}),
  }
}

/** 单个成员详情：区间汇总、24 小时分布、消息类型、活跃群聊和日趋势。 */
export function waterMember(db: any, options: any = {}) {
  if (!options.user) throw Error('Missing member ID')
  const ctx = waterBase(db, options)
  const totalCtx = waterBase(db, { ...options, user: undefined })
  const total = Number(totalCtx.qget(
    'SELECT coalesce(sum(w.n),0) n' + totalCtx.source + totalCtx.visible,
    ...totalCtx.args,
  )?.n) || 0
  const rows = ctx.qall(
    `SELECT w.*,${canonicalIdentity()} key,u.platform_id platformId,u.nickname name,b.card,${memberAvatarSql} avatar,
      coalesce(${groupKey},c.platform_id) groupKey,c.platform_id groupPlatformId,c.name groupName,${avatarSql('c.avatar_url')} groupAvatar` +
      ctx.source + ctx.visible + ' ORDER BY w.day,w.hour,w.last',
    ...ctx.args,
  )
  const detail = personal(rows, [{ from: options.from, to: options.to }])[0] || { segments: [], users: [] }
  const user = detail.users[0]
  const msgCount = Number(user?.msgCount) || 0
  const groupMap = new Map<string, any>()
  const seriesMap = new Map<string, number>()
  for (const row of rows) {
    const gkey = String(row.groupKey || row.groupPlatformId || '')
    if (gkey) {
      const item = groupMap.get(gkey) || {
        key: gkey,
        platformId: row.groupPlatformId ?? null,
        name: row.groupName ?? null,
        avatar: row.groupAvatar ?? null,
        msgCount: 0,
        lastAt: 0,
      }
      item.msgCount += Number(row.n) || 0
      item.lastAt = Math.max(item.lastAt, Number(row.last) || 0)
      groupMap.set(gkey, item)
    }
    const day = String(row.day || '')
    if (day) seriesMap.set(day, (seriesMap.get(day) || 0) + (Number(row.n) || 0))
  }
  const groups = [...groupMap.values()].map((item) => ({
    ...item,
    share: roundShare(item.msgCount, msgCount),
  })).sort((a, b) => b.msgCount - a.msgCount || a.key.localeCompare(b.key))
  const series = [...seriesMap.entries()].map(([bucket, n]) => ({ bucket, msgCount: n }))
  const segments = (detail.segments || []).map((item: any) => ({
    ...item,
    share: roundShare(item.msgCount, msgCount),
  }))
  return {
    from: options.from ?? null,
    to: options.to ?? null,
    user: user
      ? {
          key: user.key,
          platformId: user.platformId || user.key,
          name: user.name,
          card: user.card,
          avatar: user.avatar,
        }
      : null,
    summary: {
      msgCount,
      wordCount: Number(user?.wordCount) || 0,
      activeDays: Number(user?.activeDays) || 0,
      continuousDays: Number(user?.continuousDays) || 0,
      firstAt: Number.isFinite(user?.firstAt) ? user.firstAt : null,
      lastAt: Number(user?.lastAt) || null,
      share: roundShare(msgCount, total),
    },
    hours: Array.isArray(user?.hours) ? user.hours : Array<number>(24).fill(0),
    segments,
    groups,
    series,
  }
}

/** 群聊水群榜 / 群聊目录：分页、搜索、排序。 */
export function waterGroups(db: any, options: any = {}) {
  const ctx = waterBase(db, options)
  addWaterSearch(ctx, 'groups', options.search)
  const totals = groupTotalsCte(ctx)
  const total = ctx.qget(
    totals + ' SELECT count(*) totalGroups,coalesce(sum(msgCount),0) totalMessages,coalesce(sum(wordCount),0) totalWords FROM totals',
    ...ctx.args,
  ) || { totalGroups: 0, totalMessages: 0 }
  const activeUsers = Number(ctx.qget(
    'SELECT count(distinct ' + canonicalIdentity() + ') n' + ctx.source + ctx.visible,
    ...ctx.args,
  )?.n) || 0
  const sort = pickEnum(options.sort, ['msgCount', 'activeUsers', 'lastAt', 'name'], 'msgCount')
  const order = String(options.order ?? '').toLowerCase() === 'asc' ? 'asc' : 'desc'
  const page = clampInt(options.page, 1, 100000, 1)
  const pageSize = clampInt(options.pageSize ?? options.limit, 1, 500, 20)
  const offset = (page - 1) * pageSize
  const sortSql = sort === 'lastAt'
    ? 'coalesce(lastAt,0)'
    : sort === 'name'
      ? "coalesce(name,'') COLLATE NOCASE"
      : sort
  const rows = ctx.qall(
    totals +
      `, ranked AS (SELECT *,rank() OVER (ORDER BY msgCount DESC) position,row_number() OVER (ORDER BY ${sortSql} ${order},key) rn FROM totals)` +
      ' SELECT * FROM ranked ORDER BY rn LIMIT ? OFFSET ?',
    ...ctx.args,
    pageSize,
    offset,
  )
  for (const row of rows) {
    delete row.rn
    row.share = roundShare(row.msgCount, total.totalMessages)
  }
  return {
    from: options.from ?? null,
    to: options.to ?? null,
    items: rows,
    total: Number(total.totalGroups) || 0,
    page,
    pageSize,
    summary: {
      groups: Number(total.totalGroups) || 0,
      msgCount: Number(total.totalMessages) || 0,
      wordCount: Number(total.totalWords) || 0,
      activeUsers,
    },
  }
}

function groupMetadata(ctx: any, options: any) {
  const args: any[] = []
  let where = "c.scene='group' AND (c.platform_id=? OR " + canonicalGroup() +
    "=? OR EXISTS (SELECT 1 FROM identity_aliases x WHERE x.platform_id=? AND x.alias=c.platform_id))"
  args.push(String(options.group), String(options.group), String(options.group))
  if (options.account) {
    where += ' AND a.bot_id=?'
    args.push(String(options.account))
  }
  return ctx.qget(
    `SELECT coalesce(${groupKey},c.platform_id) key,max(c.platform_id) platformId,max(c.name) name,
      max(${avatarSql('c.avatar_url')}) avatar,max(a.adapter) platform,max(c.member_count) memberCount,
      max(c.receive_scope) receiveScope,max(c.membership_state) membershipState,max(c.bot_role) botRole,
      max(c.allow_proactive) allowProactive,max(c.id) conversationId,max(c.account_id) accountId
      FROM conversations c JOIN accounts a ON a.id=c.account_id WHERE ${where} GROUP BY 1
      ORDER BY max(c.last_seen_at) DESC LIMIT 1`,
    ...args,
  )
}

function coveragePartial(db: any, accountId: any, conversationId: any, from: any, to: any) {
  if (!accountId || !conversationId) return false
  return !!db.get(
    `SELECT 1 FROM coverage_intervals
      WHERE account_id=? AND (conversation_id IS NULL OR conversation_id=?)
      AND local_day(started_at)<=? AND (ended_at IS NULL OR local_day(ended_at)>=?)
      AND (connection_state<>'online' OR (conversation_id IS NOT NULL AND coalesce(receive_scope,'unknown')<>'all'))
      LIMIT 1`,
    accountId,
    conversationId,
    String(to),
    String(from),
  )
}

/** 单个群聊详情：基础信息、趋势、类型、成员榜和隐藏/离群成员。 */
export function waterGroup(db: any, options: any = {}) {
  if (!options.group) throw Error('Missing group ID')
  const ctx = waterBase(db, options)
  const meta = groupMetadata(ctx, options)
  if (!meta) throw Error('Group not found')
  const summary = waterSummary(ctx)
  const limit = clampInt(options.limit ?? options.top ?? 10, 1, 50, 10)
  const hidden = visibility(db, options.account, options.group, 'visibility', ctx.waterSource, options.identityAliases)
  const history = visibility(db, options.account, options.group, 'history', ctx.waterSource, options.identityAliases)
  return {
    from: options.from ?? null,
    to: options.to ?? null,
    group: { ...meta, partial: coveragePartial(db, meta.accountId, meta.conversationId, options.from, options.to) },
    summary,
    series: waterSeries(ctx, waterGranularity(options.granularity)),
    segments: waterSegments(ctx, summary.msgCount),
    topMembers: topUsers(ctx, limit, summary.msgCount),
    hidden: { count: Number(hidden.stats?.active) || 0, messages: Number(hidden.stats?.hiddenMessages) || 0, rows: hidden.rows || [] },
    history: { count: Number(history.stats?.active) || 0, messages: Number(history.stats?.hiddenMessages) || 0, rows: history.rows || [] },
  }
}

const members = ` FROM members b JOIN conversations c ON c.id=b.conversation_id JOIN accounts a ON a.id=c.account_id
 JOIN user_identities u ON u.id=b.identity_id`
function visibility(db: any, account: any, group: any, view: any, waterSource: any = 'water', identityAliases: any = undefined) {
  const past = view === 'history'
  const cte = aliasCte(db, { identityAliases })
  const qget = (q: any, ...v: any[]): any => db.get(withAliasCtes(cte, q), ...v)
  const qall = (q: any, ...v: any[]): any => db.all(withAliasCtes(cte, q), ...v)
  const memberSource = ` FROM members b
 JOIN conversations c ON c.id=b.conversation_id
 JOIN accounts a ON a.id=c.account_id
 JOIN user_identities u ON u.id=b.identity_id`
  const gkey = canonicalGroup()
  const ukey = canonicalIdentity()
  const targetGroup = group
    ? qget(
        `SELECT ${canonicalGroup()} key FROM conversations c JOIN accounts a ON a.id=c.account_id
         WHERE ${account ? 'a.bot_id=? AND ' : ''}c.scene='group' AND c.platform_id=? LIMIT 1`,
        ...(account ? [String(account), String(group)] : [String(group)]),
      )?.key || String(group)
    : undefined
  const filter = " WHERE c.scene='group'" + (targetGroup
    ? ` AND (${canonicalGroup()})=?`
    : account ? ' AND a.bot_id=?' : '')
  const args = targetGroup ? [String(targetGroup)] : account ? [String(account)] : []
  const hiddenFlag = `CASE WHEN b.membership_state='left' OR b.visibility='hidden' THEN 1 ELSE 0 END`
  const hiddenAggregate = `CASE WHEN max(${hiddenFlag})=1 THEN 1 ELSE 0 END`
  const since = `coalesce(max(CASE WHEN b.membership_state='left' THEN b.left_at END),max(b.updated_at))`
  const historyJoin = past ? ` JOIN membership_history h ON h.member_id=b.id` : ''
  const historyFilter = past ? " AND h.current_state='left'" : ''
  const userMatch = (alias: string) =>
    `w.uid IN (SELECT iu.id FROM user_identities iu JOIN accounts ia ON ia.id=iu.account_id
      WHERE ${canonicalIdentity('ic', 'iu')}=${ukey})`
  const hiddenCount = (alias: string) =>
    `(SELECT coalesce(sum(w.n),0) FROM ${waterSource} w JOIN conversations wc ON wc.id=w.conversation_id
      JOIN accounts ${alias} ON ${alias}.id=wc.account_id
      WHERE wc.scene='group' AND ${canonicalGroup('wc')}=${gkey} AND ${userMatch(alias)})`
  const stats = qget(
    `SELECT count(*) active,coalesce(sum(hidden_count),0) hiddenMessages FROM (
      SELECT ${hiddenCount('a')} hidden_count,${hiddenAggregate} is_hidden
      ${memberSource}${historyJoin}${filter}${historyFilter}
      GROUP BY ${ukey},${gkey}
    ) WHERE is_hidden=1`,
    ...args,
  )
  const rows = qall(
    `SELECT min(c.name) name,min(c.platform_id) targetId,min(u.platform_id) userId,
      min(coalesce(b.card,u.nickname)) nickname,${hiddenCount('a')} hiddenCount,
      ${past ? "max(h.reason) reason,max(h.effective_at) sinceMs" : `'membership.remove' reason,${since} sinceMs`}
      ${memberSource}${historyJoin}${filter}${historyFilter}
      GROUP BY ${ukey},${gkey}
      HAVING ${past ? '1=1' : hiddenAggregate + '=1'}
      ORDER BY sinceMs DESC LIMIT 200`,
    ...args,
  )
  return { rows, stats }
}
export function waterAdmin(db: any, { account, group, user, profiles, identityAliases }: any) {
  if (!group || (!user && !profiles)) throw Error('Missing water member scope')
  let changed = 0
  const cte = aliasCte(db, { identityAliases })
  const adminGroup = canonicalGroup()
  for (const x of profiles || [{ user }]) {
    const row = db.get(withAliasCtes(cte,
      'SELECT b.*' +
        members +
        " WHERE " + (account ? "a.bot_id=? AND " : "") + "c.scene='group' AND (" + adminGroup + "=? OR c.platform_id=? OR EXISTS (SELECT 1 FROM identity_aliases x WHERE x.platform_id=? AND x.alias=c.platform_id)) AND u.platform_id=?" +
        (profiles ? '' : ' AND ' + hidden)
    ),
      ...(account ? [String(account)] : []),
      String(group),
      String(group),
      String(group),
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

/**
 * 只对正式绑定群做历史跨适配器去重：同一正式群、同一发送者、同一内容和
 * 10 秒内出现 ICQQ/QQBot 两份时，保留 ICQQ，标记另一份 duplicate_of。
 * 未绑定群不会产生相同的 canonical group，因此不会被合并。
 */
export function dedupeMessages(db: any, identityAliases: any = []) {
  if (isReadOnly(db)) return 0
  const cte = aliasCte(db, { identityAliases })
  const rows = db.all(withAliasCtes(cte, `
    SELECT m.id,m.received_at,m.event_at,m.sender_name_snapshot,m.sender_card_snapshot,
      m.plain_text,m.content,m.primary_type,a.adapter,
      ${canonicalGroup()} group_key,
      ${canonicalIdentity()} user_key
    FROM messages m
    JOIN conversations c ON c.id=m.conversation_id
    JOIN accounts a ON a.id=m.account_id
    LEFT JOIN user_identities u ON u.id=m.sender_identity_id
    WHERE c.scene='group' AND m.direction='in' AND m.duplicate_of IS NULL
      AND coalesce(m.processing_state,'recorded') NOT IN ('pending','unverified','blacklist')
    ORDER BY m.id
  `))
  const groups = new Map<string, any[]>()
  for (const row of rows) {
    const group = String(row.group_key ?? '')
    if (!/^[1-9]\d{4,11}$/.test(group)) continue
    const sender = String(row.sender_card_snapshot || row.sender_name_snapshot || row.user_key || '').trim()
    if (!sender) continue
    const content = String(row.plain_text ?? row.content ?? '').trim()
    const type = String(row.primary_type ?? '')
    if (!content && !type) continue
    const key = [group, sender, type, content].join('\0')
    const list = groups.get(key) || []
    list.push({ ...row, at: Number(row.received_at || row.event_at || 0), adapter: String(row.adapter || '').toLowerCase() })
    groups.set(key, list)
  }
  let changed = 0
  for (const list of groups.values()) {
    const icqq = list.filter(row => row.adapter === 'icqq')
    if (!icqq.length) continue
    for (const row of list) {
      if (row.adapter === 'icqq') continue
      const match = icqq
        .filter(item => Math.abs(item.at - row.at) <= 10000)
        .sort((a, b) => Math.abs(a.at - row.at) - Math.abs(b.at - row.at))[0]
      if (!match) continue
      db.run('UPDATE messages SET duplicate_of=? WHERE id=? AND duplicate_of IS NULL', match.id, row.id)
      changed++
    }
  }
  return changed
}
