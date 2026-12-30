import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CountStore } from '../../../lib/storage/count-store.js'
import { ConnectionRegistry } from '../../../lib/core/accounts/connections.js'
import { LevelStorage } from '../../../lib/storage/level.js'
const previous = process.cwd(), root = await fs.mkdtemp(join(tmpdir(), 'migao-kt-'))
process.chdir(root)
after(async () => { process.chdir(previous); await fs.rm(root, { recursive: true, force: true }) })
test('timed out connection callers share a bounded result; late completion is disposed before retry', async () => {
  const registry = new ConnectionRegistry(); let release, closed = 0, loads = 0, resource = false
  const driver = { id: 'slow', load() { loads++; return new Promise(r => release = () => {resource = true; r()}) }, stop() { closed++; resource = false } }
  const a = registry.load(driver, 20), b = registry.load(driver, 20)
  assert.equal(a, b); assert.equal(await a, false); assert.equal(await b, false)
  assert.equal(await registry.load(driver, 20), false); assert.equal(loads, 1)
  release(); await new Promise(r => setImmediate(r)); assert.equal(closed, 2); assert.equal(resource, false)
  driver.load = () => { loads++ }
  assert.equal(await registry.load(driver, 20), true)
  await registry.stop(); assert.equal(closed, 3); assert.equal(resource, false)
})
test('persistent journals cannot be consumed by a memory or different Redis backend', async () => {
  const store = new CountStore(join(root, 'journal')), buffer = new Map([['count', 7]])
  await assert.rejects(store.flush(buffer, {storageIdentity:'redis-a', applyCountBatch(){throw Error('offline')}}))
  let calls = 0
  for (const storageIdentity of ['memory', 'redis-b']) await assert.rejects(store.flush(new Map(), {storageIdentity, applyCountBatch(){calls++}}), /backend mismatch/)
  assert.equal(calls, 0); assert.equal(await store.pending(), 1)
  await store.flush(new Map(), {storageIdentity:'redis-a', applyCountBatch(){calls++}})
  assert.equal(calls, 1); assert.equal(await store.pending(), 0)
})
test('Level migration retains originals on failure and persists recursive maps with rollback', async () => {
  const storage = new LevelStorage(), dir = join(root, 'legacy')
  await fs.mkdir(join(dir, 'nested/deep'), {recursive:true}); await fs.writeFile(join(dir, 'nested/deep/value'), '7')
  await assert.rejects(storage.importMap(dir, {set(){throw Error('disk failure')}}), /disk failure/)
  assert.equal(await fs.readFile(join(dir, 'nested/deep/value'), 'utf8'), '7')
  const map = await storage.getMap(dir)
  assert.equal(map.get('nested').get('deep').get('value'), 7)
  const put = map.db.put.bind(map.db); map.db.put = async()=>{throw Error('disk failure')}
  await assert.rejects(map.get('nested').get('deep').set('value', 8), /disk failure/)
  assert.equal(map.get('nested').get('deep').get('value'), 7)
  map.db.put = put; await map.get('nested').get('deep').set('value', 9); await map.close()
  const reopened = await storage.getMap(dir)
  assert.equal(reopened.get('nested').get('deep').get('value'), 9); await reopened.close()
})
test('MiGao public API exposes native classes without JiuLi aliases', async()=>{
  const current = await import('migao'), core = await import('migao/core')
  assert.equal(current.JiuLiPlugin, undefined)
  assert.equal(core.JiuLiBot, undefined)
  assert.equal(current.renderService, core.renderService)
  assert.equal(typeof current.MiGaoPlugin, 'function')
  assert.equal(typeof core.MiGaoBot, 'function')
})
test('renderer admission is bounded and drains all queued work', async()=>{
  const { RendererLoader } = await import('../../../lib/render/service.js')
  const service = new RendererLoader({concurrency:1, maxPending:2}); service.loaded=true
  let release, calls=0, closed=0
  service.renderRequest = async()=>{calls++; if(calls===1)await new Promise(r=>release=r); return Buffer.from('image')}
  service.renderers.set('test',{id:'test',type:'image',render(){},dispose(){closed++}})
  const first=service.render('a',{}),second=service.render('b',{})
  await assert.rejects(service.render('c',{}),/overloaded/)
  assert.equal(calls,1);release();await Promise.all([first,second]);await service.stop()
  assert.equal(calls,2);assert.equal(closed,1);assert.equal(service.status().pending,0)
  await assert.rejects(service.render('d',{}),/stopping/)
})
test('directory sync failure after journal rename does not enqueue the same deltas twice',async t=>{
 const dir=join(root,'sync-failure'),store=new CountStore(dir),buffer=new Map([['count',3]])
 const original=fs.open;let total=0
 const client={applyCountBatch:async(_id,items)=>{for(const [,value]of items)total+=value}}
 const mocked=t.mock.method(fs,'open',async(file,...args)=>file===dir ? {sync:async()=>{throw Error('directory sync failed')},close:async()=>{}} : original(file,...args))
 await assert.rejects(store.flush(buffer,client),/directory sync failed/)
 assert.equal(buffer.size,0);assert.equal(await store.pending(),1)
 mocked.mock.restore();await store.flush(buffer,client)
 assert.equal(total,3);assert.equal(await store.pending(),0)
})
test('late callbacks cannot reuse a finished mutation queue reentrancy token',async()=>{
 const {MutationQueue}=await import('../../../lib/core/mutation-queue.js'),queue=new MutationQueue(),order=[]
 let releaseLate,releaseBusy,late
 const gate=new Promise(r=>releaseLate=r)
 await queue.run('owner',async()=>{late=(async()=>{await gate;await queue.run('owner',async()=>order.push('late'))})()})
 const busy=queue.run('owner',async()=>{order.push('busy');await new Promise(r=>releaseBusy=r);order.push('finished')})
 await new Promise(r=>setImmediate(r));releaseLate();await new Promise(r=>setImmediate(r));assert.deepEqual(order,['busy'])
 releaseBusy();await Promise.all([busy,late]);assert.deepEqual(order,['busy','finished','late'])
})

