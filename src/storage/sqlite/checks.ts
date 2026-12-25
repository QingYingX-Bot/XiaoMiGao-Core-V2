import { hash, parseEvent } from '../../statistics/parser.js'
import { existsSync, readFileSync, lstatSync } from 'node:fs'
import path from 'node:path'

export const sums =
  'text_chars content_weight image_count gif_count emoji_count face_count voice_count voice_duration_ms video_count file_count link_count card_count mention_count reply_count forward_count'.split(
    ' ',
  )
export const predicate = (p: any) =>
  [
    '((' +
      "m.direction='in' AND m.sender_kind IN ('human'" +
      (p.include_bots ? ",'bot'" : '') +
      '))' +
      (p.include_self ? " OR m.direction='out'" : '') +
      ')',
    "coalesce(m.processing_state,'recorded') NOT IN ('pending','unverified')",
    p.include_commands ? '1' : 'f.is_command=0',
    p.include_recalled ? '1' : 'm.recalled_at IS NULL',
    p.include_blacklisted ? '1' : "m.processing_state<>'blacklist'",
  ].join(' AND ')

export function repairActivity(this: any, g: any, account: any, day: any) {
  this.run(
    `UPDATE account_daily SET (active_users,active_groups)=(
 SELECT count(distinct d.sender_identity_id),count(distinct CASE WHEN c.scene='group' THEN c.id END)
 FROM member_daily d JOIN conversations c ON c.id=d.conversation_id
 WHERE d.generation_id=? AND c.account_id=? AND d.day=?)
 WHERE generation_id=? AND account_id=? AND day=?`,
    g,
    account,
    day,
    g,
    account,
    day,
  )
}

