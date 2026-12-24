import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
export function paths(config) {
  const base=fileURLToPath(new URL('../runtime/',import.meta.url))
  const instance=(process.env.MIGAO_PROCESS_NAME || 'MiGao').replace(/[^\w-]/g,'_')+'-'+createHash('sha256').update(process.cwd()).digest('hex').slice(0,12)
  const root=path.join(base,instance),session=path.join(root,'sessions',randomUUID())
  const result={root,session,cache:path.join(session,'cache'),tmp:path.join(session,'tmp'),html:path.join(session,'html'),logs:path.join(root,'logs'),output:path.join(root,'output')}
  const retention=config.log?.retention_days ?? 7
  if(!Number.isSafeInteger(retention)||retention<1)throw Error('Invalid log retention_days')
  const created = []
  try {
    for (const dir of [base,root,path.dirname(session),session,result.cache,result.tmp,result.html,result.logs,result.output]) {
      try { fs.mkdirSync(dir); created.push(dir) }
      catch (error) {
        if (error.code !== 'EEXIST' || !fs.lstatSync(dir).isDirectory() || dir === session) throw error
      }
    }
    for (const name of fs.readdirSync(result.logs)) {
      if (!/^\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue
      const file = path.join(result.logs,name)
      try {
        if (Date.now()-fs.statSync(file).mtimeMs > retention*86400000) fs.unlinkSync(file)
      } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
  } catch (error) {
    const failures = []
    for (const dir of created.reverse()) {
      try { fs.rmdirSync(dir) }
      catch (cause) { if (!['ENOENT','ENOTEMPTY','EEXIST'].includes(cause.code)) failures.push(cause) }
    }
    if (failures.length) throw new AggregateError([error,...failures], 'Shotium runtime initialization failed')
    throw error
  }
  return result
}
