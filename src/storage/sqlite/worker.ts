import { waterAdmin, project } from './water.js'
import { parentPort, workerData } from 'node:worker_threads'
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
const write = ({ op, data }: any) => {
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
  if (op === 'capture') return db.ingest(data)
  if (op === 'delivery') return db.delivery(data)
  if (op === 'process') return db.process(data)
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
    if (op === 'renderEvent')
      return send(id, db.recordRenderEvent(data))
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
    if (!['verify', 'health', 'overview', 'rank', 'backup', 'rebuild', 'close', 'commandStats', 'renderStats'].includes(op))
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
    }
    const result = await db[op](data)
    if (op === 'rebuild' && !warming) background()
    send(id, op === 'health' ? { ...result, failed } : result)
    if (op === 'close') port.close()
  } catch (err) {
    send(id, null, err)
  }
})
port.postMessage({ id: 0, result: true })
