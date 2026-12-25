import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
const app = fileURLToPath(new URL('app.js', process.env.MIGAO_TEST_PACKAGE_URL || new URL('../../../',import.meta.url)))
const source = `export default class Fixture extends plugin {
 constructor(){ super({name:'fixture',event:'message',rule:[{reg:'^#fixture$',fnc:'replyFixture'}]}) }
 async replyFixture(e){ await e.reply('response'); return true }
 async init(){
  Bot.once('online', async () => {
   try {
    if(Bot.lifecycle.state !== 'ready') throw Error('not ready at online')
    const sent = [], closed = []
    const create = source => Bot.context.register({source,instance:'instance',id:'001'}, {
     capabilities:['text'], send:async request => {sent.push({source,...request});return {status:'sent',id:'sent-id'}}, close:()=>closed.push(source)
    })
    const a=create('a'), b=create('b')
    const event={type:'message',scene:'group',conversation:'001',sender:'user',id:'incoming',message:[{type:'text',text:'#fixture'}]}
    const results=await Promise.all([a.receive(event),b.receive(event)])
    const duplicate=await a.receive(event)
    await this.useConfig({value:1},{watch:false})
    process.send({type:'ready',port:Bot.server.address().port,results,duplicate,sent,state:Bot.lifecycle.state})
   } catch(e){process.send({type:'error',message:e.stack});await Bot.exit(1)}
  })
 }
}`
for (const mode of ['external', 'internal', ...Array.from({length:8},(_,i)=>'cycle-'+i)]) test(`full ${mode} entry: two accounts, real listeners, rules, replies and clean stop`, { timeout: 20000 }, async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'xmg full '))
  fs.mkdirSync(join(root, 'config'), { recursive: true })
  fs.mkdirSync(join(root, 'plugins/fixture'), { recursive: true })
  fs.writeFileSync(join(root, 'plugins/fixture/index.js'), source)
  fs.writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }))
  fs.writeFileSync(join(root, 'config/server.yaml'), 'port: 0\nurl: http://127.0.0.1/\n')
  fs.writeFileSync(join(root, 'config/plugins.yaml'), 'file_watch: false\nlog_level: off\n')
  fs.writeFileSync(join(root, 'config/groups.yaml'), 'default:\n  groupCD: 0\n  singleCD: 0\n  onlyReplyAt: 0\n')
  // Internal supervisor is checked separately; this invokes the same child entry with its mode.
  const child = fork(app, [], { cwd: tmpdir(), silent: true, env: { ...process.env, XMG_RUNTIME_DIR: root, JIULI_REDIS: 'memory', app_type: mode.startsWith('cycle-') ? 'external' : mode, ...(mode === 'internal' ? { JIULI_CHILD: '1' } : {}) } })
  let output = ''
  child.stderr.on('data', d => { output += d.toString() })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); fs.rmSync(root, { recursive: true, force: true }) })
  const exited = once(child, 'exit', { signal: t.signal })
  const ready = await Promise.race([once(child, 'message', { signal: t.signal }).then(([m])=>m), exited.then(result=>{throw Error('early exit '+result+' '+output)})])
  assert.equal(ready.type, 'ready', JSON.stringify(ready))
  assert.deepEqual(ready.results, [{status:'handled'},{status:'handled'}])
  assert.equal(ready.duplicate.reason, 'duplicate')
  assert.deepEqual(ready.sent.map(s=>s.source).sort(), ['a','b'])
  assert.equal(ready.sent.every(s=>s.target==='001'), true)
  const health = await fetch(`http://127.0.0.1:${ready.port}/health`).then(r=>r.json())
  assert.equal(health.state,'ready')
  assert.equal(health.runtime.accounts,2)
  if(mode === 'external') {
    const response=await fetch(`http://127.0.0.1:${ready.port}/exit`,{method:'POST',headers:{'x-migao-exit':'1'}})
    assert.equal(response.status,202)
  } else if(mode === 'cycle-0') {
    fs.writeFileSync(join(root,'config/server.yaml'),`port: ${ready.port}\n`)
    const stop=()=>{const cli=fork(app,['stop'],{silent:true,cwd:tmpdir(),env:{...process.env,XMG_RUNTIME_DIR:root,app_type:'stop'}});t.after(()=>{if(cli.exitCode===null)cli.kill('SIGKILL')});return once(cli,'exit',{signal:t.signal})}
    assert.deepEqual(await stop(),[0,null])
    assert.deepEqual(await stop(),[1,null])
  } else child.kill('SIGTERM')
  assert.deepEqual(await exited, [0,null], output)
  const batches = join(root,'data/framework/statistics/pending')
  assert.deepEqual(fs.existsSync(batches) ? fs.readdirSync(batches) : [], [])
})
