import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CountStore } from '../../../lib/core/count-store.js'
const previous=process.cwd(),workspace=await fs.mkdtemp(join(tmpdir(),'xmg-count-suite-'))
process.chdir(workspace)
after(async()=>{process.chdir(previous);await fs.rm(workspace,{recursive:true,force:true})})
test('durable count batches survive lost acknowledgements without double increments', async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'xmg-count-'))
  t.after(() => fs.rm(dir, { force: true, recursive: true }))
  const applied = new Set(), values = new Map(); let fail = true
  const client = { applyCountBatch: async (id, items) => {
    if (!applied.has(id)) { for (const [key, n] of items) values.set(key, (values.get(key) ?? 0) + n); applied.add(id) }
    if (fail) { fail = false; throw Error('lost reply') }
  } }
  const first = new CountStore(dir), buffer = new Map([['count', 3]])
  await assert.rejects(first.flush(buffer, client), /lost reply/)
  assert.equal(await first.pending(), 1)
  assert.equal(buffer.size, 0)
  const recovered = new CountStore(dir)
  buffer.set('count', 2)
  await Promise.all([recovered.flush(buffer, client), recovered.flush(buffer, client)])
  assert.equal(values.get('count'), 5)
  assert.equal(await recovered.pending(), 0)
})
test('memory TTL, batch validation and unsupported commands are explicit',async t=>{
 const {memoryRedis}=await import('../../../lib/core/redis.js')
 const redis=memoryRedis();t.after(()=>redis.quit())
 t.mock.timers.enable({apis:['Date'],now:100000})
 await redis.set('expiring','v',{EX:1});assert.equal(await redis.ttl('expiring'),1)
 t.mock.timers.tick(1001);assert.equal(await redis.get('expiring'),null);assert.equal(await redis.ttl('expiring'),-2)
 await redis.set('bad','not-an-integer')
 await assert.rejects(redis.applyCountBatch('invalid',[['good',1],['bad',1]]))
 assert.equal(await redis.get('good'),null)
 assert.throws(()=>redis.multi().notSupported(),/Unsupported/)
 assert.throws(()=>redis.notSupported(),/Unsupported/)
})
test('legacy count keys use receipt date and preserve total across midnight and accounts',async t=>{
 const {PluginsLoader}=await import('../../../lib/core/loader.js')
 const {default:cfg}=await import('../../../lib/core/config/index.js')
 const moment=(await import('moment')).default
 const previous=cfg.getPerf;cfg.getPerf=()=>({count_flush_ms:100000})
 t.after(()=>{cfg.getPerf=previous})
 const loader=new PluginsLoader(),date=new Date(2026,0,1,23,59,59).getTime()
 t.mock.timers.enable({apis:['Date'],now:date})
 loader.pushCount({self_id:'a',user_id:'u'},'send')
 const day1=moment().format('YYYY:MM:DD');t.mock.timers.tick(2000)
 const day2=moment().format('YYYY:MM:DD');loader.pushCount({self_id:'b',user_id:'u'},'send')
 assert.equal(loader.countBuffer.get('Yz:count:send:msg:total:total'),2)
 assert.equal(loader.countBuffer.get('Yz:count:send:msg:total:'+day1),1)
 assert.equal(loader.countBuffer.get('Yz:count:send:msg:total:'+day2),1)
 assert.equal(loader.countBuffer.get('Yz:count:send:msg:bot:a:total'),1)
 clearTimeout(loader.countTimer);loader.countBuffer.clear();await loader.stop()
})