test('closeout: hanging initialization receives cancellation and stop even without settlement',async()=>{
 const registry=new ConnectionRegistry();let stopped=0,signal
 const driver={id:'hang',load(s){signal=s;return new Promise(()=>{})},stop(){stopped++}}
 assert.equal(await registry.load(driver,5),false)
 await assert.rejects(registry.stop(),/cleanup failed/)
 assert.equal(signal.aborted,true);assert.equal(stopped,1)
 await assert.rejects(registry.stop());assert.equal(stopped,1)
})
test('closeout: late acquisition is cleaned after early driver cancellation',async()=>{
 const registry=new ConnectionRegistry();let release,stopped=0
 const driver={id:'late',load(){return new Promise(r=>release=r)},stop(){stopped++}}
 await registry.load(driver,5)
 const closing=registry.stop();await new Promise(r=>setImmediate(r));assert.equal(stopped,1)
 release();await closing;await new Promise(r=>setImmediate(r));assert.equal(stopped,2)
})
test('closeout: detached nested maps cannot resurrect deleted or replaced parent values',async()=>{
 const storage=new LevelStorage(),dir=join(root,'stale');let map=await storage.getMap(dir)
 for(const action of ['delete','replace','clear','nested']){
  const leaf=new Map([['v',1]]),branch=new Map([['leaf',leaf]])
  await map.set('parent',branch)
  if(action==='delete')await map.delete('parent')
  if(action==='replace')await map.set('parent',new Map([['new',2]]))
  if(action==='clear')await map.clear()
  if(action==='nested')await branch.delete('leaf')
  await assert.rejects(leaf.set('v',9),/Detached/)
  await assert.rejects(leaf.delete('v'),/Detached/)
  await assert.rejects(leaf.clear(),/Detached/)
  await map.close();map=await storage.getMap(dir)
  if(action==='delete'||action==='clear')assert.equal(map.has('parent'),false)
  if(action==='replace')assert.equal(map.get('parent').get('new'),2)
  if(action==='nested')assert.equal(map.get('parent').has('leaf'),false)
 }
 await map.close()
})
