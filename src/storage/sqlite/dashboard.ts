// One read snapshot for all accounts. Aggregate before transferring to the
// main thread. Never attribute historical untagged renders to a guessed bot.
export function dashboard(this: any) {
  const now = Date.now(), today = this.day(now)
  const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10)
  const periods = [today, yesterday, 'total']
  const rows = () => periods.map((day) => ({ day, received: 0, sent: 0, commands: 0, renders: 0 }))
  const all = rows()
  const accounts = this.all("SELECT id, bot_id bot, nickname, avatar_url avatar, adapter FROM accounts WHERE bot_id NOT IN ('mock','stdin')")
  const byId = new Map<number, any>()
  const byBot = new Map<string, any>()
  for (const a of accounts) {
    a.periods = rows()
    byId.set(a.id, a)
    if (byBot.has(a.bot)) {
      const previous = byBot.get(a.bot)
      if (previous) previous.ambiguous = true
      a.ambiguous = true
      byBot.set(a.bot, null)
    } else byBot.set(a.bot, a)
  }
  function add(a: any, day: string, key: keyof typeof all[number], n: number) {
    for (const i of day === today ? [0, 2] : day === yesterday ? [1, 2] : [2]) {
      all[i][key] += n
      if (a) a.periods[i][key] += n
    }
  }
  for (const r of this.all(`SELECT account_id,day,
    coalesce(group_received,0)+coalesce(private_received,0)+coalesce(guild_received,0) received,
    coalesce(group_sent,0)+coalesce(private_sent,0)+coalesce(guild_sent,0) sent
    FROM account_daily WHERE generation_id=? AND day<=?`, this.active.id, today)) {
    const a = byId.get(r.account_id)
    if (!a) continue
    add(a, r.day, 'received', r.received)
    add(a, r.day, 'sent', r.sent)
  }
  const hour = 3600000, first = Math.floor(now / hour) - 23
  const trend = Array.from({ length: 24 }, (_, i) => ({ at: (first + i) * hour, received: 0, sent: 0, commands: 0 }))
  for (const r of this.all(`SELECT cast(m.event_at/3600000 AS INTEGER) h, m.direction, count(*) n
    FROM messages m
    WHERE m.account_id IN (SELECT id FROM accounts WHERE bot_id NOT IN ('mock','stdin'))
      AND m.event_at BETWEEN ? AND ?
    GROUP BY h,m.direction`, first * hour, now)) trend[r.h-first][r.direction === 'in' ? 'received' : 'sent'] += r.n
  for (const r of this.all(`SELECT account_id, CASE WHEN event_at>=? THEN local_day(event_at) END d,
    CASE WHEN event_at BETWEEN ? AND ? THEN cast(event_at/3600000 AS INTEGER) END h,
    count(DISTINCT m.id) n FROM message_processing p JOIN messages m ON m.id=p.message_id
    WHERE p.result='handled' AND (p.command_text<>'' OR p.plugin_name IS NOT NULL) AND m.event_at >= ?
      AND m.account_id IN (SELECT id FROM accounts WHERE bot_id NOT IN ('mock','stdin'))
    GROUP BY account_id,d,h`,
    Date.parse(yesterday + 'T00:00:00Z') - 86400000, first * hour, now, Date.parse(yesterday + 'T00:00:00Z') - 86400000)) {
    const a = byId.get(r.account_id)
    if (!a) continue
    add(a, r.d, 'commands', r.n)
    if (r.h != null) trend[r.h-first].commands += r.n
  }
  for (const r of this.all(`SELECT bot_id,CASE WHEN day>=? THEN day END d,count(*) n
    FROM render_events WHERE is_probe=0 AND coalesce(bot_id,'') NOT IN ('mock','stdin') AND day BETWEEN ? AND ?
    GROUP BY bot_id,d`, yesterday, yesterday, today)) add(byBot.get(r.bot_id), r.d, 'renders', r.n)
  const render = this.get(`SELECT count(*) n,sum(ok) ok,sum(cache_hit) hits,avg(duration_ms) ms
    FROM render_events WHERE day=? AND is_probe=0 AND coalesce(bot_id,'') NOT IN ('mock','stdin')`, today)
  return { today, yesterday, accounts, all, trend, render }
}
