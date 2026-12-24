import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'

/** Remove only this isolated test's instance root, after all its workers/sessions stop. */
export function removeShotiumTestRuntime(backend) {
 if (!backend.paths) return
 const cwd=process.cwd()
 assert.equal(path.dirname(cwd),os.tmpdir())
 assert.match(path.basename(cwd),/^migao-/)
 const instance=(process.env.MIGAO_PROCESS_NAME || 'MiGao').replace(/[^\w-]/g,'_')+'-'+createHash('sha256').update(cwd).digest('hex').slice(0,12)
 const expected=path.join(fileURLToPath(new URL('../../../renderers/shotium/runtime/',import.meta.url)),instance)
 assert.equal(backend.paths.root,expected)
 assert.equal(backend.closed,true)
 assert.ok(!backend.child || backend.child.exitCode!==null || backend.child.signalCode!==null)
 if (!fs.existsSync(expected)) return
 assert.equal(fs.lstatSync(expected).isSymbolicLink(),false)
 assert.deepEqual(fs.readdirSync(path.join(expected,'sessions')),[])
 fs.rmSync(expected,{recursive:true})
 assert.equal(fs.existsSync(expected),false)
}

export async function finishFixture(...steps) {
 const errors=[]
 for(const step of steps) {
  try { await step() } catch (error) { errors.push(error) }
 }
 if(errors.length) throw new AggregateError(errors,'Fixture cleanup failed')
}