export function checkTotals(this: any, g: any, policy: any, building: any = false) {
  const day = building ? 'build_day' : 'local_day'
  const hour = building ? 'build_hour' : 'local_hour'
  const diff = (table: any, cols: any, query: any) =>
    this.get(
      `WITH expected AS (${query}), actual AS
 (SELECT ${cols} FROM ${table} WHERE generation_id=?)
 SELECT EXISTS(SELECT * FROM expected EXCEPT SELECT * FROM actual)
 OR EXISTS(SELECT * FROM actual EXCEPT SELECT * FROM expected) bad`,
      g,
    ).bad
  const base = `from messages m JOIN message_features f ON f.message_id=m.id AND f.parser_version=m.parser_version`
  const member = diff(
    'member_daily',
    'day,conversation_id,sender_identity_id,sender_kind,message_count,command_count,' + sums,
    `SELECT ${day}(m.event_at),m.conversation_id,m.sender_identity_id,m.sender_kind,count(*),sum(f.is_command),${sums.map((k) => 'sum(f.' + k + ')')} ${base}
 WHERE m.sender_identity_id IS NOT NULL AND ${predicate(policy)} GROUP BY 1,2,3,4`,
  )
  const fields = ['text_chars', 'image_count', 'voice_count', 'video_count', 'is_command']
  const conversation = diff(
    'conversation_daily',
    'day,conversation_id,received_count,sent_count,human_count,bot_count,text_chars,image_count,voice_count,video_count,command_count,active_users',
    `SELECT ${day}(m.event_at),m.conversation_id,sum(direction='in'),sum(direction='out'),sum(sender_kind='human'),sum(sender_kind='bot'),${fields.map((k) => 'sum(f.' + k + ')')},count(distinct CASE WHEN ${predicate(policy)} THEN m.sender_identity_id END) ${base} GROUP BY 1,2`,
  )
  const dimensions = diff(
    'dimension_daily',
    'day,account_id,conversation_id,subject_key,dimension,dimension_value,metric,value',
    ['hour', 'message_type']
      .map(
        (k) =>
          `select ${day}(event_at),account_id,conversation_id,direction,'${k}',${k === 'hour' ? hour + '(event_at)' : 'primary_type'},'count',count(*) from messages group by 1,2,3,4,6`,
      )
      .join(' UNION ALL '),
  )
  const counters = ['group', 'private', 'guild'].flatMap((scene) =>
    ['received', 'sent'].map((t) => [
      scene + '_' + t,
      "c.scene LIKE '" + scene + "%' AND m.direction='" + (t === 'sent' ? 'out' : 'in') + "'",
    ]),
  )
  const account = diff(
    'account_daily',
    [
      ...counters.map(([k]) => 'coalesce(' + k + ',0)'),
      'coalesce(active_users,0)',
      'coalesce(active_groups,0)',
      'day',
      'account_id',
    ].join(','),
    `SELECT ${counters.map(([, condition]) => 'sum(' + condition + ')')},count(distinct CASE WHEN ${predicate(policy)} THEN m.sender_identity_id END),count(distinct CASE WHEN c.scene='group' AND m.sender_identity_id IS NOT NULL AND ${predicate(policy)} THEN c.id END),${day}(m.event_at),m.account_id ${base} join conversations c on c.id=m.conversation_id group by 9,10
 UNION ALL SELECT 0,0,0,0,0,0,0,0,a.day,a.account_id FROM account_daily a WHERE generation_id=${Number(g)} AND (a.account_id,a.day) NOT IN (SELECT account_id,${day}(event_at) FROM messages GROUP BY 1,2)`,
  )
  const delivery = this.get(
    "SELECT count(*) n FROM message_deliveries d LEFT JOIN messages m ON m.id=d.message_id WHERE (status='sent' AND (m.id IS NULL OR m.direction<>'out' OR m.conversation_id<>d.conversation_id)) OR (status<>'sent' AND m.id IS NOT NULL)",
  ).n
  const dispatch = this.get(
    `WITH facts(account_id,day,unknown,failed,dupes,handled,ignored,filtered,reply,proactive,scheduled) AS (
 SELECT account_id,${day}(attempted_at),status='unknown',status IN ('failed','rejected'),0,0,0,0,0,0,0 FROM message_deliveries
 UNION ALL SELECT account_id,${day}(received_at),0,0,1,0,0,0,0,0,0 FROM message_receipts WHERE duplicate=1
 UNION ALL SELECT account_id,day,0,0,n,0,0,0,0,0,0 FROM legacy_duplicates
 UNION ALL SELECT m.account_id,${day}(m.event_at),0,0,0,p.result='handled',p.result='ignored' AND p.filter_reason IS NULL,p.filter_reason IS NOT NULL,0,0,0 FROM message_processing p JOIN messages m ON m.id=p.message_id
 UNION ALL SELECT account_id,${day}(event_at),0,0,0,0,0,0,origin='reply',origin='proactive',origin='scheduled' FROM (SELECT account_id,event_at,(SELECT send_origin FROM message_deliveries d WHERE d.message_id=m.id ORDER BY d.id LIMIT 1) origin FROM messages m WHERE direction='out')
 UNION ALL SELECT account_id,day,-coalesce(unknown_results,0),-coalesce(failed_attempts,0),-coalesce(duplicate_count,0),-coalesce(handled_count,0),-coalesce(ignored_count,0),-coalesce(filtered_count,0),-coalesce(reply_sent,0),-coalesce(proactive_sent,0),-coalesce(scheduled_sent,0) FROM account_daily WHERE generation_id=?
 ) SELECT count(*) n FROM (SELECT account_id,day FROM facts GROUP BY 1,2 HAVING sum(unknown) OR sum(failed) OR sum(dupes) OR sum(handled) OR sum(ignored) OR sum(filtered) OR sum(reply) OR sum(proactive) OR sum(scheduled))`,
    g,
  ).n
  return { member, conversation, dimensions, account, delivery, dispatch }
}

export function deepCheck(this: any) {
  let invalidPayloads = 0,
    invalidFeatures = 0,
    invalidFiles = 0
  for (const row of this.stmt(
    'SELECT p.payload_json,p.payload_checksum,a.adapter,f.* FROM message_payloads p JOIN messages m ON m.id=p.message_id JOIN accounts a ON a.id=m.account_id JOIN message_features f ON f.message_id=m.id AND f.parser_version=m.parser_version',
  ).iterate()) {
    if (!row.payload_json || hash(row.payload_json) !== row.payload_checksum) {
      invalidPayloads++
      continue
    }
    try {
      const event = this.parseStored(JSON.parse(row.payload_json), row.adapter)
      const { f } = parseEvent(event, row.parser_version)
      if (Object.keys(f).some((k) => Number(row[k]) !== Number(f[k]))) invalidFeatures++
    } catch {
      invalidPayloads++
    }
  }
  for (const row of this.stmt(
    "select distinct local_path,file_checksum from message_attachments where media_status='saved'",
  ).iterate()) {
    try {
      const file = path.join(this.dir, row.local_path)
      if (
        !/^media\/[0-9a-f]{64}$/.test(row.local_path) ||
        !existsSync(file) ||
        !lstatSync(file).isFile() ||
        lstatSync(path.dirname(file)).isSymbolicLink() ||
        hash(readFileSync(file)) !== row.file_checksum
      )
        invalidFiles++
    } catch {
      invalidFiles++
    }
  }
  return { invalidPayloads, invalidFeatures, invalidFiles }
}
