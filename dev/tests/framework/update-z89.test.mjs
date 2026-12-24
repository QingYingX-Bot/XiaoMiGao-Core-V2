import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {buildDigest} from '../../../src/bootstrap/build.js'

const previous=process.cwd()
const root=fs.mkdtempSync(path.join(os.tmpdir(),'migao-updates-'))
process.chdir(root)
test.after(()=>{process.chdir(previous);fs.rmSync(root,{recursive:true,force:true});delete globalThis.Bot})
globalThis.Bot={fsStat:async()=>true,makeLog(){},makeForwardArray:x=>x}
const {default:Update}=await import('../../../plugins/system/update.js')

function fixture(settings={}) {
  const calls=[], replies=[]
  const u=new Update({msg:settings.message||'#更新',isMaster:true,user_id:1,self_id:2})
  u.directory=()=>root
  u.reply=async m=>replies.push(m)
  u.getLog=async()=>''
  u.getTime=async()=>'test'
  u.restart=()=>calls.push('restart')
  u.exec=async (cmd,plugin)=>{
    const command=Array.isArray(cmd)?cmd.join(' '):cmd
    calls.push(command)
    if(settings.fail && command.includes(settings.fail)) return {error:Error('fixture'),stdout:''}
    if(command.includes('status --porcelain'))return {stdout:settings.dirty||''}
    if(command.includes('symbolic-ref'))return {stdout:'main'}
    if(command.includes('--verify HEAD'))return {stdout:(calls.some(c=>c.startsWith('git pull'))?'b':'a').repeat(40)}
    if(command.startsWith('git diff'))return {stdout:'package.json'}
    return {stdout:''}
  }
  return {u,calls,replies}
}

test('Z85 refuse staged, modified and untracked files before any mutation',async()=>{
  for(const dirty of [' M package.json','M  pnpm-workspace.yaml','?? new.js']) {
    const {u,calls}=fixture({dirty})
    for(const plugin of ['','demo-plugin'])assert.equal(await u.runUpdate(plugin),false)
    assert.ok(calls.every(c=>c.includes('status --porcelain')))
  }
  const {u,calls}=fixture({dirty:' M local'})
  await u.updateAll()
  assert.equal(calls.length,1)
})
test('Z85 force requires confirmation and recovery, no reset or branch switch',async()=>{
  const {u,calls}=fixture({message:'#强制更新demo'})
  assert.equal(await u.runUpdate('demo-plugin'),false)
  assert.ok(!calls.some(c=>c.startsWith('git pull')))
  assert.equal(await u.runUpdate('demo-plugin'),true)
  assert.ok(calls.some(c=>c.startsWith('git branch migao-recovery/')))
  assert.ok(calls.some(c=>c.startsWith('git pull --ff-only')))
  assert.ok(!calls.some(c=>/reset|checkout|pull --rebase/.test(c)))
})
test('Z86 dependency and build errors block restart, install precedes build',async()=>{
  for(const fail of ['git pull','pnpm install','pnpm build']){
    const {u,calls}=fixture({fail})
    await u.update()
    assert.ok(calls.some(c=>c.startsWith(fail)))
    assert.ok(!calls.includes('restart'))
    if(fail==='pnpm build')assert.ok(calls.findIndex(c=>c.startsWith('pnpm install'))<calls.indexOf('pnpm build'))
  }
})
test('Z86 verified release uses production dependencies without building',async()=>{
  for(const dir of ['src','lib'])fs.mkdirSync(dir)
  fs.writeFileSync('tsconfig.json','{}')
  fs.writeFileSync('lib/index.js','ok')
  fs.writeFileSync('package.json',JSON.stringify({migaoBuild:buildDigest(root)}))
  const {u,calls}=fixture()
  await u.update()
  assert.ok(calls.some(c=>c.includes('--prod')))
  assert.ok(!calls.includes('pnpm build'))
  assert.equal(calls.at(-1),'restart')
  fs.writeFileSync('lib/index.js','changed')
  const invalid=fixture()
  await assert.rejects(invalid.u.runUpdate(),/预编译/)
  assert.ok(!invalid.calls.includes('restart'))
})

test('Z86 mixed batch suppresses restart after a plugin failure',async t=>{
  fs.mkdirSync('plugins/fixture',{recursive:true})
  const {u,calls}=fixture()
  const run=Update.prototype.runUpdate
  t.after(()=>{Update.prototype.runUpdate=run})
  Update.prototype.runUpdate=async function(plugin){this.isUp=!plugin;return !plugin}
  assert.equal(await u.updateAll(),false)
  assert.ok(!calls.includes('restart'))
})
test('Z88 built-in installation honors the external plugin root',async t=>{
  const {default:Install}=await import('../../../plugins/system/install.js')
  const before=process.env.MIGAO_PLUGINS_DIR
  process.env.MIGAO_PLUGINS_DIR='external plugins'
  const old=Bot.fsStat
  t.after(()=>{Bot.fsStat=old;if(before===undefined)delete process.env.MIGAO_PLUGINS_DIR;else process.env.MIGAO_PLUGINS_DIR=before})
  Bot.fsStat=async file=>file.endsWith('package.json')
  const instance=new Install()
  instance.e={isMaster:true,msg:'#安装插件 https://example.invalid/fixture.git'}
  instance.reply=async()=>{}
  const commands=[]
  instance.exec=async(cmd,plugin)=>{commands.push([cmd,plugin]);return {}}
  instance.restart=()=>{}
  await instance.install()
  assert.equal(commands[0][0].at(-1),path.join(root,'external plugins/fixture'))
  assert.deepEqual(commands[1],['pnpm install','fixture'])
})
