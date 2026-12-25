import { createHash } from 'node:crypto'
import { appIndex, processName } from '../bootstrap/instance-config.js'
import { isDeepStrictEqual } from 'node:util'
/**
 * 一键内存优化的配置读写。
 *
 * 只动两处用户配置，逐行替换以保留原有注释：
 *   config/core.yaml              → max_old_space_size（V8 老生代上限，MB）
 *   config/renderers/puppeteer.yaml     → idleTime / restartNum（浏览器释放）
 *
 * 上限值由 CLI 注入子进程的 NODE_OPTIONS（Node 运行中无法改），见 migao.mjs 的 applyNodeOptions。
 */
import { assertMigrated, configRoot } from '../bootstrap/config-layout.js'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import YAML from 'yaml'

/** 一键优化的推荐值：上限 512MB、空闲 10 分钟关浏览器、50 张截图重启浏览器 */
export const TUNE_DEFAULTS = { heap: 512, idle: 10, restartNum: 50 }

/** 框架的原始默认值：没有备份可还原时写回这些（与 defaults 一致） */
export const TUNE_ORIGINAL = { heap: 0, idle: 30, restartNum: 100, pm2Memory: '512M' }

const BOT_DEFAULT = fileURLToPath(new URL('../../defaults/core.yaml', import.meta.url))
const RENDER_DEFAULT = fileURLToPath(new URL('../../defaults/renderers/puppeteer.yaml', import.meta.url))
function files(root) {
  assertMigrated(configRoot(root))
  return ['core.yaml','renderers/puppeteer.yaml','pm2.yaml'].map(name => path.join(configRoot(root),name))
}

