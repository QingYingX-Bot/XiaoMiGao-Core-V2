#!/usr/bin/env node
// Read-only reconciliation inventory. Never modifies a journal or database.
import { runtimePaths } from '../../bootstrap/paths.js'
import fs from 'node:fs/promises'
import path from 'node:path'
const dir=path.resolve(process.argv[2] || runtimePaths().pending)
for(const file of (await fs.readdir(dir).catch(e=>{if(e.code==='ENOENT')return [];throw e})).filter(name=>name.endsWith('.json')).sort()){
 try{
  const batch=JSON.parse(await fs.readFile(path.join(dir,file),'utf8'))
  console.log(JSON.stringify({file,id:batch.id,backend:batch.backend ?? 'legacy-unbound',created:batch.created,ageDays:(Date.now()-batch.created)/86400000,items:batch.items}))
 }catch(error){console.error(file,error.message);process.exitCode=1}
}
