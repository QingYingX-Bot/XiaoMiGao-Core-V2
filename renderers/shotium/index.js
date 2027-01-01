import fs from 'node:fs'
import { paths } from './lib/paths.js'
import { fork } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import Renderer from '../../lib/render/Renderer.js'
import { stopChild } from '../../lib/core/process-child.js'
function workerAlive(child) {
  return !!child?.pid && child.exitCode == null && child.signalCode == null
}
const containerAttribute=/<[^>]*\sid\s*=\s*(?:"container"|'container'|container(?=[\s/>]))/i
function captureSelector(data,html){
  if(data.selector)return data.selector
  // 包装模板（例如只含 {{@renderedHtml}} 的模板）的 #container 只出现在渲染结果里。
  const markup=[html,data.__preparedTpl?.html,data.renderedHtml,data.documentHtml]
  return markup.some(value=>typeof value==='string'&&containerAttribute.test(value)) ? '#container' : 'body'
}
function validScale(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0.01 && value <= 8
}

/** Each backend owns an isolated native engine process; no shared singleton is stopped. */
export class ShotiumBackend {
  id = 'shotium'
  type = 'image'
  support_script = false
  capabilities = ['image', 'png', 'jpeg', 'webp', 'tiles', 'static-html']
  pending = new Map()
  sequence = 0
  closed = false
  lastStats = null
  constructor(config = {}) {
    this.config = config; this.starts=[]; this.engine=null
    for(const value of [config.cache?.enabled,config.log?.enabled,config.html?.retain,config.debug?.enabled])if(value!==undefined&&typeof value!=='boolean')throw Error('Invalid Shotium boolean option')
    for(const n of [config.timeout ?? 15000,config.worker?.max_restarts ?? 3,config.worker?.restart_window ?? 60000])if(!Number.isSafeInteger(n)||n<1)throw Error('Invalid Shotium limits')
    if(config.scale!==undefined&&!validScale(config.scale))throw Error('Invalid Shotium scale')
  }
  status(){return {running:!!this.child, pending:this.pending.size, runtime:this.paths?.session, engine:this.engine, closed:this.closed}}
  log(text){if(this.config.log?.enabled===false)return;const file=path.join(this.paths.logs,new Date().toISOString().slice(0,10)+'.log');try{if(!fs.existsSync(file)||fs.statSync(file).size<1048576)fs.appendFileSync(file,String(text).slice(0,4096)+'\n')}catch{}}