/** 读顶层键的数值（容忍引号与行尾注释），读不到返回 undefined */
export function readNumber(text, key) {
  const m = new RegExp(`^${key}\\s*:\\s*([^\\s#]+)`, 'm').exec(text)
  if (!m) return undefined
  const n = Number(String(m[1]).replace(/['"]/g, ''))
  return Number.isFinite(n) ? n : undefined
}

/** 改值：已有该键就替换（保留行尾注释），没有就追加；返回新文本 */
export function setNumber(text, key, value) {
  const re = new RegExp(`^(${key}\\s*:\\s*)([^\\s#]+)(.*)$`, 'm')
  if (re.test(text)) return text.replace(re, (_, head, _old, tail) => `${head}${value}${tail}`)
  return `${text}${text.endsWith('\n') || !text ? '' : '\n'}${key}: ${value}\n`
}

/** 读当前值；文件不存在时返回 undefined，便于 CLI 显示「未配置」 */
export function readTune(root = process.cwd(), opts = {}) {
  const [BOT, RENDER, PM2] = files(root)
  pm2Target(PM2,opts.name ?? processName())
  const read = p => {
    try {
      return fs.readFileSync(path.resolve(root, p), 'utf8')
    } catch {
      return ''
    }
  }
  const bot = read(BOT)
  const render = read(RENDER)
  return {
    heap: readNumber(bot, 'max_old_space_size'),
    idle: readNumber(render, 'idleTime'),
    restartNum: readNumber(render, 'restartNum'),
  }
}

/** 确保用户配置存在：首次启动前也能直接调；缺失时从 default 复制 */
function ensureFile(root, file, def, changes) {
  const full = path.resolve(root, file)
  if (fs.existsSync(full)) return full
  const defFull = path.resolve(root, def)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  if (fs.existsSync(defFull)) {
    fs.copyFileSync(defFull, full)
    changes.push(`生成 ${file}（复制自默认配置）`)
  } else {
    fs.writeFileSync(full, '')
    changes.push(`生成空文件 ${file}`)
  }
  return full
}

/** 备份后缀：首次优化时保存原文件，便于 --revert 逐字节还原 */
const BAK = '.tune-bak'

// A receipt exists only for a file actually tuned. Keep it on failed recovery.
const receipt = backup => backup + '.sha256'
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const recorded = backup => fs.existsSync(backup) || fs.existsSync(receipt(backup))
function backupStatus(backup) {
  if (!recorded(backup)) return 'unused'
  if (!fs.existsSync(backup)) return 'missing'
  if (fs.existsSync(receipt(backup)) && fs.readFileSync(receipt(backup),'utf8') !== digest(backup))
    return 'damaged'
  return 'ready'
}
function backupOnce(file, bak = file + BAK) {
  const status = backupStatus(bak)
  if (status === 'ready') return false
  if (status !== 'unused') throw Error('请先处理异常调优备份 ' + bak)
  fs.copyFileSync(file, bak, fs.constants.COPYFILE_EXCL)
  fs.writeFileSync(receipt(bak), digest(bak), {flag:'wx',mode:0o600})
  return true
}

function consumed(backup) {
  fs.rmSync(receipt(backup), {force:true})
  fs.rmSync(backup)
}

function pm2Target(file, name) {
  if (!fs.existsSync(file)) return
  const original = fs.readFileSync(file,'utf8')
  const doc = YAML.parseDocument(original)
  if (doc.errors.length) throw Error('Invalid pm2.yaml')
  const settings = doc.toJS()
  const index = appIndex(settings, name)
  const app = doc.getIn(['apps',index])
  return { doc, app, original, settings, index }
}

function pmBackup(file, target) {
  const suffix = target?.settings.apps.length > 1 ? '.' + encodeURIComponent(target.app.get('name')) : ''
  return file + suffix + BAK
}

function setMemory(target, heap) {
  const {app,doc} = target
  const args = app.get('node_args')?.toJSON?.() ?? app.get('node_args') ?? ''
  const flag = heap === undefined ? '' : '--max-old-space-size=' + heap
  let keep
  if (Array.isArray(args)) {
    keep = []
    for (let i=0; i<args.length; i++) {
      if (args[i] === '--max-old-space-size' && /^\d+$/.test(args[i+1])) { i++; continue }
      if (!/^--max-old-space-size=\d+$/.test(args[i])) keep.push(args[i])
    }
    if (flag) keep.push(flag)
  } else {
    if (typeof args !== 'string') throw Error('Invalid pm2.node_args')
    keep = [args.replace(/(^|\s)--max-old-space-size(?:=|\s+)\d+(?=\s|$)/g,'$1').trim(),flag].filter(Boolean).join(' ')
  }
  if (keep.length) app.set('node_args', keep)
  else app.delete('node_args')
  app.set('max_memory_restart', heap === undefined ? TUNE_ORIGINAL.pm2Memory : (heap+512)+'M')
  return isDeepStrictEqual(target.settings,doc.toJS()) ? target.original : doc.toString()
}

/**
 * 应用优化值。只写有变化的键，重复执行不会重复改动；首次改动前先备份原文件。
 * @returns {{ changes: string[], values: object }}
 */
export function applyTune(root = process.cwd(), opts = {}) {
  const [BOT, RENDER, PM2] = files(root)
  const values = {
    heap: Number(opts.heap ?? TUNE_DEFAULTS.heap),
    idle: Number(opts.idle ?? TUNE_DEFAULTS.idle),
    restartNum: Number(opts.restartNum ?? TUNE_DEFAULTS.restartNum),
  }
  if (Object.values(values).some(value => !Number.isSafeInteger(value) || value < 0)) throw new Error('Tune values must be nonnegative integers')
  const target = pm2Target(PM2,opts.name ?? processName())
  const tuned = target && setMemory(target,values.heap)
  const changes = []
  const backedUp = []

  const botPath = ensureFile(root, BOT, BOT_DEFAULT, changes)
  const botOld = fs.readFileSync(botPath, 'utf8')
  const botNew = setNumber(botOld, 'max_old_space_size', values.heap)
  if (botNew !== botOld) {
    if (backupOnce(botPath)) backedUp.push(BOT)
    fs.writeFileSync(botPath, botNew)
    changes.push(`${BOT}: max_old_space_size → ${values.heap}`)
  }

  const renderPath = ensureFile(root, RENDER, RENDER_DEFAULT, changes)
  let render = fs.readFileSync(renderPath, 'utf8')
  const renderOld = render
  render = setNumber(render, 'idleTime', values.idle)
  render = setNumber(render, 'restartNum', values.restartNum)
  if (render !== renderOld) {
    if (backupOnce(renderPath)) backedUp.push(RENDER)
    fs.writeFileSync(renderPath, render)
    changes.push(`${RENDER}: idleTime → ${values.idle}，restartNum → ${values.restartNum}`)
  }

  /**
   * pm2 模式额外两条：node_args 带上堆上限（pm2 的子进程不继承 CLI 的 NODE_OPTIONS），
   * max_memory_restart 必须高于堆上限，否则 RSS 一过线就反复重启。
   * 只改已存在的用户配置（config/pm2.yaml），不动默认文件。
   */
  if (target && tuned !== target.original) {
    if (backupOnce(PM2,pmBackup(PM2,target))) backedUp.push(PM2)
    fs.writeFileSync(PM2, tuned)
    changes.push(`${PM2}: ${target.app.get('name')} max_memory_restart → ${values.heap+512}M`)
  }

  return { changes, values, backedUp }
}

/** 有没有可还原的备份 */
export function hasTuneBackup(root = process.cwd()) {
  const [BOT, RENDER, PM2] = files(root)
  const target = pm2Target(PM2,processName())
  return recorded(pmBackup(PM2,target)) || [BOT, RENDER, PM2].some(rel => recorded(rel + BAK))
}

/**
 * 还原：优先用备份逐字节恢复（连注释和自定义值一起回到优化前）；
 * 没有备份时退回写默认值（老版本 tun​e 过、或手动改过的情况）。
 * @returns {{ restored: string[], fallback: string[], issues: string[] }}
 */
export function revertTune(root = process.cwd(), opts = {}) {
  const [BOT, RENDER, PM2] = files(root)
  const restored = []
  const fallback = []
  const scoped = PM2 + '.' + encodeURIComponent(opts.name ?? processName()) + BAK
  const backup = recorded(scoped) ? scoped : PM2 + BAK
  const issues = []
  const ready = file => {
    const status = backupStatus(file)
    if (status === 'missing' || status === 'damaged') issues.push(file + (status === 'missing' ? ' 缺失' : ' 损坏'))
    return status === 'ready'
  }
  let original
  if (ready(backup)) {
    try {
      const saved = YAML.parse(fs.readFileSync(backup,'utf8'))
      if (!Array.isArray(saved?.apps) || !saved.apps.length) throw Error()
      original = saved
    } catch { issues.push(backup + ' 格式无效') }
  }
  const name = opts.name ?? process.env.MIGAO_PROCESS_NAME ?? process.env.XMG_PROCESS_NAME ??
    (original?.apps?.length === 1 ? original.apps[0].name : processName())
  const target = pm2Target(PM2,name)
  if (original) {
    const saved = original.apps[appIndex(original,name)]
    if (target) {
      for (const key of ['node_args','max_memory_restart']) {
        if (Object.hasOwn(saved,key)) target.app.set(key,saved[key])
        else target.app.delete(key)
      }
    }
    if (!target || isDeepStrictEqual(target.doc.toJS(),original)) fs.copyFileSync(backup,PM2)
    else fs.writeFileSync(PM2,target.doc.toString())
    consumed(backup)
    restored.push(PM2)
  }
  for (const rel of [BOT, RENDER]) {
    const file = path.resolve(root, rel)
    const bak = `${file}${BAK}`
    if (!ready(bak)) continue
    fs.copyFileSync(bak, file)
    consumed(bak)
    restored.push(rel)
  }

  /** 没有备份可还原：把已知的三项写回默认值 */
  if (!restored.length && !issues.length) {
    const botPath = path.resolve(root, BOT)
    if (fs.existsSync(botPath)) {
      const old = fs.readFileSync(botPath, 'utf8')
      const next = setNumber(old, 'max_old_space_size', TUNE_ORIGINAL.heap)
      if (next !== old) {
        fs.writeFileSync(botPath, next)
        fallback.push(`${BOT}: max_old_space_size → ${TUNE_ORIGINAL.heap}`)
      }
    }
    const renderPath = path.resolve(root, RENDER)
    if (fs.existsSync(renderPath)) {
      let text = fs.readFileSync(renderPath, 'utf8')
      const old = text
      text = setNumber(text, 'idleTime', TUNE_ORIGINAL.idle)
      text = setNumber(text, 'restartNum', TUNE_ORIGINAL.restartNum)
      if (text !== old) {
        fs.writeFileSync(renderPath, text)
        fallback.push(`${RENDER}: idleTime → ${TUNE_ORIGINAL.idle}，restartNum → ${TUNE_ORIGINAL.restartNum}`)
      }
    }
    if (target) {
      const next = setMemory(target)
      if (next !== target.original) {
        fs.writeFileSync(PM2,next)
        fallback.push(PM2 + ' → ' + name)
      }
    }
  }
  return { restored, fallback, issues }
}
