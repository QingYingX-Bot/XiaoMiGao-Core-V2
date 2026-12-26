import { parentPort, workerData } from 'node:worker_threads'
import { Database } from './database.js'

// A live WAL reader is distinct from the offline immutable CLI. Only the
// writer starts it, after migration. Each report sees one committed snapshot.
const db = new Database(workerData.dir, workerData.config, true, {}, true)
const port = parentPort!
port.on('message', ({ id, op, data }) => {
  if (op === 'close') {
    db.close()
    port.close()
    return
  }
  try {
    if (!['overview', 'commandStats', 'robotStats', 'renderStats', 'accountReport', 'dashboard'].includes(op))
      throw Error('Unsupported report')
    db.sql.exec('BEGIN')
    let result
    try {
      if (db.get("SELECT id FROM stat_generations WHERE status='active'").id !== db.active.id)
        db.reload()
      result = db[op](data)
    } finally {
      db.sql.exec('ROLLBACK')
    }
    port.postMessage({ id, result })
  } catch (error) {
    port.postMessage({ id, error: (error as Error).message })
  }
})
