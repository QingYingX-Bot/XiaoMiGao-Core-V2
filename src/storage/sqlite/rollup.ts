import { dashboard } from './dashboard.js'
import { readCommandCounts, readGroupCounts } from './log-counts.js'
import { repairAvatars, waterType, waterOverview as waterOverviewQuery, waterMembers as waterMembersQuery, waterMember as waterMemberQuery, waterGroups as waterGroupsQuery, waterGroup as waterGroupQuery, waterScope as waterScopeQuery, waterVisibility as waterVisibilityQuery } from './water.js'
import { period, parserVersion, hash, parseEvent } from '../../statistics/parser.js'
import { statfsSync, lstatSync } from 'node:fs'
import { checkTotals, deepCheck, sums, predicate, repairActivity } from './checks.js'
const pick = (obj: any, fields: any) => Object.fromEntries(fields.map((k: any) => [k, obj[k] || 0]))
const avatarSql = (col: any) =>
  `CASE WHEN ${col} IS NULL OR ${col}='' THEN NULL ELSE ${col} END`
// Parser v1 counted graphemes and omitted reply segments. Only project the delta,
// so existing archives retain their original checksums, features and daily rows.
const legacyDelta = 'classic_length(m.plain_text)-f.visible_chars+f.reply_count'
export const aggregates: Record<string, any> = {
  waterOverview(options: any) { return waterOverviewQuery(this, options) },
  waterMembers(options: any) { return waterMembersQuery(this, options) },
  waterMember(options: any) { return waterMemberQuery(this, options) },
  waterGroups(options: any) { return waterGroupsQuery(this, options) },
  waterGroup(options: any) { return waterGroupQuery(this, options) },
  waterScope(options: any) { return waterScopeQuery(this, options) },
  waterVisibility(options: any) { return waterVisibilityQuery(this, options) },
  checkTotals,
  repairActivity,
  deepCheck,
  newGeneration(status: any) {
    const now = Date.now()
    const policy_id = this.add('stat_policies', {
      name: 'water',
      version: now,
      parser_version: parserVersion,
      timezone: this.cfg.timezone,
      rules_json: JSON.stringify(this.cfg.policy),
      activated_at: now,
    })
    return this.add('stat_generations', {
      policy_id,
      parser_version: parserVersion,
      status,
      started_at: now,
      activated_at: status === 'active' ? now : null,
    })
  },
  increase(table: any, key: any, data: any, at: any) {
    if (at) data = { ...data, first_message_at: at, last_message_at: at }
    const row = { ...key, ...data }
    const update = Object.keys(data).map(
      (k) =>
        k +
        '=' +
        (k === 'first_message_at'
          ? 'min(first_message_at,excluded.first_message_at)'
          : k === 'last_message_at'
            ? 'max(last_message_at,excluded.last_message_at)'
            : 'coalesce(' + k + ',0)+excluded.' + k),
    )
    this.run(
      'INSERT INTO ' +
        table +
        '(' +
        Object.keys(row) +
        ') VALUES(' +
        Object.keys(row).map(() => '?') +
        ') ON CONFLICT(' +
        Object.keys(key) +
        ') DO UPDATE SET ' +
        update,
      ...Object.values(row),
    )
  },
  roll(m: any, generation_id: any, p: any, day: any, memberOnly: any = false) {
    const { account_id, conversation_id, sender_identity_id, sender_kind, scene, event_at } = m
    const out = m.direction === 'out'
    const sceneKey = scene.startsWith('guild') || scene === 'channel' ? 'guild' : scene
    const base = { generation_id, day },
      c = { ...base, conversation_id },
      a = { ...base, account_id }
    if (!memberOnly)
      this.increase('account_daily', a, {
        [sceneKey + (out ? '_sent' : '_received')]: 1,
        ...(out
          ? {
              reply_sent: +(m.send_origin === 'reply'),
              scheduled_sent: +(m.send_origin === 'scheduled'),
              proactive_sent: +(m.send_origin === 'proactive'),
            }
          : {}),
      })
    const eligible =
      sender_identity_id &&
      !['pending', 'unverified'].includes(m.processing_state) &&
      (out ? p.include_self : sender_kind === 'human' || (p.include_bots && sender_kind === 'bot')) &&
      (p.include_commands || !m.is_command) &&
      (p.include_recalled || !m.recalled_at) &&
      (p.include_blacklisted || m.processing_state !== 'blacklist')
    const key = { ...c, sender_identity_id, sender_kind }
    const first =
      eligible &&
      !this.get(
        'SELECT id FROM member_daily WHERE generation_id=? AND day=? AND conversation_id=? AND sender_identity_id=? AND sender_kind=?',
        ...Object.values(key),
      )
    if (memberOnly) {
      if (first) this.increase('conversation_daily', c, { active_users: 1 })
    } else
      this.increase(
        'conversation_daily',
        c,
        {
          received_count: +!out,
          sent_count: +out,
          human_count: +(sender_kind === 'human'),
          bot_count: +(sender_kind === 'bot'),
          active_users: +!!first,
          command_count: m.is_command,
          ...pick(m, ['text_chars', 'image_count', 'voice_count', 'video_count']),
        },
        event_at,
      )
    if (eligible)
      this.increase(
        'member_daily',
        key,
        { message_count: 1, command_count: m.is_command, ...pick(m, sums) },
        event_at,
      )
    if (first) {
      const only = this.get(
        'SELECT 1 FROM member_daily WHERE generation_id=? AND day=? AND sender_identity_id=? AND conversation_id<>? LIMIT 1',
        generation_id,
        day,
        sender_identity_id,
        conversation_id,
      )
      const groupFirst =
        scene === 'group' &&
        this.get(
          'SELECT active_users FROM conversation_daily WHERE generation_id=? AND day=? AND conversation_id=?',
          generation_id,
          day,
          conversation_id,
        )?.active_users === 1
      this.increase('account_daily', a, { active_users: +!only, active_groups: +groupFirst })
    }
    if (memberOnly) return
    const dim = (dimension: any, v: any) =>
      this.increase(
        'dimension_daily',
        {
          ...c,
          account_id,
          subject_key: m.direction,
          dimension,
          dimension_value: String(v),
          metric: 'count',
        },
        { value: 1 },
      )
    dim(
      'message_type',
      m.primary_type || this.get('SELECT primary_type FROM messages WHERE id=?', m.id).primary_type,
    )
    dim('hour', (generation_id === this.active.id ? this.hour : this.buildHour).format(event_at))
  },
  projectPending(m: any, state: any) {
    const id = m.id
    this.dirty?.add(id)
    const f = this.get(
      'SELECT f.*,c.scene FROM message_features f CROSS JOIN conversations c WHERE f.message_id=? AND f.parser_version=? AND c.id=?',
      id,
      m.parser_version,
      m.conversation_id,
    )
    this.roll({ ...m, ...f, processing_state: state }, this.active.id, this.rules, this.day(m.event_at), true)
  },
  admit({ id, debug }: any) {
    const m = this.get("SELECT * FROM messages WHERE id=? AND processing_state='pending'", id)
    if (!m) return
    this.patch('messages', id, { processing_state: 'admitted' })
    this.projectPending(m, 'admitted')
    const out = this.get(
      'SELECT a.bot_id bot,c.platform_id target,c.scene FROM conversations c JOIN accounts a ON a.id=c.account_id WHERE c.id=?',
      m.conversation_id,
    )
    if (debug && out.scene === 'group') out.group = readGroupCounts(this, m)
    if (m.is_reply) {
      const ref = this.get(
        "SELECT * FROM message_references WHERE message_id=? AND resolution_state='resolved' AND reference_type='quote'",
        id,
      )
      if (ref) {
        const candidates = this.referenceCandidates(
          m.conversation_id,
          id,
          ref.target_platform_message_id,
          ref.target_msg_idx,
        )
        if (candidates.length === 1 && candidates[0].id === ref.target_message_id) {
          const text = this.get(
            "SELECT display_text FROM messages WHERE id=? AND recalled_at IS NULL AND processing_state NOT IN ('blacklist','unverified','pending','scope')",
            ref.target_message_id,
          )?.display_text
          if (
            text &&
            !/MIGAO-VERIFY-|#q+bot(?:设置|主人)|password|密码|secret|token|authorization|cookie|bearer|[?&](?:rkey|sign|signature|auth_key|key)=/i.test(
              text,
            )
          )
            out.preview = text.replace(/[\x00-\x1f\x7f]/g, ' ').trim()
        }
      }
    }
    return out
  },
  process({ id, result, plugin, master, reason, ms, command, commandText, rule, permission, request }: any, debug = false) {
    if (!id || (request && this.get('SELECT 1 FROM message_processing WHERE request_id=?', request))) return
    const m = this.get('select * from messages where id=?', id)
    if (!m) return
    if (m.processing_state === 'blacklist' && reason !== 'blacklist') return
    if (reason === 'blacklist') this.dirty?.add(id)
    const commandKey = commandText || (result === 'handled' && plugin ? `${plugin}/${command || 'unknown'}`.slice(0, 64) : undefined)
    const counted = result === 'handled' && commandKey &&
      !this.get("SELECT 1 FROM message_processing WHERE message_id=? AND result='handled' AND (command_text<>'' OR plugin_name IS NOT NULL)", id)
    this.add('message_processing', {
      message_id: id,
      processing_stage: 'dispatch',
      request_id: request,
      result,
      filter_reason: reason,
      plugin_name: plugin,
      rule_name: rule,
      command_name: command,
      permission,
      command_text: commandKey,
      is_master: master,
      duration_ms: ms,
      finished_at: Date.now(),
    })
    const pending = m.processing_state === 'pending'
    const unverified =
      pending &&
      [
        'interrupted',
        'recovered',
        'expired',
        'overflow',
        'shutdown',
        'normalize_error',
        'stale_account',
        'unsupported',
        'adapter_filter',
        'rejected',
        'dispatch_error',
      ].includes(reason)
    const state = unverified ? 'unverified' : reason || result
    this.patch('messages', id, { processing_state: state })
    if (pending) this.projectPending(m, state)
    this.run('UPDATE message_receipts SET outcome=? WHERE message_id=? AND duplicate=0', reason || result, id)
    const key = { generation_id: this.active.id, day: this.day(m.event_at), account_id: m.account_id }
    if (
      !pending &&
      reason === 'blacklist' &&
      !this.rules.include_blacklisted &&
      m.processing_state !== 'blacklist'
    )
      this.repairDay(m)
    this.increase('account_daily', key, {
      handled_count: +(result === 'handled'),
      ignored_count: +(result === 'ignored' && !reason),
      filtered_count: +!!reason,
    })
    const out = this.get(
      'SELECT a.bot_id bot,c.platform_id target,c.scene FROM accounts a JOIN conversations c ON a.id=c.account_id WHERE c.id=?',
      m.conversation_id,
    )
    if (pending && debug && out.scene === 'group' && !unverified) out.group = readGroupCounts(this, m)
    if (counted) out.commands = readCommandCounts(this, m, commandKey)
    return out
  },
  repairDay(m: any) {
    this.dirty?.add(m.id)
    const g = this.active.id,
      day = this.day(m.event_at)
    this.run(
      'DELETE FROM member_daily WHERE generation_id=? AND day=? AND conversation_id=?',
      g,
      day,
      m.conversation_id,
    )
    this.rebuildMembers(g, this.rules, m.conversation_id, day)
    this.repairActivity(g, m.account_id, day)
    this.run(
      'UPDATE conversation_daily SET active_users=(SELECT count(*) FROM member_daily WHERE generation_id=? AND day=? AND conversation_id=?) WHERE generation_id=? AND day=? AND conversation_id=?',
      g,
      day,
      m.conversation_id,
      g,
      day,
      m.conversation_id,
    )
  },
  rebuildMembers(g: any, rules: any, conv: any, day: any) {
    const valid = predicate(rules)
    this.run(
      'INSERT INTO member_daily(generation_id,day,conversation_id,sender_identity_id,sender_kind,message_count,command_count,' +
        sums +
        ',first_message_at,last_message_at) SELECT ?,?,m.conversation_id,m.sender_identity_id,m.sender_kind,count(*),sum(f.is_command),' +
        sums.map((k) => 'sum(f.' + k + ')') +
        ',min(m.event_at),max(m.event_at) FROM messages m JOIN message_features f ON f.message_id=m.id AND f.parser_version=m.parser_version WHERE m.conversation_id=? AND m.sender_identity_id IS NOT NULL AND ' +
        (g === this.active.id ? 'local_day' : 'build_day') +
        '(m.event_at)=? AND ' +
        valid +
        ' GROUP BY m.sender_identity_id,m.sender_kind',
      g,
      day,
      conv,
      day,
    )
  },
  delivery(e: any) {
    if (this.get('SELECT id FROM message_deliveries WHERE request_id=?', e.request)) return
    const at = e.at ?? Date.now()
    const { acc, conv } = this.context(e, at)
    const r = e.result || {}
    const sent = r.status === 'sent' ? this.ingest({ ...e, normalized: true }) : null
    const trigger = this.get(
      'SELECT id FROM messages WHERE conversation_id=? AND platform_message_id=?',
      conv,
      e.replyTo,
    )
    this.add('message_deliveries', {
      message_id: sent?.id,
      trigger_message_id: trigger?.id,
      account_id: acc,
      conversation_id: conv,
      send_origin: e.origin,
      plugin_name: e.plugin,
      request_id: e.request,
      part_index: e.index,
      attempt_number: 1,
      initial_status: r.status,
      payload_json: JSON.stringify(e),
      status: r.status,
      platform_message_id: r.id,
      audit_id: r.audit_id,
      error_code: r.apiCode,
      attempted_at: at,
      confirmed_at: sent ? Date.now() : null,
      duration_ms: e.ms,
    })
    if (!sent)
      this.increase(
        'account_daily',
        { generation_id: this.active.id, day: this.day(at), account_id: acc },
        {
          failed_attempts: +['failed', 'rejected'].includes(r.status),
          unknown_results: +(r.status === 'unknown'),
        },
      )
    if (!sent && r.audit_id) {
      const event = this.get(
        "SELECT * FROM events WHERE account_id=? AND event_type IN ('audit.pass','audit.reject') AND json_extract(data_json,'$.auditId')=? ORDER BY id DESC LIMIT 1",
        acc,
        r.audit_id,
      )
      if (event) this.resolveAudit(acc, JSON.parse(event.data_json), event.event_type, event.received_at)
    }
    return sent
  },
  resolveAudit(acc: any, data: any, action: any, at: any) {
    const auditId = data.auditId ?? data.audit_id
    const row = this.get(
      "select * from message_deliveries where account_id=? and audit_id=? and status in ('auditing','unknown')",
      acc,
      auditId,
    )
    if (!row) return
    const pass = action === 'audit.pass' || action === 'audit_pass' || action === 'pass'
    const c = this.get('select * from conversations where id=?', row.conversation_id)
    const a = this.get('select * from accounts where id=?', acc)
    const messageId = data.messageId ?? data.message_id
    let sent = null
    if (pass && messageId) {
      const previous = JSON.parse(row.payload_json || '{}')
      const event = {
        ...previous,
        normalized: true,
        source: a.adapter,
        type: 'message',
        scene: c.scene,
        conversation: c.platform_id,
        out: true,
        origin: row.send_origin,
        request: row.request_id,
        at,
        account: { app: a.app_id, bot: a.bot_id, self: a.platform_bot_id, nickname: a.nickname },
        message: { ...(previous.message || {}), id: messageId },
      }
      sent = this.ingest(event)
    }
    const status = pass ? (sent ? 'sent' : 'unknown') : 'rejected'
    this.increase(
      'account_daily',
      { generation_id: this.active.id, day: this.day(row.attempted_at), account_id: acc },
      {
        unknown_results: +(status === 'unknown') - +(row.status === 'unknown'),
        failed_attempts: +(status === 'rejected'),
      },
    )
    this.patch('message_deliveries', row.id, {
      status,
      confirmed_at: at,
      message_id: sent?.id,
      platform_message_id: messageId,
    })
  },
  health() {
    return {
      generation: this.active.id,
      schema: this.version,
      attachments: this.all(
        'SELECT media_status status,count(*) n FROM message_attachments GROUP BY media_status',
      ),
      walBytes: lstatSync(this.file + '-wal', { throwIfNoEntry: false })?.size ?? 0,
      databaseBytes: this.get('PRAGMA page_count').page_count * this.get('PRAGMA page_size').page_size,
      generations: this.get('SELECT count(*) n FROM stat_generations').n,
      unprocessed: this.get(
        "SELECT count(*) n FROM messages WHERE direction='in' AND processing_state IN ('recorded','pending','admitted')",
      ).n,
      policyPending:
        JSON.stringify(this.cfg.policy) !== this.active.rules_json ||
        this.cfg.timezone !== this.active.timezone,
      messages: this.get('select count(*) n from messages').n,
      freeBytes: (() => {
        const s = statfsSync(this.dir)
        return s.bavail * s.bsize
      })(),
      jobs: this.all(
        'select id,status,processed_count,total_count from rebuild_jobs order by id desc limit 3',
      ),
      checkpoints: this.all('select account_id,last_committed_at from ingest_checkpoints'),
    }
  },
  dailyMismatch(generation: any, building: any = false) {
    return this.get(
      `WITH delta AS (
      SELECT conversation_id,${building ? 'build_day' : 'local_day'}(event_at) day,sum(direction='in') received,sum(direction='out') sent
      FROM messages GROUP BY 1,2 UNION ALL
      SELECT conversation_id,day,-received_count,-sent_count FROM conversation_daily WHERE generation_id=?
    ) SELECT count(*) n FROM (SELECT conversation_id,day FROM delta GROUP BY 1,2 HAVING sum(received)<>0 OR sum(sent)<>0)`,
      generation,
    ).n
  },
  verify({ deep = false, quick = false }: any = {}) {
    const a = this.get('select count(*) n from messages'),
      b = this.get('select count(*) n from message_payloads')
    const c = this.get(
      'select coalesce(sum(received_count+sent_count),0) n from conversation_daily where generation_id=?',
      this.active.id,
    )
    const mismatch = this.get(
      'select count(*) n from messages m left join message_features f on m.id=f.message_id and m.parser_version=f.parser_version where f.id is null',
    ).n
    const dailyMismatch = this.dailyMismatch(this.active.id)
    const checks = quick || this.version < 2 ? {} : this.checkTotals(this.active.id, this.rules)
    if (deep) Object.assign(checks, this.deepCheck())
    return {
      dailyMismatch,
      checks,
      ok:
        !Object.values(checks).some(Boolean) &&
        !dailyMismatch &&
        a.n === b.n &&
        a.n === c.n &&
        !mismatch &&
        this.get('pragma quick_check').quick_check === 'ok' &&
        !this.get('pragma foreign_key_check'),
      messages: a.n,
      payloads: b.n,
      aggregate: c.n,
      mismatch,
    }
  },
  async rebuild(this: any, {
    rollback = false,
    reparse = false,
    policy = this.cfg.policy,
    timezone = this.cfg.timezone,
    group,
    from,
    to,
  }: any = {}) {
    if (this.building) throw Error('Rebuild already running')
    if (rollback) {
      const previous = this.get(
        "SELECT p.rules_json,p.timezone FROM stat_generations g JOIN stat_policies p ON g.policy_id=p.id WHERE g.status='retired' ORDER BY g.id DESC LIMIT 1",
      )
      if (!previous) throw Error('没有已退役规则')
      policy = JSON.parse(previous.rules_json)
      timezone = previous.timezone
    }
    const oldConfig = this.cfg
    this.cfg = { ...oldConfig, policy, timezone }
    this.buildFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone })
    this.building = true
    let gen: any, job: any
    try {
      const cfg = this.cfg,
        fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: cfg.timezone })
      const count = this.get('select count(*) n from messages').n
      this.buildHour = new Intl.DateTimeFormat('en-GB', {
        timeZone: cfg.timezone,
        hour: '2-digit',
        hourCycle: 'h23',
      })
      let last = 0,
        done = 0
      this.dirty = new Set()
      const type = reparse ? 'reparse' : 'rebuild'
      this.tx(() => {
        // Only the latest job may resume. A new policy, parser or selection starts a fresh generation.
        const old = this.get(
          `SELECT j.* FROM rebuild_jobs j JOIN stat_generations g ON g.id=j.generation_id
          JOIN stat_policies p ON p.id=g.policy_id WHERE j.id=(SELECT max(id) FROM rebuild_jobs)
          AND j.status='interrupted' AND g.status='interrupted' AND j.job_type=? AND j.group_filter IS ?
          AND j.from_day IS ? AND j.to_day IS ? AND p.rules_json=? AND p.timezone=? AND g.parser_version=?`,
          type,
          group,
          from,
          to,
          JSON.stringify(policy),
          timezone,
          parserVersion,
        )
        if (
          old?.cursor_message_id &&
          old.processed_count ===
            this.get('SELECT count(*) n FROM messages WHERE id<=?', old.cursor_message_id).n
        ) {
          gen = old.generation_id
          job = old.id
          last = old.cursor_message_id
          done = old.processed_count
          this.patch('stat_generations', gen, { status: 'building' })
          this.patch('rebuild_jobs', job, { status: 'building', total_count: count, finished_at: null })
          for (const row of this.all(
            "SELECT min(id) id FROM messages WHERE id<=? AND (processing_state IN ('blacklist','admitted') OR recalled_at IS NOT NULL OR id IN (SELECT message_id FROM message_processing WHERE finished_at>=(SELECT started_at FROM rebuild_jobs WHERE id=?))) GROUP BY conversation_id,build_day(event_at)",
            last,
            job,
          ))
            this.dirty.add(row.id)
          return
        }
        gen = this.newGeneration('building')
        job = this.add('rebuild_jobs', {
          generation_id: gen,
          job_type: type,
          group_filter: group,
          from_day: from,
          to_day: to,
          status: 'building',
          total_count: count,
          started_at: Date.now(),
        })
      })

      for (;;) {
        if (this.interrupt) throw Error('Shutdown interrupted rebuild')
        const rows = this.all(
          'SELECT m.*,c.scene,c.platform_id,(SELECT send_origin FROM message_deliveries WHERE message_id=m.id LIMIT 1) send_origin FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id>? ORDER BY m.id LIMIT ?',
          last,
          cfg.database.batch_size,
        )
        if (!rows.length) break
        this.tx(() => {
          for (const m of rows) {
            let f = this.get(
              'SELECT * FROM message_features WHERE message_id=? AND parser_version=?',
              m.id,
              m.parser_version,
            )
            const day = fmt.format(m.event_at)
            if (
              reparse &&
              (!group || m.platform_id === group) &&
              (!from || day >= from) &&
              (!to || day <= to)
            ) {
              const payload = this.get(
                'SELECT payload_json,payload_checksum FROM message_payloads WHERE message_id=?',
                m.id,
              )
              if (!payload || hash(payload.payload_json) !== payload.payload_checksum)
                throw Error('Payload checksum mismatch at message ' + m.id)
              const source = this.get('SELECT adapter FROM accounts WHERE id=?', m.account_id)?.adapter
              const stored = JSON.parse(payload.payload_json)
              const event = this.parseStored(stored, source)
              const parsed = parseEvent(event, parserVersion)
              this.run('insert into parse_staging values(?,?,?)', gen, m.id, payload.payload_checksum)
              f = parsed.f
              m.primary_type = parsed.primary
            }
            this.roll({ ...m, ...f, id: m.id }, gen, cfg.policy, fmt.format(m.event_at))
            last = m.id
            done++
          }
          this.patch('rebuild_jobs', job, { cursor_message_id: last, processed_count: done })
        })
        await new Promise((r) => setImmediate(r))
      }
      this.tx(() => {
        // Install parsed details only inside the same transaction as the generation switch.
        if (reparse) {
          for (const m of this.stmt(
            'SELECT m.*,s.checksum,p.payload_json FROM parse_staging s JOIN messages m ON m.id=s.message_id JOIN message_payloads p ON p.message_id=m.id WHERE s.generation_id=?',
          ).iterate(gen)) {
            if (hash(m.payload_json) !== m.checksum) throw Error('Payload checksum mismatch')
            const source = this.get('SELECT adapter FROM accounts WHERE id=?', m.account_id)?.adapter
            const event = this.parseStored(JSON.parse(m.payload_json), source)
            const previous: Record<string, any> = { message: m }
            delete previous.message.payload_json
            for (const t of [
              'message_features',
              'message_parts',
              'message_attachments',
              'message_mentions',
              'message_references',
            ])
              previous[t] = this.all('SELECT * FROM ' + t + ' WHERE message_id=?', m.id)
            this.run(
              'INSERT INTO parse_history VALUES(?,?,?)',
              this.active.id,
              m.id,
              JSON.stringify(previous),
            )
            const old = this.all(
              'SELECT * FROM message_attachments WHERE message_id=? ORDER BY attachment_index',
              m.id,
            )
            for (const t of [
              'message_mentions',
              'message_references',
              'message_attachments',
              'message_parts',
              'message_features',
            ])
              this.run('DELETE FROM ' + t + ' WHERE message_id=?', m.id)
            this.indexParts(m.id, event, m.conversation_id, m.received_at)
            for (const a of old)
              if (a.media_status)
                this.run(
                  'UPDATE message_attachments SET media_status=?,local_path=?,file_checksum=?,downloaded_at=? WHERE message_id=? AND attachment_index=? AND metadata_json=?',
                  a.media_status,
                  a.local_path,
                  a.file_checksum,
                  a.downloaded_at,
                  m.id,
                  a.attachment_index,
                  a.metadata_json,
                )
          }
          this.run('DELETE FROM parse_staging WHERE generation_id=?', gen)
        }
        const total = this.get(
          'select coalesce(sum(received_count+sent_count),0) n from conversation_daily where generation_id=?',
          gen,
        ).n
        if (
          total !== done ||
          done !== this.get('select count(*) n from messages').n ||
          this.dailyMismatch(gen, true)
        )
          throw Error('Rebuild count mismatch')
        for (const id of this.dirty) {
          const m = this.get('select * from messages where id=?', id),
            day = fmt.format(m.event_at)
          this.run(
            'DELETE FROM member_daily WHERE generation_id=? AND day=? AND conversation_id=?',
            gen,
            day,
            m.conversation_id,
          )
          this.rebuildMembers(gen, cfg.policy, m.conversation_id, day)
          this.repairActivity(gen, m.account_id, day)
          this.run(
            'UPDATE conversation_daily SET active_users=(SELECT count(*) FROM member_daily WHERE generation_id=? AND day=? AND conversation_id=?) WHERE generation_id=? AND day=? AND conversation_id=?',
            gen,
            day,
            m.conversation_id,
            gen,
            day,
            m.conversation_id,
          )
        }
        for (const r of this.all(`SELECT m.account_id,build_day(m.event_at) day,
         sum(p.result='handled') handled_count,sum(p.result='ignored' AND p.filter_reason IS NULL) ignored_count,
         sum(p.filter_reason IS NOT NULL) filtered_count
         FROM message_processing p JOIN messages m ON m.id=p.message_id GROUP BY 1,2`))
          this.increase(
            'account_daily',
            { generation_id: gen, day: r.day, account_id: r.account_id },
            pick(r, ['handled_count', 'ignored_count', 'filtered_count']),
          )
        for (const r of this.all(`SELECT account_id,build_day(attempted_at) day,
        sum(status IN ('failed','rejected')) failed_attempts,sum(status='unknown') unknown_results
        FROM message_deliveries GROUP BY 1,2`))
          this.increase(
            'account_daily',
            { generation_id: gen, day: r.day, account_id: r.account_id },
            pick(r, ['failed_attempts', 'unknown_results']),
          )
        for (const r of this.all(
          'SELECT account_id,build_day(received_at) day,count(*) n FROM message_receipts WHERE duplicate=1 GROUP BY 1,2 UNION ALL SELECT account_id,day,n FROM legacy_duplicates',
        ))
          this.increase(
            'account_daily',
            { generation_id: gen, day: r.day, account_id: r.account_id },
            { duplicate_count: r.n },
          )
        const checks = this.checkTotals(gen, policy, true)
        if (Object.values(checks).some(Boolean))
          throw Error('Rebuild verification failed ' + JSON.stringify(checks))
        this.patch('stat_generations', this.active.id, { status: 'retired' })
        const now = Date.now()
        this.patch('stat_generations', gen, {
          status: 'active',
          processed_count: done,
          activated_at: now,
          completed_at: now,
          source_high_watermark: last,
        })
        this.patch('rebuild_jobs', job, { status: 'complete', finished_at: now })
      })
      this.reload()
      return { generation: gen, processed: done, policy, timezone }
    } catch (err) {
      this.cfg = oldConfig
      const status = this.interrupt ? 'interrupted' : 'failed'
      if (gen) this.patch('stat_generations', gen, { status })
      if (job) this.patch('rebuild_jobs', job, { status, finished_at: Date.now() })
      throw err
    } finally {
      this.dirty = null
      this.building = false
    }
  },
  overview({ account, group, user, type, scene, range = 'total' }: any = {}) {
    const today = this.day(),
      [from, to] = period(range, today)
    if (!account && !group && !user && !type && !scene && range === 'total') {
      const totals = this.get(
        `SELECT coalesce(sum(received_count),0) recvAll,coalesce(sum(sent_count),0) sendAll,
       coalesce(sum(received_count) FILTER(WHERE day=?),0) recv,coalesce(sum(sent_count) FILTER(WHERE day=?),0) send
       FROM conversation_daily WHERE generation_id=?`,
        today,
        today,
        this.active.id,
      )
      const people = this.get(
        `SELECT count(distinct u.id) FILTER(WHERE m.direction='in' AND m.sender_kind='human') identities,
          count(distinct a.id||':'||u.platform_id) FILTER(WHERE m.direction='in' AND m.sender_kind='human') users,
          count(distinct a.id||':'||u.platform_id) FILTER(WHERE m.direction='in' AND m.sender_kind='human' AND c.scene='group') groupUsers,
          count(distinct a.id||':'||u.platform_id) FILTER(WHERE m.direction='in' AND m.sender_kind='human' AND c.scene='private') privateUsers
         FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN accounts a ON a.id=m.account_id
         JOIN user_identities u ON u.id=m.sender_identity_id`,
      )
      return {
        ...totals,
        ...people,
        groups: this.get(
          "select count(*) n from conversations where scene='group' and last_message_at is not null",
        ).n,
      }
    }
    const filters = ['local_day(m.event_at) BETWEEN ? AND ?'],
      args: (string | number)[] = [from, to]
    // Coarse UTC bounds make account_time usable. Keep local_day authoritative
    // for non-UTC zones, DST and historical timezone offsets.
    if (account && range !== 'total') {
      const start = Date.parse(from + 'T00:00:00Z')
      const end = Date.parse(to + 'T00:00:00Z')
      if (Number.isFinite(start) && Number.isFinite(end)) {
        filters.push('m.event_at BETWEEN ? AND ?')
        args.push(start - 86400000, end + 172800000)
      }
    }
    if (scene) {
      filters.push('c.scene=?')
      args.push(scene)
    }
    if (type) {
      filters.push(
        "(m.primary_type=? OR EXISTS (SELECT 1 FROM message_parts part WHERE part.message_id=m.id AND part.parser_version=m.parser_version AND part.content_role='body' AND part.part_type=?))",
      )
      args.push(type, type)
    }
    if (account) {
      filters.push('m.account_id IN (SELECT id FROM accounts WHERE bot_id=?)')
      args.push(String(account))
    }
    if (group) {
      filters.push("c.scene='group' AND c.platform_id=?")
      args.push(String(group))
    }
    if (user) {
      filters.push('coalesce(u.platform_id,peer.platform_id)=?')
      args.push(String(user))
    }
    return this.get(
      "SELECT count(*) FILTER(WHERE direction='in') recvAll,count(*) FILTER(WHERE direction='out') sendAll,count(*) FILTER(WHERE direction='in' AND local_day(m.event_at)=?) recv,count(*) FILTER(WHERE direction='out' AND local_day(m.event_at)=?) send,count(distinct u.id) FILTER(WHERE direction='in' AND m.sender_kind='human') identities,count(distinct a.id||':'||u.platform_id) FILTER(WHERE direction='in' AND m.sender_kind='human') users,count(distinct a.id||':'||u.platform_id) FILTER(WHERE c.scene='group' AND m.sender_kind='human') groupUsers,count(distinct a.id||':'||u.platform_id) FILTER(WHERE c.scene='private' AND m.sender_kind='human') privateUsers,count(distinct c.id) FILTER(WHERE c.scene='group') groups FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN accounts a ON a.id=m.account_id LEFT JOIN user_identities u ON u.id=m.sender_identity_id AND m.direction='in' LEFT JOIN user_identities peer ON peer.id=c.peer_identity_id WHERE " +
        filters.join(' AND '),
      today,
      today,
      ...args,
    )
  },
  rank(options: any = {}) {
    repairAvatars(this)
    let {
      account,
      group,
      user,
      range = 'month',
      mode = 'members',
      limit = this.cfg.ranking.max_rows,
    } = options
    const [from, to] = period(range, this.day())
    const args = [this.active.id, from, to]
    let where = " WHERE r.generation_id=? AND r.day BETWEEN ? AND ? AND c.scene='group'"
    if (account) {
      where += ' AND a.bot_id=?'
      args.push(String(account))
    }
    if (group) {
      where += ' AND c.platform_id=?'
      args.push(String(group))
    }
    const join = ' JOIN conversations c ON c.id=r.conversation_id JOIN accounts a ON a.id=c.account_id'
    const c = group
      ? this.get(
          "select c.* from conversations c join accounts a on c.account_id=a.id where a.bot_id=? and c.platform_id=? and c.scene='group'",
          String(account),
          String(group),
        )
      : null
    const head: any = {
      from,
      to,
      name: c?.name,
      scope: c?.receive_scope || 'unknown',
      members: c?.member_count,
      role: c?.bot_role,
      proactive: c?.allow_proactive,
    }
    if (c) {
      const rangeSQL =
        ' FROM coverage_intervals where account_id=? and (conversation_id IS NULL OR conversation_id=?) and local_day(started_at)<=? and (ended_at IS NULL OR local_day(ended_at)>=?)'
      const params = [c.account_id, c.id, to, from]
      head.coverage = this.all(
        'SELECT receive_scope,connection_state,started_at,ended_at' + rangeSQL + ' ORDER BY id DESC LIMIT 20',
        ...params,
      )
      head.partial = !!this.get(
        'SELECT 1' +
          rangeSQL +
          " AND (connection_state<>'online' OR (conversation_id IS NOT NULL AND coalesce(receive_scope,'unknown')<>'all')) LIMIT 1",
        ...params,
      )
    }
    if (mode === 'list')
      return {
        ...head,
        rows: this.all(
          "SELECT coalesce(c.name,substr(c.platform_id,-8)) name,c.membership_state,c.receive_scope FROM conversations c JOIN accounts a ON c.account_id=a.id WHERE a.bot_id=? AND scene='group' ORDER BY c.last_seen_at DESC LIMIT ?",
          String(account),
          limit,
        ),
      }
    if (mode === 'summary') {
      const summary = this.get(
        'SELECT count(distinct c.id) groups,coalesce(sum(sent_count),0) sent FROM conversation_daily r' +
          join +
          where,
        ...args,
      )
      const hidden = this.rules.hide_left_members
        ? " AND coalesce(b.membership_state,'present')<>'left' AND coalesce(b.visibility,'visible')<>'hidden'"
        : ''
      Object.assign(
        summary,
        this.get(
          "SELECT count(distinct a.id||':'||u.platform_id) users,coalesce(sum(message_count),0) messages FROM member_daily r JOIN user_identities u ON u.id=r.sender_identity_id" +
            join +
            ' LEFT JOIN members b ON b.identity_id=r.sender_identity_id AND b.conversation_id=c.id' +
            where +
            " AND r.sender_kind='human' AND u.platform_id<>''" +
            hidden,
          ...args,
        ),
      )
      return { ...head, summary, rows: [] }
    }
    if (mode === 'info') {
      const info = this.get(
        `SELECT count(distinct c.id) groups,count(distinct a.id||':'||u.platform_id) users,
        min(local_day(m.event_at)) firstDay FROM conversations c JOIN accounts a ON a.id=c.account_id
        LEFT JOIN messages m ON m.conversation_id=c.id LEFT JOIN user_identities u ON u.id=m.sender_identity_id AND m.sender_kind='human'
        WHERE c.scene='group' AND a.bot_id=?`,
        String(account),
      )
      return { ...head, info, rows: [] }
    }
    if (mode === 'botDetail') {
      const buckets = this.all(
        `SELECT local_day(m.event_at) day,local_hour(m.event_at) hour,${waterType} type,
        count(*) n,sum(f.content_weight+CASE WHEN m.parser_version=1 THEN ${legacyDelta} ELSE 0 END) chars FROM messages m
        JOIN message_features f ON f.message_id=m.id AND f.parser_version=m.parser_version
        JOIN conversations c ON c.id=m.conversation_id JOIN accounts a ON a.id=c.account_id
        WHERE m.direction='out' AND c.scene='group' AND a.bot_id=? AND c.platform_id=?
        AND local_day(m.event_at) BETWEEN ? AND ? GROUP BY 1,2,3 ORDER BY 1,2`,
        String(account),
        String(group),
        from,
        to,
      )
      if (range === 'total') head.from = buckets[0]?.day || to
      const byType = new Map(),
        series = new Map(),
        active = new Set()
      let chars = 0,
        n = 0
      const hourly = head.from === to
      for (const b of buckets) {
        const key = hourly ? b.hour + ':00' : b.day
        series.set(key, (series.get(key) || 0) + b.n)
        byType.set(b.type, (byType.get(b.type) || 0) + b.n)
        active.add(b.day)
        n += b.n
        chars += b.chars
      }
      const start = Date.parse(head.from)
      const length = hourly ? 24 : Math.round((Date.parse(to) - start) / 86400000) + 1
      const rows = Array.from({ length }, (_, i) => {
        const key = hourly
          ? String(i).padStart(2, '0') + ':00'
          : new Date(start + i * 86400000).toISOString().slice(0, 10)
        return { name: hourly ? key : key.slice(5), n: series.get(key) || 0 }
      })
      return {
        ...head,
        rows,
        hourly,
        botTotals: { n, chars, days: active.size },
        types: Array.from(byType, ([type, n]) => ({ type, n })).sort((a, b) => b.n - a.n),
      }
    }
    if (mode === 'bot') {
      const rows = this.all(
        `SELECT coalesce(c.name,substr(c.platform_id,-8)) name,${avatarSql('c.avatar_url')} avatar,sum(sent_count) n,
        sum(sent_count) sent, sum(sum(sent_count)) OVER() total,count(*) OVER() active,min(min(r.day)) OVER() firstDay
        FROM conversation_daily r${join}${where} AND sent_count>0 GROUP BY c.id ORDER BY n DESC,c.id LIMIT ?`,
        ...args,
        limit,
      )
      if (range === 'total') head.from = rows[0]?.firstDay || to
      return { ...head, rows }
    }
    if (['groups', 'trend'].includes(mode)) {
      const trend = mode === 'trend'
      if (trend) limit = this.cfg.ranking.trend_days
      const rows = this.all(
        'SELECT ' +
          (trend ? 'r.day' : 'coalesce(c.name,substr(c.platform_id,-8))') +
          ' name,sum(' +
          ("coalesce((SELECT sum(md.message_count) FROM member_daily md LEFT JOIN members mb ON mb.identity_id=md.sender_identity_id AND mb.conversation_id=md.conversation_id WHERE md.sender_kind='human' AND md.generation_id=r.generation_id AND md.day=r.day AND md.conversation_id=r.conversation_id " +
            (this.rules.hide_left_members
              ? "AND coalesce(mb.membership_state,'present')<>'left' AND coalesce(mb.visibility,'visible')<>'hidden'"
              : '') +
            '),0)') +
          ') n,sum(sent_count) sent FROM conversation_daily r' +
          join +
          where +
          ' GROUP BY ' +
          (trend ? 'r.day ORDER BY r.day' : 'c.id ORDER BY n DESC,c.id') +
          ' LIMIT ?',
        ...args,
        limit,
      )
      if (trend && typeof range === 'number') {
        const days = new Map(rows.map((r: any) => [r.name, r]))
        const start = Date.parse(from + 'T00:00:00Z')
        return {
          ...head,
          rows: Array.from({ length: range }, (_, i) => {
            const name = new Date(start + i * 86400000).toISOString().slice(0, 10)
            return days.get(name) || { name, n: 0, sent: 0 }
          }),
        }
      }
      return { ...head, rows }
    }
    const visible = this.rules.hide_left_members
      ? " AND coalesce(b.membership_state,'present')<>'left' AND coalesce(b.visibility,'visible')<>'hidden'"
      : ''
    // Keep group identity rows intact. The account and raw member ID define the cross-group projection.
    const source =
      ' FROM member_daily r' +
      join +
      ' JOIN user_identities u ON u.id=r.sender_identity_id LEFT JOIN members b ON b.identity_id=u.id AND b.conversation_id=c.id' +
      where +
      visible +
      " AND r.sender_kind='human' AND u.platform_id<>''"
    if (range === 'total') head.from = this.get('SELECT min(r.day) firstDay' + source, ...args).firstDay || to
    const legacy =
      this.hasLegacyWeights && mode !== 'distribution'
        ? this.all(
            `SELECT a.id account_id,u.platform_id,sum(${legacyDelta}) delta FROM messages m
        JOIN message_features f ON f.message_id=m.id AND f.parser_version=1
        JOIN conversations c ON c.id=m.conversation_id JOIN accounts a ON a.id=c.account_id
        JOIN user_identities u ON u.id=m.sender_identity_id LEFT JOIN members b ON b.identity_id=u.id AND b.conversation_id=c.id
        WHERE m.parser_version=1 AND m.direction='in' AND m.sender_kind='human' AND c.scene='group'
        AND local_day(m.event_at) BETWEEN ? AND ? ${account ? 'AND a.bot_id=?' : ''} ${group ? 'AND c.platform_id=?' : ''}
        ${visible} AND ${predicate(this.rules)} GROUP BY a.id,u.platform_id`,
            ...args.slice(1),
          )
        : []
    if (['detail', 'activity', 'distribution'].includes(mode)) {
      const personal = mode !== 'distribution'
      if (personal && !user) throw Error('Missing member ID')
      const params = personal ? [...args, String(user)] : args
      const filtered = source + (personal ? ' AND u.platform_id=?' : '')
      const totals = this.get(
        `SELECT sum(r.message_count) n,sum(r.content_weight) chars,count(distinct r.day) days,
        count(distinct a.id||':'||u.platform_id) active,count(distinct c.id) groups,max(r.last_message_at) lastAt,
        coalesce(nullif(u.nickname,''),substr(u.platform_id,-8)) name,
        coalesce(${avatarSql('u.avatar_url')},CASE WHEN a.adapter='icqq' AND u.platform_id GLOB '[0-9]*' AND u.platform_id NOT GLOB '*[^0-9]*' THEN 'https://q1.qlogo.cn/g?b=qq&nk='||u.platform_id||'&s=640' END) avatar` + filtered,
        ...params,
      )
      if (personal && totals.n)
        for (const item of legacy) if (item.platform_id === String(user)) totals.chars += item.delta
      if (mode === 'activity' || mode === 'distribution') {
        head.groups = this.all(
          `SELECT coalesce(c.name,substr(c.platform_id,-8)) name,${avatarSql('c.avatar_url')} avatar,
          sum(r.message_count) n` +
            filtered +
            ' GROUP BY c.id ORDER BY n DESC,c.id LIMIT ?',
          ...params,
          limit,
        )
        if (mode === 'activity') return { ...head, totals, rows: head.groups }
      }
      if (personal) {
        totals.streak = this.get(
          `WITH days AS (SELECT distinct r.day${filtered}),
          runs AS (SELECT julianday(day)-row_number() OVER(ORDER BY day) k FROM days)
          SELECT coalesce(max(n),0) n FROM (SELECT count(*) n FROM runs GROUP BY k)`,
          ...params,
        ).n
      }
      // A mixed message has one primary type. Segment counts alone would double-count it.
      const types = this.all(
        `SELECT ${waterType} type,count(*) n FROM messages m
        JOIN message_features f ON f.message_id=m.id AND f.parser_version=m.parser_version
        JOIN conversations c ON c.id=m.conversation_id JOIN accounts a ON a.id=c.account_id
        JOIN user_identities u ON u.id=m.sender_identity_id LEFT JOIN members b ON b.identity_id=u.id AND b.conversation_id=c.id
        WHERE m.direction='in' AND m.sender_kind='human' AND u.platform_id<>'' AND c.scene='group'
        AND local_day(m.event_at) BETWEEN ? AND ? ${account ? 'AND a.bot_id=?' : ''} ${group ? 'AND c.platform_id=?' : ''}
        ${visible} ${personal ? 'AND u.platform_id=?' : ''} AND ${predicate(this.rules)} GROUP BY 1 ORDER BY n DESC`,
        ...params.slice(1),
      )
      return { ...head, totals, types, rows: [] }
    }
    const rows = this.all(
      `WITH totals AS (SELECT a.id account_id,u.id,u.platform_id,coalesce(${group ? "nullif(b.card,'')," : ''}
        nullif(u.nickname,''),substr(u.platform_id,-8)) name,
        coalesce(${avatarSql('u.avatar_url')},CASE WHEN a.adapter='icqq' AND u.platform_id GLOB '[0-9]*' AND u.platform_id NOT GLOB '*[^0-9]*' THEN 'https://q1.qlogo.cn/g?b=qq&nk='||u.platform_id||'&s=640' END) avatar,
        sum(r.message_count) n,sum(r.content_weight) chars,sum(r.image_count+r.gif_count) images,
        count(distinct r.day) days,max(r.last_message_at) lastAt
        ${source} GROUP BY a.id,u.platform_id),
        ranked AS (SELECT *,rank() OVER(ORDER BY n DESC) position,sum(n) OVER() total,
          count(*) OVER() active,row_number() OVER(ORDER BY n DESC,platform_id,id) rn FROM totals)
        SELECT * FROM ranked WHERE rn<=? OR platform_id=? ORDER BY rn`,
      ...args,
      limit,
      user,
    )
    if (legacy.length) {
      const corrections = new Map(legacy.map((x: any) => [x.account_id + ':' + x.platform_id, x.delta]))
      for (const row of rows) row.chars += corrections.get(row.account_id + ':' + row.platform_id) || 0
    }
    return { ...head, rows }
  },
  accountReport({ account }: any = {}) {
    const today = this.day()
    const accountSql = account ? ' AND a.bot_id=?' : ''
    const accountArgs = account ? [String(account)] : []
    const days = this.all(`SELECT d.day,
      sum(coalesce(group_received,0)+coalesce(private_received,0)+coalesce(guild_received,0)) received,
      sum(coalesce(group_sent,0)+coalesce(private_sent,0)+coalesce(guild_sent,0)) sent
      FROM account_daily d JOIN accounts a ON a.id=d.account_id
      WHERE generation_id=?${accountSql} AND d.day<=? GROUP BY d.day ORDER BY d.day`,
      this.active.id, ...accountArgs, today)
    const periods = ['today','week','month','total'].map(range => {
      const from = period(range,today)[0]
      return days.reduce((sum: any, d: any) => {
        if (d.day >= from) { sum.received += d.received; sum.sent += d.sent }
        return sum
      }, { received:0, sent:0 })
    })
    const month = period('month',today)[0]
    const delivery = this.get(`SELECT count(*) FILTER(WHERE status='sent') sent,
      count(*) FILTER(WHERE status IN ('failed','rejected')) failed,
      round(avg(duration_ms) FILTER(WHERE status='sent')) ms
      FROM message_deliveries d JOIN accounts a ON a.id=d.account_id
      WHERE 1=1${accountSql} AND local_day(attempted_at) BETWEEN ? AND ?`, ...accountArgs, month, today)
    const renders = this.get(`SELECT count(*) n FROM render_events
      WHERE is_probe=0 AND day BETWEEN ? AND ?${account ? ' AND bot_id=?' : ''}`, month, today, ...accountArgs).n
    return { periods, delivery, renders, days:days.filter((d: any) => d.day >= period(7,today)[0]), today }
  },
  dashboard,
  robotStats({ from, to, account }: any) {
    const render = this.version >= 6
      ? '(SELECT count(*) FROM render_events r WHERE r.bot_id=a.bot_id AND r.is_probe=0 AND r.day BETWEEN ? AND ?)'
      : 'NULL'
    const accountWhere = account ? ' WHERE a.bot_id=?' : ''
    const accountArgs = account ? [String(account)] : []
    return this.all(
      `SELECT a.adapter,a.bot_id bot,a.nickname,a.app_id app,${render} renders,
       (SELECT count(distinct m.id) FROM messages m JOIN message_processing p ON p.message_id=m.id
         WHERE m.account_id=a.id AND m.event_at BETWEEN ? AND ? AND local_day(m.event_at) BETWEEN ? AND ?
         AND p.result='handled' AND (p.command_text<>'' OR p.plugin_name IS NOT NULL)) commands,
       sum(coalesce(d.group_received,0)+coalesce(d.private_received,0)+coalesce(d.guild_received,0)) received,
       sum(coalesce(d.group_sent,0)+coalesce(d.private_sent,0)+coalesce(d.guild_sent,0)) sent
       FROM accounts a LEFT JOIN account_daily d ON d.account_id=a.id AND d.generation_id=? AND d.day BETWEEN ? AND ?
       ${accountWhere} GROUP BY a.id ORDER BY received DESC,sent DESC,a.id`,
      ...(this.version >= 6 ? [from,to] : []),
      Date.parse(from + 'T00:00:00Z') - 86400000, Date.parse(to + 'T00:00:00Z') + 172800000,
      from, to, this.active.id, from, to, ...accountArgs,
    )
  },
  /** 命令调用统计：统计最终成功完成的规则命令（含无前缀别名），不返回聊天正文 */
  commandStats({ account, scene, group, user, from = '0001-01-01', to, limit = 10, plugin }: any = {}) {
    const end = to || this.day()
    const start = from || '0001-01-01'
    const lim = Math.max(1, Math.min(200, Number(limit) || 10))
    let base =
      ' FROM message_processing p JOIN messages m ON m.id=p.message_id LEFT JOIN user_identities u ON u.id=m.sender_identity_id' +
      ' JOIN conversations c ON c.id=m.conversation_id JOIN accounts a ON a.id=m.account_id' +
      ' WHERE local_day(m.event_at) BETWEEN ? AND ?'
    const args: any[] = [start, end]
    if (account && start !== '0001-01-01') {
      const lo = Date.parse(start + 'T00:00:00Z'), hi = Date.parse(end + 'T00:00:00Z')
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        base += ' AND m.event_at BETWEEN ? AND ? AND m.account_id IN (SELECT id FROM accounts WHERE bot_id=?)'
        args.push(lo - 86400000, hi + 172800000, String(account))
      }
    }
    if (account) {
      base += ' AND a.bot_id=?'
      args.push(String(account))
    }
    if (group) {
      base += " AND c.scene='group' AND c.platform_id=?"
      args.push(String(group))
    }
    if (user) {
      base += " AND c.scene IN ('group','private') AND u.platform_id=?"
      args.push(String(user))
    }
    if (scene) {
      base += ' AND c.scene=?'
      args.push(String(scene))
    }
    if (plugin) {
      base += ' AND p.plugin_name=?'
      args.push(String(plugin))
    }
    const commandLabel = "coalesce(nullif(p.command_text,''),p.plugin_name||'/'||coalesce(p.command_name,'unknown'))"
    const handled = base + " AND p.result='handled' AND (p.command_text IS NOT NULL AND p.command_text<>'' OR p.plugin_name IS NOT NULL)"
    const pluginDisplay = "CASE p.plugin_name WHEN 'QQBotAdapter' THEN 'QQBot适配器' WHEN 'ICQQAdapter' THEN 'QQ适配器' ELSE p.plugin_name END"
    const head = this.get(
      'SELECT count(distinct p.message_id) total,count(distinct ' + commandLabel + ') uniqueCommands,round(avg(p.duration_ms)) averageMs,' +
        `count(distinct ${pluginDisplay}) uniquePlugins,count(distinct m.account_id||':'||u.platform_id) FILTER (WHERE m.direction='in' AND u.platform_id<>'') users` +
        handled,
      ...args,
    )
    const commands = this.all(
      'SELECT ' + commandLabel + ' command,' + pluginDisplay + ' plugin,p.command_name handler,' +
        "count(distinct p.message_id) count,count(distinct m.account_id||':'||u.platform_id) FILTER (WHERE m.direction='in' AND u.platform_id<>'') users" +
        handled +
        ' GROUP BY 1,2,3 ORDER BY count DESC,command LIMIT ?',
      ...args,
      lim,
    )
    const plugins = this.all(
      "SELECT coalesce(" + pluginDisplay + ",'未知') plugin,count(distinct p.message_id) count" +
        handled +
        ' GROUP BY 1 ORDER BY count DESC,plugin LIMIT ?',
      ...args,
      lim,
    )
    const outcomeRows = this.all(
      'SELECT p.result result,p.filter_reason reason,count(distinct p.message_id) count' +
        base +
        " AND (p.command_text IS NOT NULL AND p.command_text<>'' OR p.plugin_name IS NOT NULL) GROUP BY 1,2",
      ...args,
    )
    const outcomes = { handled: 0, failed: 0, permission: 0, unknown: 0 }
    for (const row of outcomeRows) {
      if (row.result === 'handled') outcomes.handled += row.count
      else if (row.result === 'failed') outcomes.failed += row.count
      else if (row.reason === 'permission') outcomes.permission += row.count
    }
    outcomes.unknown = this.get(
      "SELECT count(distinct p.message_id) n" +
        base +
        " AND p.result='ignored' AND p.filter_reason IS NULL AND p.plugin_name IS NULL AND p.command_text IS NOT NULL",
      ...args,
    ).n
    const series = this.all(
      'SELECT local_day(m.event_at) day,count(distinct p.message_id) count' + handled + ' GROUP BY 1 ORDER BY 1',
      ...args,
    )
    // One indexed pass over only the requested user's identities. Keep the
    // conversation predicate even for lifetime totals exposed to group members.
    let periods
    if (account && user) {
      const today = this.day()
      periods = this.get(`WITH calls AS (
        SELECT local_day(m.event_at) day, m.event_at at, c.scene
        FROM user_identities u CROSS JOIN messages m ON m.sender_identity_id=u.id
        JOIN conversations c ON c.id=m.conversation_id
        WHERE u.account_id IN (SELECT id FROM accounts WHERE bot_id=?) AND u.platform_id=?
        AND c.scene IN ('group','private') ${group ? "AND c.scene='group' AND c.platform_id=?" : ''}
        ${scene ? 'AND c.scene=?' : ''}
        AND EXISTS(SELECT 1 FROM message_processing p WHERE p.message_id=m.id AND p.result='handled'
          AND (p.command_text IS NOT NULL AND p.command_text<>'' OR p.plugin_name IS NOT NULL) ${plugin ? 'AND p.plugin_name=?' : ''})
      ) SELECT count(*) total,count(*) FILTER(WHERE day=?) today,
        count(*) FILTER(WHERE day>=?) week,count(*) FILTER(WHERE day>=?) month,
        count(*) FILTER(WHERE scene='private') direct,min(at) firstAt,max(at) lastAt FROM calls WHERE day<=?`,
        account, user, ...(group ? [group] : []), ...(scene ? [scene] : []), ...(plugin ? [plugin] : []),
        today, period('week',today)[0], period('month',today)[0], today)
    }
    return { from: start, to: end, ...head, commands, plugins, outcomes, series, periods }
  },
  /** 记录一次渲染明细（只保存模板、后端、耗时与字节数，不保存页面内容） */
  recordRenderEvent(data: any = {}) {
    const now = Number(data.ts) || Date.now()
    const str = (v: any, max: number) => String(v ?? '').slice(0, max) || null
    return this.add('render_events', {
      ts: now,
      day: this.day(now),
      hour: Number(this.hour.format(now)),
      template_key: str(data.templateKey, 300) || 'unknown',
      plugin_key: str(data.pluginKey, 200) || 'unknown',
      bot_id: str(data.account, 128),
      source: str(data.source, 40) || 'plugin',
      backend: str(data.backend, 80),
      format: str(data.format, 20) || 'unknown',
      ok: data.ok ? 1 : 0,
      error_code: data.ok ? null : str(data.errorCode, 80) || 'unknown',
      pages: Math.max(1, Number(data.pages) || 1),
      split: data.split ? 1 : 0,
      cache_hit: data.cacheHit ? 1 : 0,
      input_bytes: Math.max(0, Number(data.inputBytes) || 0),
      output_bytes: Math.max(0, Number(data.outputBytes) || 0),
      duration_ms: Math.max(0, Number(data.durationMs) || 0),
      queue_ms: data.queueMs == null ? null : Math.max(0, Number(data.queueMs) || 0),
      prepare_ms: data.prepareMs == null ? null : Math.max(0, Number(data.prepareMs) || 0),
      backend_ms: data.backendMs == null ? null : Math.max(0, Number(data.backendMs) || 0),
      encode_ms: data.encodeMs == null ? null : Math.max(0, Number(data.encodeMs) || 0),
      is_probe: data.isProbe ? 1 : 0,
      created_at: now,
    })
  },
  /** 渲染统计区间查询：汇总、趋势、模板/插件/后端/格式排行与错误归因 */
  renderStats({ from = '0001-01-01', to, limit = 10, includeProbe = false, plugin, template, account }: any = {}) {
    const end = to || this.day()
    const start = from || '0001-01-01'
    const lim = Math.max(1, Math.min(200, Number(limit) || 10))
    let where = ' WHERE day BETWEEN ? AND ?'
    const args: any[] = [start, end]
    if (account) {
      if (this.version < 6) throw Error('Render account metadata unavailable')
      where += ' AND bot_id=?'
      args.push(String(account))
    }
    if (!includeProbe) where += ' AND is_probe=0'
    if (plugin) {
      where += ' AND plugin_key=?'
      args.push(String(plugin))
    }
    if (template) {
      where += ' AND template_key=?'
      args.push(String(template))
    }
    const rows = this.all(
      'SELECT ts,day,hour,template_key,plugin_key,source,backend,format,ok,error_code,pages,split,cache_hit,input_bytes,output_bytes,duration_ms,queue_ms,prepare_ms,backend_ms,encode_ms' +
        ' FROM render_events' +
        where +
        ' ORDER BY ts ASC',
      ...args,
    )
    const pct = (arr: number[], p: number) => {
      if (!arr.length) return 0
      const sorted = [...arr].sort((a, b) => a - b)
      return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]
    }
    const summaryOf = (list: any[]) => {
      const durations = list.map((r) => Number(r.duration_ms) || 0)
      const ok = list.filter((r) => r.ok).length
      const cacheHits = list.filter((r) => Number(r.cache_hit) === 1).length
      return {
        count: list.length,
        ok,
        fail: list.length - ok,
        successRate: list.length ? (ok / list.length) * 100 : 0,
        cacheHits,
        cacheHitRate: list.length ? (cacheHits / list.length) * 100 : 0,
        avgMs: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : 0,
        p50Ms: pct(durations, 0.5),
        p95Ms: pct(durations, 0.95),
        maxMs: durations.length ? Math.max(...durations) : 0,
        inputBytes: list.reduce((n, r) => n + (Number(r.input_bytes) || 0), 0),
        outputBytes: list.reduce((n, r) => n + (Number(r.output_bytes) || 0), 0),
      }
    }
    const summary = summaryOf(rows)
    const days = new Map<string, any[]>()
    for (const row of rows) {
      const key = String(row.day)
      const list = days.get(key)
      if (list) list.push(row)
      else days.set(key, [row])
    }
    const series = [...days.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([day, list]) => ({ day, ...summaryOf(list) }))
    const ranking = (keyOf: (r: any) => string) => {
      const map = new Map<string, any[]>()
      for (const row of rows) {
        const key = keyOf(row) || 'unknown'
        const list = map.get(key)
        if (list) list.push(row)
        else map.set(key, [row])
      }
      const total = rows.length || 1
      return [...map.entries()]
        .map(([key, list]) => ({ key, ...summaryOf(list), share: list.length / total }))
        .sort((a, b) => b.count - a.count || b.avgMs - a.avgMs || a.key.localeCompare(b.key))
        .slice(0, lim)
    }
    const templates = ranking((r) => String(r.template_key)).map((item) => ({
      ...item,
      plugin: rows.find((r: any) => r.template_key === item.key)?.plugin_key || 'unknown',
    }))
    const plugins = ranking((r) => String(r.plugin_key))
    const backends = ranking((r) => String(r.backend || 'unknown'))
    const formats = [...rows.reduce((map: Map<string, any>, row: any) => {
      const key = String(row.format || 'unknown')
      const item = map.get(key) || { format: key, count: 0, outputBytes: 0 }
      item.count++
      item.outputBytes += Number(row.output_bytes) || 0
      map.set(key, item)
      return map
    }, new Map<string, any>()).values()]
      .map((item) => ({ ...item, avgBytes: item.count ? item.outputBytes / item.count : 0 }))
      .sort((a, b) => b.count - a.count || a.format.localeCompare(b.format))
    const errors = [...rows.filter((r: any) => !r.ok).reduce((map: Map<string, any>, row: any) => {
      const code = String(row.error_code || 'unknown')
      const item = map.get(code) || { code, count: 0, lastAt: 0 }
      item.count++
      item.lastAt = Math.max(item.lastAt, Number(row.ts) || 0)
      map.set(code, item)
      return map
    }, new Map<string, any>()).values()].sort((a, b) => b.count - a.count)
    return { from: start, to: end, summary, series, templates, plugins, backends, formats, errors }
  },
}
