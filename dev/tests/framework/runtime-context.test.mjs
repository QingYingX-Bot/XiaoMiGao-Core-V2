import test from 'node:test'
import assert from 'node:assert/strict'
import { RuntimeContext } from '../../../lib/core/runtime-context.js'
const ref = (source = 'a') => ({ source, instance: 'test', id: '001' })
const input = (id = '1') => ({ type: 'message', scene: 'group', conversation: '001', sender: '001', id, message: [{ type: 'text', text: 'hello' }] })
const services = dispatch => ({ config: {}, logger: {}, storage: () => {}, renderer: {}, ready: () => true, dispatch })
test('accounts with same ID isolate replies, capabilities, duplicate delivery and original messages', async () => {
  const sends = []
  const ctx = new RuntimeContext(services(async e => { await e.reply(e.message); e.__handled = true }))
  const a = ctx.register(ref(), { capabilities: ['text'], send: async r => { sends.push(['a', r]); return { status: 'sent', id: '1' } } })
  const b = ctx.register(ref('b'), { capabilities: [], send: async () => { throw Error('must not send') } })
  const e = input()
  assert.equal((await a.receive(e)).status, 'handled')
  assert.equal((await a.receive(e)).reason, 'duplicate')
  assert.equal((await b.receive(e)).status, 'handled')
  assert.equal(sends.length, 1)
  assert.deepEqual(e, input())
  await a.unregister()
  assert.equal((await a.send({ scene: 'group', target: 'x', message: [] })).reason, 'account offline')
  assert.equal(ctx.status().accounts, 1)
  await ctx.close()
  assert.equal(ctx.status().accounts, 0)
})
test('session ordering, bounded admission, pause and drain preserve already admitted replies', async () => {
  let release; const order = []
  const ctx = new RuntimeContext(services(async e => {
    if (e.message_id === '1') await new Promise(r => { release = r })
    order.push(e.message_id); await e.reply('ok'); e.__handled = true
  }), 2)
  ctx.register(ref('unused'), { capabilities: [], send: async () => ({ status: 'unsupported' }) })
  const a = ctx.register(ref(), { capabilities: ['text'], send: async () => ({ status: 'sent' }), close: () => order.push('close') })
  const first = a.receive(input('1')), second = a.receive(input('2'))
  assert.equal((await a.receive(input('3'))).reason, 'overloaded')
  await new Promise(r => setImmediate(r))
  const closing = ctx.close()
  release()
  await Promise.all([first, second, closing])
  assert.deepEqual(order, ['1', '2', 'close'])
  assert.equal(ctx.status().counters.sent, 2)
  assert.equal((await a.receive(input('4'))).status, 'rejected')
})
test('send failures and unknown delivery never auto retry or increment sent',async()=>{
 const ctx=new RuntimeContext(services(async()=>{}));let attempts=0
 const a=ctx.register(ref(),{capabilities:['text'],send:async()=>{attempts++;throw Error('secret should not enter status')}})
 const request={scene:'group',target:'g',message:[{type:'text',text:'x'}]}
 assert.equal((await a.send(request)).status,'unknown');assert.equal(attempts,1)
 assert.equal(ctx.status().counters.sent,0);assert.equal(ctx.status().counters.sendUnknown,1)
 assert.equal(JSON.stringify(ctx.status()).includes('secret'),false)
 await ctx.close()
})
test('MiGao unregister removes resource ownership after repeated connections',async()=>{
 const ctx=new RuntimeContext(services(async()=>{}))
 for(let i=0;i<100;i++)await ctx.register(ref(),{capabilities:[],send:async()=>({status:'sent'})}).unregister()
 assert.equal(ctx.status().accounts,0);assert.equal(ctx.resources.size,0);await ctx.close()
})
test('MiGao distinct event types retain routing fields and do not share deduplication',async()=>{
 const seen=[];const ctx=new RuntimeContext(services(async e=>{seen.push(e);e.__handled=true}))
 const account=ctx.register(ref(),{capabilities:[],send:async()=>({status:'sent'})})
 await account.receive(input())
 const result=await account.receive({...input(),type:'request',action:'friend',subtype:'add'})
 assert.equal(result.status,'handled');assert.equal(seen[1].request_type,'friend');assert.equal(seen[1].sub_type,'add')
 await ctx.close()
})
test('MiGao shutdown waits for proactive sends before closing the driver',async()=>{
 let release;const order=[];const ctx=new RuntimeContext(services(async()=>{}))
 const account=ctx.register(ref(),{capabilities:['text'],send:()=>new Promise(r=>{release=()=>{order.push('sent');r({status:'sent'})}}),close:()=>order.push('closed')})
 const sending=account.send({scene:'group',target:'g',message:[{type:'text',text:'hello'}]})
 const closing=ctx.close();await new Promise(r=>setImmediate(r));assert.deepEqual(order,[])
 release();await Promise.all([sending,closing]);assert.deepEqual(order,['sent','closed'])
})
test('account unregister drains its proactive send before driver disposal',async()=>{
 const {RuntimeContext}=await import('../../../lib/core/runtime-context.js')
 const runtime=new RuntimeContext({config:{},logger:{},storage:()=>null,renderer:{},dispatch:async()=>{},ready:()=>true})
 let release,closed=false
 const account=runtime.register({source:'s',instance:'i',id:'a'},{capabilities:['text'],send:()=>new Promise(r=>release=()=>r({status:'sent'})),close(){closed=true}})
 const sending=account.send({scene:'private',target:'u',message:[{type:'text',text:'test'}]}),closing=account.unregister()
 await new Promise(r=>setImmediate(r));assert.equal(closed,false)
 release();await Promise.all([sending,closing]);assert.equal(closed,true);assert.equal(runtime.resources.size,0);await runtime.close()
})

test('closeout: graceful account unregister drains queued events and replies before replacement',async()=>{
 let release;const sent=[]
 const ctx=new RuntimeContext(services(async e=>{if(e.message_id==='first')await new Promise(r=>release=r);await e.reply('ok');e.__handled=true}))
 const driver={capabilities:['text'],send:async r=>{sent.push(r);return {status:'sent'}}}
 const a=ctx.register(ref(),driver)
 const first=a.receive({...input(),id:'first'}),second=a.receive({...input(),id:'second'})
 await new Promise(r=>setImmediate(r));const closing=a.unregister()
 assert.throws(()=>ctx.register(ref(),driver),/registered/)
 assert.equal((await a.receive({...input(),id:'third'})).status,'rejected')
 assert.equal((await a.send({scene:'private',target:'u',message:[]})).status,'failed')
 release();assert.equal((await first).status,'handled');assert.equal((await second).status,'handled')
 await closing;assert.equal(sent.length,2)
 await ctx.register(ref(),driver).unregister();await ctx.close()
})
test('closeout: forced account removal rejects an admitted late reply',async()=>{
 let release,result;const ctx=new RuntimeContext(services(async e=>{await new Promise(r=>release=r);result=await e.reply('late')}))
 const a=ctx.register(ref(),{capabilities:['text'],send:async()=>{throw Error('must not send')}})
 const event=a.receive(input());await new Promise(r=>setImmediate(r));const close=a.unregister({force:true});release()
 await event;await close;assert.equal(result.status,'failed');await ctx.close()
})
