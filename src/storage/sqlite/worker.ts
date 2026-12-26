import { statSync } from 'node:fs'
import { readMessageCounts, renderCounts } from './log-counts.js'
import { waterAdmin, project } from './water.js'
import { parentPort, workerData, Worker } from 'node:worker_threads'
import { pathToFileURL } from 'node:url'
import { Database } from './database.js'
const parsers: Record<string, any> = {}
for (const item of workerData.parsers || []) {
  const module = await import(pathToFileURL(item.file).href)
  parsers[item.source] = module
}
const db = new Database(workerData.dir, workerData.config, false, parsers)
const pending: any[] = []
let scheduled = false,
  failed = 0
const port = parentPort!
const send = (id: any, result: any, error?: any) => port.postMessage({ id, result, error: error?.message })
// Flush earlier writes before handing off a report. A failed reader does
// not take down ingestion; subsequent requests can create a fresh reader.
const reports = new Set<number>()
let reader: Worker | undefined
function queryReport(req: any) {
  if (reports.size >= 128) throw Error('Statistics report queue full')
  if (!reader) {
    const worker = new Worker(new URL('./reports.js', import.meta.url), {
      workerData: { dir: workerData.dir, config: workerData.config }, execArgv: [],
    })
    reader = worker
    worker.on('message', row => {
      reports.delete(row.id)
      port.postMessage(row)
    })
    worker.on('error', () => { failed++ })
    worker.on('exit', () => {
      for (const id of reports) send(id, null, Error('Statistics reader exited'))
      reports.clear()
      reader = undefined
    })
  }
  reader.postMessage(req)
  reports.add(req.id)
}
const write = ({ op, data, debug }: any) => {
  if (op === 'media') {
    return db.run(
      'UPDATE message_attachments SET local_path=?,media_status=?,file_checksum=?,downloaded_at=? WHERE message_id=? AND attachment_index=?',
      data.path,
      data.status,
      data.hash,
      Date.now(),
      data.id,
      data.index,
    )
  }
  if (op === 'capture' || op === 'delivery') {
    const row = op === 'capture' ? db.ingest(data) : db.delivery(data)
    if (debug && row?.id && !row.duplicate && (op === 'delivery' || data.type === 'message'))
      row.counts = readMessageCounts(db, row.id)
    return row
  }
  if (op === 'process') return db.process(data, debug)
  throw Error('Unsupported statistics operation')
}
function flush() {
  scheduled = false
  while (pending.length) {
    const batch = pending.splice(0, workerData.config.database.batch_size)
    try {
      const results = db.tx(() => batch.map(write))
      batch.forEach(({ id }, i) => send(id, results[i]))
    } catch {
      for (const request of batch) {
        try {
          send(
            request.id,
            db.tx(() => write(request)),
          )
        } catch (err) {
          failed++
          send(request.id, null, err)
        }
      }
    }
  }
}
let warming: Promise<any> | undefined
let stopping = false
function prewarm() {
  if (!warming) {
    warming = (async () => {
      do {
        await new Promise((resolve) => setImmediate(resolve))
        if (stopping) return
      } while (project(db, 2000))
    })().finally(() => {
      warming = undefined
    })
  }
  return warming
}
function background() {
  void prewarm().catch(() => {
    failed++
  })
}
port.on('message', async (req) => {
  const { id, op, data } = req
  try {
    if (['capture', 'delivery', 'process', 'media'].includes(op)) {
      pending.push(req)
      if (!scheduled) {
        scheduled = true
        setImmediate(flush)
      }
      return
    }
    flush()
    if (['overview', 'commandStats', 'robotStats', 'renderStats', 'accountReport', 'dashboard'].includes(op)) return queryReport(req)
    if (op === 'monitor') return send(id, {
      schema: db.version, reports: reports.size, logCountFailures: db.logCountFailures,
      databaseBytes: db.get('PRAGMA page_count').page_count * db.get('PRAGMA page_size').page_size,
      walBytes: statSync(db.file + '-wal', { throwIfNoEntry: false })?.size ?? 0,
    })
    if (op === 'lookupTarget') {
      const { kind, account, id: target } = data
      const accounts = db.all('SELECT id,nickname name FROM accounts WHERE bot_id=? LIMIT 2',
        kind === 'account' ? target : account)
      if (accounts.length > 1) return send(id, { ambiguous: true })
      if (!accounts.length || kind === 'account') return send(id, accounts[0])
      const sql = kind === 'group'
        ? "SELECT name FROM conversations WHERE account_id=? AND scene='group' AND platform_id=?"
        : "SELECT nickname name FROM user_identities WHERE account_id=? AND platform_id=? LIMIT 1"
      return send(id, db.get(sql, accounts[0].id, target))
    }
    if (op === 'waterAdmin')
      return send(
        id,
        db.tx(() => waterAdmin(db, data)),
      )
    if (op === 'admit')
      return send(
        id,
        db.tx(() => db.admit(data)),
      )
    if (op === 'renderEvent') {
      const eventId = db.recordRenderEvent(data)
      try {
        return send(id, { id: eventId, counts: renderCounts(db, eventId) })
      } catch {
        // A failed projection must not lose the sample or publish stale counts.
        db.sql.exec('DROP TABLE IF EXISTS temp.log_render')
        return send(id, { id: eventId })
      }
    }
    if (op === 'settle') {
      db.tx(() => {
        for (const r of db.all(
          "SELECT message_id,request_id FROM message_receipts r JOIN messages m ON m.id=r.message_id WHERE duplicate=0 AND outcome='recorded' AND m.processing_state IN ('recorded','pending','admitted')",
        ))
          db.process({
            id: r.message_id,
            reason: 'interrupted',
            result: 'ignored',
            request: 'interrupted-' + r.request_id,
          })
      })
      background()
      return send(id, true)
    }
    if (op === 'retryMedia')
      return send(
        id,
        db.all(
          "SELECT a.message_id,a.attachment_index,a.metadata_json FROM message_attachments a JOIN message_payloads p ON p.message_id=a.message_id WHERE a.media_status IN ('interrupted','overflow','unavailable','network_error','timeout','http_429','http_503') AND a.local_path IS NULL AND coalesce(p.redacted_fields_json,'') NOT LIKE '%signed_url%' ORDER BY a.id DESC LIMIT 128",
        ),
      )
    if (!['verify', 'health', 'overview', 'rank', 'backup', 'rebuild', 'close', 'commandStats', 'robotStats', 'renderStats'].includes(op))
      throw Error('Unsupported operation')
    if (op === 'close' && db.building) {
      db.interrupt = true
      while (db.building) await new Promise((r) => setImmediate(r))
    }
    if (op === 'rank' && data?.mode === 'water') {
      await prewarm()
      if (stopping) throw Error('Statistics closing')
    }
    if (op === 'close') {
      stopping = true
      await warming?.catch(() => {})
      const activeReader = reader
      if (activeReader) {
        const closed = new Promise(resolve => activeReader.once('exit', resolve))
        activeReader.postMessage({ op: 'close' })
        await closed
      }
    }
    const result = await db[op](data)
    if (op === 'rebuild' && !warming) background()
    send(id, op === 'health' ? { ...result, failed, logCountFailures: db.logCountFailures, reports: reports.size } : result)
    if (op === 'close') port.close()
  } catch (err) {
    send(id, null, err)
  }
})
port.postMessage({ id: 0, result: true })