  start() {
    if (this.closed) throw new Error('Shotium disposed')
    if (this.child) return this.child
    this.paths ??= paths(this.config)
    this.starts=this.starts.filter(t=>Date.now()-t<(this.config.worker?.restart_window ?? 60000))
    if(this.starts.length >= (this.config.worker?.max_restarts ?? 3)+1)throw Error('Shotium restart limit exceeded')
    this.starts.push(Date.now())
    const child = fork(new URL('./worker.mjs', import.meta.url), [], {cwd:this.paths.session,env:{...process.env,TMPDIR:this.paths.tmp,TMP:this.paths.tmp,TEMP:this.paths.tmp,MIGAO_SHOTIUM_CACHE:this.config.cache?.enabled===false?'':this.paths.cache},serialization:'advanced', stdio:['ignore','ignore','pipe','ipc']})
    this.child = child
    child.stderr.on('data', data => this.log(data))
    const fail = () => {
      if (this.child === child && !workerAlive(child)) {this.child = undefined;this.engine=null}
      for (const [id,item] of this.pending) if(item.child===child){clearTimeout(item.timer);item.reject(new Error('Shotium worker stopped'));this.pending.delete(id)}
      this.log('Worker stopped')
    }
    child.once('error', fail); child.once('exit', fail)
    child.on('message', message => {
      if(message.ready){if(this.child===child)this.engine=message.ready;return}
      const item=this.pending.get(message.id); if(!item||item.child!==child)return
      clearTimeout(item.timer);this.pending.delete(message.id)
      if(message.error)item.reject(new Error(message.error));else item.resolve(message.result)
    })
    return child
  }
  render(name, data) {
    return Renderer.withTpl(name, data, async () => {
      if(this.closed)throw new Error('Shotium disposed')
      const type=data.imgType || 'png'
      if(data.imgType&&!['png','jpeg','webp'].includes(type))throw Error('Unsupported Shotium image format')
      const html=Renderer.readTpl(data.tplFile)
      if(!html || /<script\b/i.test(html) || /<script\b/i.test(String(data.documentHtml || '')))return false
      const scale = data.scale ?? this.config.scale
      if(scale!==undefined&&!validScale(scale))throw Error('Invalid Shotium scale')
      // PNG 是无损格式，Shotium 不接受 quality；仅 JPEG/WebP 透传。
      const quality=type==='png' ? undefined : data.quality
      const child=this.start(),id=++this.sequence
      const file=Renderer.dealTpl(name,{...data,__renderOutputDir:this.paths.html});if(!file)return false
      const options={file:path.resolve(file),allowFileAccess:true,type,
        selector:captureSelector(data,html),
        pageGotoParams:{timeout:this.config.timeout ?? 15000},
        ...(quality == null ? {} : {quality}),
        ...(scale === undefined ? {} : {scale}),
        ...(data.viewport === undefined ? {} : {viewport:data.viewport}),
        ...(data.expandViewport === undefined ? {} : {expandViewport:data.expandViewport}),
        ...(data.omitBackground === undefined ? {} : {omitBackground:data.omitBackground})}
      if(data.multiPage)options.tile={height:data.multiPageHeight || 4000}
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('Shotium render deadline exceeded'));void stopChild(child).catch(()=>{})},(this.config.timeout ?? 15000)+2000)
        this.pending.set(id,{resolve,reject,timer,child})
        child.send({id,options,multiPage:!!data.multiPage},error=>{if(error){clearTimeout(timer);this.pending.delete(id);reject(error)}})
      }).then(payload=>{
        const result=Array.isArray(payload)?payload:(payload?.images ?? payload?.image ?? payload)
        if(payload && !Array.isArray(payload) && payload.stats) this.lastStats=payload.stats
        if(payload?.stats && result && typeof result==='object'){
          try{Object.defineProperty(result,'__renderStats',{value:payload.stats,configurable:true})}catch{}
        }
        if(this.config.debug?.enabled){for(const [i,img] of (Array.isArray(result)?result:[result]).entries())fs.writeFileSync(path.join(this.paths.output,`${Date.now()}-${id}-${i}.${type}`),img)}
        return result
      }).finally(()=>{if(!this.config.html?.retain)fs.rmSync(file,{force:true})})
    })
  }
  async restart() {
    if (this.closed) throw new Error('Shotium disposed')
    for (const [id,item] of this.pending) {
      clearTimeout(item.timer)
      item.reject(new Error('Shotium restarting'))
      this.pending.delete(id)
    }
    const child = this.child
    if (child?.connected) {
      try { child.send({stop:true}) } catch {}
    }
    if (workerAlive(child)) await stopChild(child, 1200, 500)
    const old = this.paths
    this.child = undefined
    this.engine = null
    this.starts = []
    this.paths = paths(this.config)
    if (old && old.session !== this.paths.session && !this.config.html?.retain) {
      try { fs.rmSync(old.session, { recursive: true, force: true }) } catch {}
    }
    this.start()
    return true
  }
  async dispose() {
    this.closed = true
    const child = this.child
    const errors = []
    if (child?.connected) {
      try { child.send({stop:true}, error => { if (error) this.log('Worker IPC closed') }) }
      catch (error) { errors.push(error) }
    }
    // IPC failure does not establish that the worker exited.
    if (workerAlive(child)) {
      try { await stopChild(child, 1200, 500) }
      catch (error) { errors.push(error) }
    }
    if (workerAlive(child)) {
      errors.push(Error('Shotium worker still running, retained session ' + this.paths?.session))
    } else if (this.paths && !this.config.html?.retain) {
      try { fs.rmSync(this.paths.session, {recursive:true, force:true}) }
      catch (error) { errors.push(error) }
    }
    if (errors.length) throw new AggregateError(errors, errors.map(e=>e.message).join(' / '))
  }
}
export default function create(config={}) {
  if(config.enabled===false)return false
  try {createRequire(import.meta.url).resolve('@pixel.js/shotium')}catch{return false}
  return new ShotiumBackend(config)
}
