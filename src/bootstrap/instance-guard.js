import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { assertDataLayout } from './paths.js'

export function alive(file) {
  const stat = fs.lstatSync(file, {throwIfNoEntry:false})
  if (!stat) return false
  if (!stat.isFile()) throw Error('Invalid instance marker')
  const pid = Number(fs.readFileSync(file,'utf8'))
  if (!Number.isSafeInteger(pid) || pid < 1) throw Error('Invalid instance PID')
  try { process.kill(pid,0); return true }
  catch (error) { if (error.code === 'ESRCH') return false; throw error }
}

// flock is retained by the parent's open file description, including after
// the helper exits. Closing the descriptor or process death releases it.
export function lockDirectory(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY)
  try {
    const result = spawnSync('/usr/bin/flock', ['-n','3'], {stdio:['ignore','ignore','pipe',fd]})
    if (result.error) throw result.error
    if (result.status !== 0) throw Error('MiGao instance active or directory lock unavailable: '+dir)
    const held = fs.fstatSync(fd), current = fs.statSync(dir)
    if (held.dev !== current.dev || held.ino !== current.ino) throw Error('Directory replaced: '+dir)
    return () => fs.closeSync(fd)
  } catch (error) {
    fs.closeSync(fd)
    throw error
  }
}

export function acquireInstance(paths) {
  assertDataLayout(paths)
  fs.mkdirSync(paths.run,{recursive:true, mode:0o700})
  const unlockRun = lockDirectory(paths.run)
  const file = path.join(paths.run,'instance.pid')
  const meta = path.join(paths.run,"instance.json")
  let unlockData, marker, released = false
  const release = () => {
    if (released) return
    released = true
    process.off('exit',release)
    try {
      const current = fs.lstatSync(file,{throwIfNoEntry:false})
      if (marker && current?.ino===marker.ino && current.dev===marker.dev &&
          fs.readFileSync(file,'utf8')===String(process.pid)) { fs.unlinkSync(file); fs.rmSync(meta,{force:true}) }
    } finally {
      try { unlockData?.() } finally { unlockRun() }
    }
  }
  try {
    if (alive(file)) throw Error('MiGao instance already active')
    if (fs.existsSync(file)) fs.unlinkSync(file)
    if (!fs.existsSync(paths.data)) {
      // Never recreate the source during a migration cutover.
      assertDataLayout(paths)
      fs.mkdirSync(paths.data,{recursive:true,mode:0o700})
    }
    unlockData = lockDirectory(paths.data)
    assertDataLayout(paths)
    fs.writeFileSync(file,String(process.pid),{flag:'wx',mode:0o600})
    marker = fs.statSync(file)
    fs.rmSync(meta,{force:true})
    fs.writeFileSync(meta,JSON.stringify({pid:process.pid, stamp:processStamp(process.pid),
      mode:globalThis.start_type || 'external', root:fs.realpathSync(paths.root), data:fs.realpathSync(paths.data)}),
      {flag:'wx',mode:0o600})
    process.once('exit',release)
    return release
  } catch (error) { release(); throw error }
}

function processStamp(pid) {
  const line = fs.readFileSync('/proc/'+pid+'/stat','utf8')
  return line.slice(line.lastIndexOf(')')+2).split(' ')[19]
}
export function readInstance(paths) {
  const file = path.join(paths.run,'instance.pid')
  if (!alive(file)) return null
  const pid = Number(fs.readFileSync(file,'utf8'))
  const info = JSON.parse(fs.readFileSync(path.join(paths.run,'instance.json'),'utf8'))
  if (info.pid !== pid || info.stamp !== processStamp(pid) ||
      info.root !== fs.realpathSync(paths.root) || info.root !== fs.realpathSync('/proc/'+pid+'/cwd') ||
      info.data !== fs.realpathSync(paths.data) || !['external','pm2','internal'].includes(info.mode))
    throw Error('实例身份校验失败，拒绝操作')
  return info
}
