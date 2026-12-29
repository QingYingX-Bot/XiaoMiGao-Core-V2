import { eventTime as time } from '../../statistics/start.js'
import { DatabaseSync, backup } from './node-sqlite.js'
import { mkdirSync, chmodSync, lstatSync, readdirSync, statfsSync, unlinkSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { migrate } from './migrations.js'
import { randomUUID } from 'node:crypto'
import {
  classicLength,
  parseEvent,
  hash,
  parserVersion,
} from '../../statistics/parser.js'
import { aggregates } from './rollup.js'

const val = (x: any) => (x == null ? null : typeof x === 'boolean' ? +x : x)
const json = (x: any) => JSON.stringify(x ?? null)
const PLACEHOLDER_AVATAR = /^https?:\/\/thirdqq\.qlogo\.cn\/bqqthird\/?$/i
const usableAvatar = (value: any) => {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > 2048 || /[\u0000-\u001f\u007f]/.test(text)) return undefined
  return PLACEHOLDER_AVATAR.test(text) ? undefined : text
}
export interface Database { [key: string]: any }
export class Database {
  constructor(dir: any, cfg: any, readonly: any = false, parsers: any = {}, liveReader = false) {
    if (liveReader && !readonly) throw Error('Report connection must be read-only')
    this.cfg = cfg
    this.dir = dir
    this.parsers = parsers
    this.file = path.join(dir, 'statistics.sqlite')
    for (const p of [path.dirname(dir), dir, this.file, this.file + '-wal', this.file + '-shm'])
      if (lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink())
        throw Error('Statistics path cannot be a symlink')
    if (!readonly) mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (
      readonly && !liveReader &&
      ['-wal', '-journal'].some((x) => lstatSync(this.file + x, { throwIfNoEntry: false })?.size)
    )
      throw Error('存在未合并日志，请在安全停机后检查副本')
    this.sql = new DatabaseSync(readonly && !liveReader ? pathToFileURL(this.file).href + '?immutable=1' : this.file, {
      readOnly: readonly,
    })
    if (!readonly) chmodSync(this.file, 0o600)
    this.stmts = new Map()
    this.sql.function('classic_length', classicLength)
    this.sql.function('build_day', (t: any) => this.buildFmt.format(t))
    this.sql.function('local_hour', (t: any) => this.hour.format(t))
    this.sql.function('build_hour', (t: any) => this.buildHour.format(t))
    this.sql.function('local_day', (t: any) => this.day(t))
    this.sql.exec(
      'PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=' +
        Number(cfg.database.busy_timeout_ms),
    )
    if (readonly) {
      this.sql.exec('PRAGMA query_only=ON')
      migrate(this, true)
      this.reload()
      return
    }
    const version = this.get('pragma user_version').user_version
    if (version === 1 || version === 2) {
      const backups = path.join(dir, 'backups')
      if (lstatSync(backups, { throwIfNoEntry: false })?.isSymbolicLink())
        throw Error('Invalid backup directory')
      mkdirSync(backups, { recursive: true, mode: 0o700 })
      const copy = path.join(backups, (version === 1 ? 'before-v2-' : 'before-v3-') + randomUUID() + '.sqlite')
      this.run('VACUUM INTO ?', copy)
      chmodSync(copy, 0o600)
      const source = new DatabaseSync(copy, { readOnly: true })
      try {
        if ((source.prepare('pragma quick_check').get() as any)?.quick_check !== 'ok')
          throw Error('Pre-migration backup failed')
      } finally {
        source.close()
      }
    }
    this.sql.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
    try {
      this.tx(() => migrate(this, false))
    } catch (error) {
      this.sql.close()
      throw error
    }
    this.sql.exec(
      "UPDATE stat_generations SET status='interrupted' WHERE status='building'; UPDATE rebuild_jobs SET status='interrupted' WHERE status='building'",
    )
    this.reload()
  }
  reload() {
    this.active = this.get(
      "select g.id,p.rules_json,p.timezone from stat_generations g join stat_policies p on p.id=g.policy_id where g.status='active'",
    )
    this.rules = JSON.parse(this.active.rules_json)
    this.hasLegacyWeights = !!this.get('SELECT 1 FROM messages WHERE parser_version=1 LIMIT 1')
    this.hour = new Intl.DateTimeFormat('en-GB', {
      timeZone: this.active.timezone,
      hour: '2-digit',
      hourCycle: 'h23',
    })
    this.fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: this.active.timezone })
  }
  logCountFailures = 0
  day(t = Date.now()) {
    return this.fmt.format(t)
  }
  stmt(q: any) {
    if (!this.stmts.has(q)) {
      if (this.stmts.size >= 300) this.stmts.clear()
      this.stmts.set(q, this.sql.prepare(q))
    }
    return this.stmts.get(q)
  }
  get(q: any, ...v: any[]) {
    return this.stmt(q).get(...v.map(val))
  }
  all(q: any, ...v: any[]) {
    return this.stmt(q).all(...v.map(val))
  }
  run(q: any, ...v: any[]) {
    return this.stmt(q).run(...v.map(val))
  }
  tx(work: any) {
    this.sql.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.sql.exec('COMMIT')
      return result
    } catch (e) {
      this.sql.exec('ROLLBACK')
      throw e
    }
  }
  add(table: any, data: any) {
    const row = { ...data, created_at: Date.now(), updated_at: Date.now() }
    return this.run(
      'INSERT INTO ' + table + ' (' + Object.keys(row) + ') VALUES (' + Object.keys(row).map(() => '?') + ')',
      ...Object.values(row),
    ).lastInsertRowid
  }
  patch(table: any, id: any, data: any) {
    const row = { ...data, updated_at: Date.now() }
    this.run(
      'UPDATE ' + table + ' SET ' + Object.keys(row).map((k) => k + '=?') + ' WHERE id=?',
      ...Object.values(row),
      id,
    )
  }
  entity(table: any, keys: any, fields: any, at: any, source: any = 'unknown') {
    const old = this.get(
      'SELECT * FROM ' +
        table +
        ' WHERE ' +
        Object.keys(keys)
          .map((k) => k + '=?')
          .join(' AND '),
      ...Object.values(keys),
    )
    const edit = Object.fromEntries(
      Object.entries(fields).filter(([k, v]) => v != null && v !== '' && val(v) !== old?.[k]),
    )
    if (!old) return this.add(table, { ...keys, ...edit, first_seen_at: at, last_seen_at: at })
    if (at < old.last_seen_at) return old.id
    const changed = Object.keys(edit).filter((k) => !k.endsWith('_at'))
    if (changed.length)
      this.add('profile_history', {
        entity_type: table,
        entity_id: old.id,
        source: String(source || 'unknown'),
        previous_json: json(Object.fromEntries(changed.map((k) => [k, old[k]]))),
        current_json: json(edit),
        changed_fields_json: json(changed),
        effective_at: at,
        recorded_at: Date.now(),
      })
    this.patch(table, old.id, { ...edit, last_seen_at: at })
    return old.id
  }
  parseStored(payload: any, source: any) {
    if (payload?.normalized) return payload
    const parser = this.parsers?.[String(source || '')]
    if (parser?.parsePayload) return parser.parsePayload(payload)
    throw Error('Missing statistics parser for source: ' + source)
  }
  identity(account: any, conv: any, a: any, at: any, source: any = 'unknown') {
    const id = a?.memberId || a?.userId || a?.id
    if (!id) return null
    // Prefer the stable account-level user identity when both member and user
    // ids are present. Group-scoped member ids (QQBot member_openid) are not
    // stable across adapters and must still alias to the numeric QQ id.
    // QQBot exposes a stable user_openid alongside a group-scoped member
    // openid. Prefer the stable account-level identity so cross-adapter
    // aliases can merge the same real user across ICQQ and QQBot.
    const stableUser = a.userId ?? a.memberId ?? a.id
    const key = {
      account_id: account,
      identity_type: a.userId ? 'user' : a.memberId ? 'member' : 'author',
      scope_key: a.userId ? 'account' : a.memberId ? String(conv) : 'account',
      platform_id: String(stableUser),
    }
    const old = this.get(
      'SELECT user_id FROM user_identities WHERE account_id=? AND identity_type=? AND scope_key=? AND platform_id=?',
      ...Object.values(key),
    )
    const nickname = a.nickname || a.username || a.card
    const numeric = /^\d+$/.test(String(a.memberId || a.userId || a.id || '')) ? String(a.memberId || a.userId || a.id) : ''
    const accountAdapter = this.get('SELECT adapter FROM accounts WHERE id=?', account)?.adapter?.toLowerCase()
    const avatar = usableAvatar(a.avatar) ?? (accountAdapter === 'icqq' && numeric ? `https://q1.qlogo.cn/g?b=qq&nk=${numeric}&s=640` : undefined)
    const user =
      old?.user_id ||
      this.add('users', {
        display_name: nickname,
        avatar_url: avatar,
        is_bot: a.isBot,
        first_seen_at: at,
        last_seen_at: at,
      })
    if (old)
      this.run(
        `UPDATE users SET last_seen_at=max(last_seen_at,?),
          display_name=coalesce(?,display_name),
          avatar_url=coalesce(?,avatar_url),
          is_bot=coalesce(?,is_bot)
         WHERE id=? AND last_seen_at<=?`,
        at,
        nickname,
        avatar,
        a.isBot,
        user,
        at,
      )
    return this.entity(
      'user_identities',
      key,
      { user_id: user, union_external_id: a.unionId, nickname, avatar_url: avatar, is_bot: a.isBot },
      at,
      source,
    )
  }
  context(event: any, at: any) {
    const account = event.account || {}
    const meta = event.meta || {}
    const adapter = String(event.source || account.adapter || meta.adapter || 'unknown')
    const app = account.app ?? meta.app ?? event.app ?? ''
    const bot = account.bot ?? meta.bot ?? event.bot ?? ''
    const self = account.self ?? meta.self ?? event.self ?? ''
    const nickname = account.nickname ?? meta.nickname ?? event.nickname
    const acc = this.entity(
      'accounts',
      { adapter, app_id: String(app) },
      { platform: event.platform || adapter, bot_id: String(bot), platform_bot_id: String(self), nickname },
      at,
      adapter,
    )
    const scene = event.scene || event.message?.scene || 'private'
    const target = event.conversation || event.target || event.message?.conversation
    if (!target) return { acc, scene, adapter }
    const profile = event.profile || event.conversationProfile || {}
    const fields = {
      name: profile.name || event.conversationName,
      avatar_url: usableAvatar(profile.avatar || event.conversationAvatar),
      external_id: profile.externalId ?? profile.id ?? String(target),
      union_external_id: profile.unionExternalId ?? profile.unionId,
      parent_id: profile.parentId,
      sub_id: profile.subId,
      description: profile.description,
      category: profile.category,
      tags_json: profile.tags ? json(profile.tags) : undefined,
      member_count: profile.memberCount,
      receive_scope: profile.receiveScope ?? event.receiveScope,
      allow_proactive: profile.allowProactive ?? event.allowProactive,
      bot_role: profile.botRole ?? event.botRole,
      membership_state: profile.membershipState ?? event.membershipState,
      joined_at: profile.joinedAt,
      left_at: profile.leftAt,
    }
    const conv = this.entity(
      'conversations',
      { account_id: acc, scene, platform_id: String(target) },
      fields,
      at,
      adapter,
    )
    return { acc, scene, conv, adapter }
  }
  ingest(e: any) {
    const event = e?.normalized ? e : (e?.event || e)
    const at = e?.at ?? event?.at ?? event?.receivedAt ?? Date.now()
    const out = e?.out === true || event?.out === true
    const { acc, scene, conv, adapter } = this.context(event, at)
    if (!['message'].includes(event.type)) return this.notice(event, acc, conv, at)
    if (!conv) throw Error('Missing conversation identity')
    if (!this.cfg.capture[scene]) return
    const sender = event.sender || {}
    const a = out && !sender.id
      ? { id: 'self', isSelf: true, nickname: event.account?.nickname || event.meta?.nickname }
      : { ...sender }
    a.nickname ??= a.username
    a.card ??= a.memberNickname
    const numericSender = /^\d+$/.test(String(a.memberId || a.userId || a.id || '')) ? String(a.memberId || a.userId || a.id) : ''
    const avatar = usableAvatar(a.avatar) ?? (adapter.toLowerCase() === 'icqq' && numericSender ? `https://q1.qlogo.cn/g?b=qq&nk=${numericSender}&s=640` : undefined)
    const idx = event.message?.index ?? event.index
    const mid = event.message?.id ?? event.id
    const request = event.request || randomUUID()
    const dedupe = hash(
      json([
        conv,
        out ? 'out' : 'in',
        mid
          ? ['message', mid]
          : event.id
            ? ['event', event.id]
            : idx != null
              ? ['index', String(idx)]
              : ['request', request],
      ]),
    )
    const replay = !out && this.get('SELECT message_id FROM message_receipts WHERE request_id=?', request)
    if (replay) return { id: replay.message_id, duplicate: true }
    const old = mid
      ? this.get(
          'SELECT id FROM messages WHERE conversation_id=? AND direction=? AND platform_message_id=?',
          conv,
          out ? 'out' : 'in',
          String(mid),
        )
      : this.get('SELECT id FROM messages WHERE dedupe_key=?', dedupe)
    const receipt = (id: any, duplicate: any) =>
      !out &&
      this.add('message_receipts', {
        request_id: request,
        message_id: id,
        account_id: acc,
        event_id: event.id,
        received_at: at,
        duplicate: +duplicate,
        outcome: duplicate ? 'duplicate' : 'recorded',
      })
    if (old) {
      receipt(old.id, true)
      if (!out)
        this.increase(
          'account_daily',
          { generation_id: this.active.id, day: this.day(at), account_id: acc },
          { duplicate_count: 1 },
        )
      return { id: old.id, duplicate: true }
    }
    const senderId = this.identity(acc, conv, a, at, adapter)
    const kind = out || a.isSelf ? 'self' : a.isBot ? 'bot' : senderId ? 'human' : 'unknown'
    const t = time(event.timestamp ?? event.message?.timestamp, at)
    const memberId = a.memberId || a.id
    const member =
      scene === 'group' && senderId && !out
        ? this.entity(
            'members',
            { conversation_id: conv, identity_id: senderId },
            {
              member_external_id: memberId,
              nickname: a.nickname,
              card: a.card,
              role: a.role,
              avatar_url: avatar,
              is_bot: a.isBot,
              membership_state: 'present',
              last_message_at: t,
            },
            at,
            adapter,
          )
        : null
    if (member && memberId)
      this.run(
        'UPDATE message_mentions SET target_identity_id=? WHERE target_identity_id IS NULL AND target_platform_id=? AND EXISTS (SELECT 1 FROM messages WHERE id=message_mentions.message_id AND conversation_id=?)',
        senderId,
        memberId,
        conv,
      )
    if (member)
      this.run(
        'UPDATE members SET first_message_at=min(coalesce(first_message_at,?),?) WHERE id=?',
        t,
        t,
        member,
      )
    if (senderId)
      this.run(
        'UPDATE users SET first_message_at=min(coalesce(first_message_at,?),?), last_message_at=max(coalesce(last_message_at,0),?) WHERE id=(SELECT user_id FROM user_identities WHERE id=?)',
        t,
        t,
        t,
        senderId,
      )
    this.run(
      'UPDATE conversations SET last_message_at=max(coalesce(last_message_at,0),?),peer_identity_id=coalesce(peer_identity_id,?) WHERE id=?',
      t,
      scene === 'private' && !out ? senderId : null,
      conv,
    )
    const m = {
      account_id: acc,
      conversation_id: conv,
      sender_identity_id: senderId,
      member_id: member,
      direction: out ? 'out' : 'in',
      sender_kind: kind,
      event_type: event.eventType || event.type,
      platform_message_id: mid,
      platform_event_id: event.id,
      platform_sequence: event.sequence,
      msg_idx: idx == null ? null : String(idx),
      msg_seq: event.message?.sequence ?? event.sequence,
      dedupe_key: dedupe,
      platform_message_type: event.message?.type ?? event.messageType,
      content: event.message?.content ?? event.content,
      scene_source: event.message?.sceneSource,
      scene_ext_json: json(event.message?.sceneExt),
      is_mention_bot: event.message?.mentionBot === true,
      sender_name_snapshot: a.nickname || a.username,
      sender_card_snapshot: a.card,
      sender_role_snapshot: a.role,
      conversation_name_snapshot:
        event.conversationName || this.get('select name from conversations where id=?', conv)?.name,
      event_at: t,
      received_at: at,
      stored_at: Date.now(),
      edited_at: event.message?.editedAt ? time(event.message.editedAt, at) : null,
      message_state: out ? 'sent' : 'received',
      processing_state: !out && event.requireDispatch ? 'pending' : 'recorded',
    }
    const id = this.add('messages', m)
    receipt(id, false)
    const original = event.raw ?? event
    const payload = json(original)
    const rawFormat = event.raw?.raw_format
      || (event.raw
        ? String(event.source || '').toLowerCase() === 'qqbot'
          ? 'qqbot.raw'
          : String(event.source || '').toLowerCase() === 'icqq'
            ? 'icqq.raw'
            : 'json'
        : 'json')
    const rawVersion = event.raw?.raw_version || (event.raw ? 2 : 1)
    this.add('message_payloads', {
      message_id: id,
      payload_json: payload,
      payload_format: rawFormat,
      payload_version: rawVersion,
      payload_size: Buffer.byteLength(payload),
      payload_checksum: hash(payload),
      redacted_fields_json: json(event.redacted),
      sdk_version: event.meta?.sdk ?? event.sdk,
      adapter_version: event.meta?.adapter ?? event.adapter,
      captured_at: at,
    })
    const f = this.indexParts(id, event, conv, at)
    this.roll({ ...m, id, scene, ...f, send_origin: event.origin }, this.active.id, this.rules, this.day(t))
    this.run(
      'INSERT INTO ingest_checkpoints(account_id,source,last_event_id,last_sequence,last_message_id,last_received_at,last_committed_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(account_id,source) DO UPDATE SET last_event_id=excluded.last_event_id,last_sequence=excluded.last_sequence,last_message_id=excluded.last_message_id,last_received_at=excluded.last_received_at,last_committed_at=excluded.last_committed_at',
      acc,
      adapter,
      event.id,
      event.sequence,
      id,
      at,
      Date.now(),
    )
    return { id }
  }
  referenceCandidates(conv: any, id: any, ref: any, idx: any) {
    if (ref == null && idx == null) return []
    return this.all(
      'SELECT id,sender_identity_id FROM messages WHERE conversation_id=? AND id<>? AND ' +
        (ref != null ? 'platform_message_id' : 'msg_idx') +
        '=? LIMIT 2',
      conv,
      id,
      String(ref ?? idx),
    )
  }
  indexParts(id: any, event: any, conv: any, at: any) {
    const { parts, f, primary, plain, unknown } = parseEvent(event)
    this.patch('messages', id, {
      plain_text: plain,
      display_text: plain.slice(0, 120),
      primary_type: primary,
      has_unknown: unknown,
      has_card: !!f.card_count,
      has_attachment: parts.some((part) => part.attachment),
      is_reply: !!f.reply_count,
      is_forward: !!f.forward_count,
      is_mention_all: !!f.mention_all_count,
      parser_version: parserVersion,
    })
    let attachmentIndex = 0
    let mentionIndex = 0
    for (const part of parts) {
      const { parent, target, attachment, data, id: targetId } = part
      const pid = this.add('message_parts', {
        message_id: id,
        parser_version: parserVersion,
        parent_id: parent?.row,
        part_index: part.part_index,
        part_path: part.part_path,
        part_type: part.part_type,
        platform_type: part.platform_type,
        content_role: part.content_role,
        text: part.text,
        raw_markup: part.raw_markup,
        face_id: part.face_id,
        face_type: part.face_type,
        channel_id: part.channel_id,
        author_identity_id: part.author_identity_id,
        source_msg_idx: part.source_msg_idx,
        data_json: json(data),
      })
      part.row = pid
      if (attachment) {
        const a = attachment
        this.add('message_attachments', {
          message_id: id,
          part_id: pid,
          attachment_index: attachmentIndex++,
          attachment_type: part.part_type,
          content_type: a.content_type ?? a.contentType,
          filename: a.filename ?? a.name,
          file_size: a.size,
          width: a.width,
          height: a.height,
          duration_ms: a.duration_ms,
          source_url: a.url ?? a.file,
          voice_wav_url: a.voice_wav_url,
          asr_text: a.asr_refer_text,
          metadata_json: json(a),
          media_status: 'metadata',
        })
      }
      if (target || targetId) {
        const targetData = target || { id: targetId }
        const targetPlatformId = String(targetData.id ?? targetId ?? 'all')
        this.add('message_mentions', {
          target_identity_id: this.get(
            'SELECT identity_id FROM members WHERE conversation_id=? AND member_external_id=?',
            conv,
            targetPlatformId,
          )?.identity_id,
          message_id: id,
          part_id: pid,
          mention_index: mentionIndex++,
          mention_type: part.part_type,
          target_platform_id: targetPlatformId,
          target_name_snapshot: targetData.nickname || targetData.username,
          target_card_snapshot: targetData.card || targetData.memberNickname,
          target_role_snapshot: targetData.role,
          is_bot: targetData.isBot,
          is_self: targetData.isSelf,
          is_everyone: part.part_type === 'mention_all',
          content_role: part.content_role,
        })
      }
    }
    const reply = event.message?.reply || {}
    const ref = event.message?.replyTo ?? reply.id
    const idx = event.message?.replyIndex ?? reply.index
    if (f.reply_count || ref != null || idx != null || f.forward_count) {
      const candidates = this.referenceCandidates(conv, id, ref, idx)
      const match = candidates.length === 1 ? candidates[0] : null
      this.add('message_references', {
        message_id: id,
        target_message_id: match?.id,
        target_identity_id: match?.sender_identity_id,
        reference_type: f.forward_count ? 'forward' : 'quote',
        target_platform_message_id: ref,
        target_msg_idx: idx == null ? null : String(idx),
        snapshot_json: json(event.message?.replySnapshot ?? reply.snapshot ?? null),
        resolution_state: match ? 'resolved' : candidates.length ? 'ambiguous' : 'pending',
        resolved_at: match ? at : null,
      })
    }
    const mid = event.message?.id ?? event.id
    const incomingIndex = event.message?.index ?? event.index
    if (mid || incomingIndex != null) {
      const references = this.all(
        `SELECT r.* FROM message_references r JOIN messages m ON m.id=r.message_id
        WHERE m.conversation_id=? AND m.id<>? AND (r.target_platform_message_id=? OR
        (r.target_platform_message_id IS NULL AND r.target_msg_idx=?))`,
        conv,
        id,
        mid,
        incomingIndex == null ? null : String(incomingIndex),
      )
      for (const row of references) {
        const candidates = this.referenceCandidates(conv, row.message_id, row.target_platform_message_id, row.target_msg_idx)
        const one = candidates.length === 1 ? candidates[0] : null
        this.run(
          'UPDATE message_references SET target_message_id=?,target_identity_id=?,resolution_state=?,resolved_at=? WHERE id=?',
          one?.id,
          one?.sender_identity_id,
          one ? 'resolved' : 'ambiguous',
          one ? at : null,
          row.id,
        )
      }
    }
    this.add('message_features', { message_id: id, parser_version: parserVersion, ...f, calculated_at: Date.now() })
    return f
  }
  notice(event: any, acc: any, conv: any, at: any) {
    const adapter = event.source || 'unknown'
    const profile = event.profile || event.conversationProfile || {}
    const action = event.action || event.noticeType || event.type
    if (event.type === 'profile') {
      if (profile.receiveScope && conv) {
        const previous = this.get('SELECT * FROM coverage_intervals WHERE conversation_id=? AND ended_at IS NULL', conv)
        if (previous?.receive_scope !== profile.receiveScope) {
          if (previous) this.patch('coverage_intervals', previous.id, { ended_at: at })
          this.add('coverage_intervals', {
            account_id: acc,
            conversation_id: conv,
            connection_state: 'online',
            receive_scope: profile.receiveScope,
            source: adapter,
            started_at: at,
            confidence: 'observed',
          })
        }
      }
      if (conv && profile.botMemberId) {
        const current_json = json({ id: profile.botMemberId })
        if (this.get("SELECT current_json FROM profile_history WHERE entity_type='bot_member' AND entity_id=? ORDER BY id DESC LIMIT 1", conv)?.current_json !== current_json)
          this.add('profile_history', { entity_type: 'bot_member', entity_id: conv, current_json, effective_at: at, source: adapter })
      }
      if (conv)
        this.patch('conversations', conv, {
          profile_updated_at: at,
          ...(profile.ownerId !== undefined
            ? { owner_identity_id: profile.ownerId ? this.identity(acc, conv, { memberId: profile.ownerId }, at, adapter) : null }
            : {}),
        })
      return
    }
    if (event.type === 'connection') {
      if (conv || event.account?.bot) {
        this.run('UPDATE coverage_intervals SET ended_at=? WHERE account_id=? AND conversation_id IS ? AND ended_at IS NULL', at, acc, conv)
        this.add('coverage_intervals', {
          account_id: acc,
          conversation_id: conv,
          connection_state: event.connectionState || 'online',
          receive_scope: event.receiveScope,
          source: action,
          started_at: at,
          confidence: 'observed',
        })
      }
      return
    }
    if (event.type === 'audit') {
      this.resolveAudit(acc, event.audit || {}, action, at)
      return
    }
    const key = hash(json([acc, action, event.id || event.request]))
    if (this.get('select id from events where dedupe_key=?', key)) return
    const eventRow = this.add('events', {
      account_id: acc,
      conversation_id: conv,
      event_type: action,
      platform_event_id: event.id,
      dedupe_key: key,
      data_json: json(event.data ?? event.raw ?? {}),
      event_at: time(event.timestamp, at),
      received_at: at,
    })
    if (String(action).includes('recall') || event.recalledMessageId) {
      const targetId = event.recalledMessageId || event.message?.id || event.data?.messageId
      const row = this.get('SELECT * FROM messages WHERE account_id=? AND platform_message_id=? AND conversation_id IS ?', acc, targetId, conv)
      if (row) {
        this.patch('messages', row.id, { recalled_at: at, message_state: 'recalled' })
        this.dirty?.add(row.id)
        if (!this.rules.include_recalled) this.repairDay(row)
      }
    }
    const member = event.member || (String(action).includes('member') ? event.sender : null)
    if (conv && member) {
      const identity = this.identity(acc, conv, member, at, adapter)
      const old = this.get('SELECT * FROM members WHERE conversation_id=? AND identity_id=?', conv, identity)
      const state = String(action).includes('remove') ? 'left' : 'present'
      const row = this.entity(
        'members',
        { conversation_id: conv, identity_id: identity },
        {
          membership_state: state,
          member_external_id: member.memberId || member.id,
          role: member.role,
          left_at: state === 'left' ? at : null,
          joined_at: String(action).includes('add') ? at : null,
        },
        at,
        adapter,
      )
      this.add('membership_history', {
        conversation_id: conv,
        member_id: row,
        event_id: eventRow,
        current_state: state,
        previous_state: old?.membership_state,
        current_role: member.role,
        previous_role: old?.role,
        reason: action,
        effective_at: at,
      })
      if (member.isSelf && member.role) this.patch('conversations', conv, { bot_role: member.role })
    }
    if (event.receiveScope || ['connection', 'group.join', 'group.leave'].some(value => String(action).includes(value))) {
      this.run('UPDATE coverage_intervals SET ended_at=? WHERE account_id=? AND conversation_id IS ? AND ended_at IS NULL', at, acc, conv)
      this.add('coverage_intervals', {
        account_id: acc,
        conversation_id: conv,
        connection_state: String(action).includes('leave') ? 'offline' : 'online',
        receive_scope: event.receiveScope,
        source: action,
        started_at: at,
        confidence: 'observed',
      })
    }
  }
  async backup({ automatic = false } = {}) {
    const dir = path.join(this.dir, 'backups')
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('Invalid backup directory')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (automatic) {
      const fs = statfsSync(dir)
      const needed = this.get('PRAGMA page_count').page_count * this.get('PRAGMA page_size').page_size
      if (fs.bavail * fs.bsize < needed + this.cfg.media.min_free_mb * 1048576) throw Error('Low backup space')
    }
    const file = path.join(dir, (automatic ? 'auto-' : '') + Date.now() + '-' + randomUUID() + '.sqlite')
    await backup(this.sql, file)
    chmodSync(file, 0o600)
    const probe = new DatabaseSync(pathToFileURL(file).href + '?immutable=1', { readOnly: true })
    try {
      if (
        (probe.prepare('pragma quick_check').get() as any)?.quick_check !== 'ok' ||
        probe.prepare('pragma foreign_key_check').get()
      )
        throw Error('Backup validation failed')
    } finally {
      probe.close()
    }
    if (automatic) {
      const copies = readdirSync(dir).filter(name => /^auto-\d{13}-[a-f0-9-]{36}\.sqlite$/.test(name)).sort()
      for (const name of copies.slice(0,-3)) {
        const old = path.join(dir,name)
        if (old !== file && lstatSync(old).isFile()) unlinkSync(old)
      }
    }
    return file
  }
  close() {
    this.sql.close()
  }
}
Object.assign(Database.prototype, aggregates)
