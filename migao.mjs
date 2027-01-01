#!/usr/bin/env node
/**
 * MiGao CLI
 *
 * 一条命令完成安装 / 构建 / 启动 / 管理：
 *   pnpm i && pnpm start        安装依赖后一键后台启动（自动构建 + 生成配置）
 *   node migao.mjs init         安装依赖 + 构建 + 生成配置
 *   node migao.mjs start [--fg] 启动（默认 pm2 后台，--fg 前台）
 *   node migao.mjs stop|rs|log  停止 / 重启 / 查看日志
 *   node migao.mjs build|status
 */
import { readInstance } from './src/bootstrap/instance-guard.js'
import { needsBuild, needsSystemBuild, writeCompatForwards, cleanLib } from './src/build/build.js'
import { runtimePaths } from './src/bootstrap/paths.js'
import { envValue, envFlag } from './src/bootstrap/env.js'
import { frameworkDependencyHint } from './src/bootstrap/plugin-paths.js'
import { configRoot, defaultRoot, sections, readObject } from './src/bootstrap/config-layout.js'
import { checkInstance, ensurePm2Config, runtimeDirectory } from './src/bootstrap/instance-config.js'
import { spawnSync, spawn } from 'node:child_process'
import { createRequire, builtinModules } from 'node:module'
import fs from 'node:fs'
import { waitForForeground } from './src/bootstrap/foreground.js'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { applyTune, hasTuneBackup, readNumber, readTune, revertTune, TUNE_DEFAULTS } from './src/cli/tune.js'

const ROOT = fileURLToPath(new URL('.', import.meta.url))
const CWD = runtimeDirectory(ROOT)
const APP_NAME = envValue('MIGAO_PROCESS_NAME') || 'MiGao'
process.chdir(CWD)
const PLUGINS = runtimePaths(CWD).extensions
const nodeBuiltins = new Set(builtinModules)
const V8_MEMORY_ARGS = ['--max-semi-space-size=8', '--optimize-for-size']
const isWin = process.platform === 'win32'

const color = (code, text) => `\u001b[${code}m${text}\u001b[0m`
const info = t => console.log(`${color(36, '[MiGao]')} ${t}`)
const ok = t => console.log(`${color(32, '[MiGao]')} ${t}`)
const warn = t => console.log(`${color(33, '[MiGao]')} ${t}`)
const fail = t => {
  console.error(`${color(31, '[MiGao]')} ${t}`)
  process.exit(1)
}

/** 本地 pm2 可执行文件（找不到则回退 npx） */
function pm2Bin() {
  const bin = path.join(fileURLToPath(new URL('.', import.meta.url)), 'node_modules', '.bin', isWin ? 'pm2.cmd' : 'pm2')
  return fs.existsSync(bin) ? bin : null
}

function run(cmd, args, opts = {}) {
  return spawnCmd(cmd, args, { stdio: 'inherit', cwd: CWD, ...opts })
}

/**
 * Windows 下 .cmd 需要 shell；把命令拼成单字符串避免 DEP0190 警告。
 * 含 cmd 特殊字符（^ & | < > 括号、空格、引号，如 pnpm 的 @^1.2.3 版本号）的参数要加引号，
 * 否则 ^ 会被 cmd 当转义符吃掉。
 */
function spawnCmd(bin, args = [], opts = {}) {
  if (isWin) {
    const line = [bin, ...args]
      .map(a => (/[\s"^&|<>()]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a))
      .join(' ')
    return spawnSync(line, { shell: true, ...opts })
  }
  return spawnSync(bin, args, opts)
}

/** 监听端口：优先读 config/server.yaml，读不到回退 1721 */
function serverPort() {
  return readObject(path.join(configRoot(), 'server.yaml')).port ??
    readObject(path.join(defaultRoot, 'server.yaml')).port
}

/** 本地端口是否已有服务在监听（IPv4 / IPv6 都试一次，连得上就算占用） */
function portBusy(port) {
  const probe = host =>
    new Promise(resolve => {
      const socket = net.connect({ host, port })
      const done = busy => {
        socket.destroy()
        resolve(busy)
      }
      socket.setTimeout(500)
      socket.once('connect', () => done(true))
      socket.once('timeout', () => done(false))
      socket.once('error', () => done(false))
    })
  return probe('127.0.0.1').then(busy => busy || probe('::1'))
}

/** 端口被占用的统一提示：不重复起实例，并给出查进程的方法 */
function portBusyHint(port) {
  return [
    `端口 ${port} 已被占用：已经有一个 MiGao（或其它程序）在运行，本次不再重复启动。`,
    `  查占用：Linux  ss -ltnp | grep :${port}    Windows  netstat -ano | findstr :${port}`,
    '  已有实例：QQ 里发 #重启；tmux 会话用 node migao.mjs attach 接回；前台/PM2 实例用 node migao.mjs stop',
    '  插件更新后的自动重启会另起后台实例，更新完请用框架的 #重启',
  ].join('\n')
}

function hasPm2() {
  const bin = pm2Bin()
  const ret = bin
    ? spawnCmd(bin, ['-v'], { stdio: 'ignore', cwd: CWD })
    : spawnSync('npx', ['--no-install', 'pm2', '-v'], { stdio: 'ignore', cwd: CWD })
  return ret.status === 0
}

function pm2(args) {
  const bin = pm2Bin()
  if (!bin) fail('未找到 pm2，请先执行 pnpm install（或 npm i -g pm2）')
  const result = spawnCmd(bin, args, { stdio: 'inherit', cwd: CWD })
  if (result.error || result.status !== 0) fail(`pm2 ${args[0]} 失败（${result.status ?? result.error?.message}）`)
  return result
}

function pm2List() {
  const bin = pm2Bin()
  if (!bin) return null
  const result = spawnCmd(bin, ['jlist'], { cwd: CWD, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.status !== 0) return null
  const json = String(result.stdout || '').split('\n').find(line => line.trimStart().startsWith('[{') || line.trim() === '[]')
  if (!json) return null
  try { return JSON.parse(json) } catch { return null }
}

function managedAuxIds() {
  const list = pm2List() || []
  return list
    .filter(item => item.name === APP_NAME || item.name.startsWith(`${APP_NAME}-`))
    .filter(item => {
      const env = item.pm2_env || {}
      if (path.resolve(String(env.pm_cwd || '')) !== path.resolve(CWD)) return false
      const exec = path.resolve(String(env.pm_exec_path || ''))
      if (item.name === APP_NAME) return exec === path.resolve(ROOT, 'app.js')
      return exec === path.resolve(ROOT, 'host.js')
    })
}

/** pm2 的 node 入口，延迟保存时直接跑它，省掉 Windows 上 .cmd 的引号问题 */
function pm2Entry() {
  const file = path.join(ROOT, 'node_modules', 'pm2', 'bin', 'pm2')
  return fs.existsSync(file) ? file : null
}

/* ==================== 参数解析 ==================== */

/** 编辑距离（相邻字符互换算一次）：用于把 --naem / --dri 这类拼错提示成 --name / --dir */
function distance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0))
  for (let i = 0; i <= a.length; i++) dp[i][0] = i
  for (let j = 0; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1)
    }
  return dp[a.length][b.length]
}

/**
 * 极简参数解析：未知选项、多余的位置参数都直接报错退出（不再默默忽略）
 * flags 为开关，values 为取值选项（支持 --k v 与 --k=v）
 */
function parseArgs(args, { flags = [], values = [], usage = '', rest = 0 } = {}) {
  const out = { flags: new Set(), values: new Map(), rest: [] }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith('-')) {
      out.rest.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const key = eq === -1 ? arg : arg.slice(0, eq)
    const inline = eq === -1 ? null : arg.slice(eq + 1)
    if (flags.includes(key)) {
      out.flags.add(key)
      continue
    }
    if (values.includes(key)) {
      const val = inline ?? args[++i]
      if (val === undefined || val.startsWith('-')) fail(`${usage}\n  ${key} 后面要跟一个值`)
      out.values.set(key, val)
      continue
    }
    /** 拼错时给出最接近的选项（--dri → --dir，而不是先命中的 --dsl） */
    const near = [...flags, ...values]
      .map(k => ({ k, d: distance(k, key) }))
      .filter(i => i.d <= 2)
      .sort((a, b) => a.d - b.d)[0]?.k
    fail(`${usage}\n  未知选项 ${key}${near ? `，是想写 ${near} 吗？` : ''}`)
  }
  if (out.rest.length > rest) fail(usage)
  return out
}

/* ==================== tmux / screen 会话 ==================== */

/** 会话名（MIGAO_SESSION 优先，旧环境变量仍可读取） */
const SESSION = envValue('MIGAO_SESSION') || APP_NAME

function hasCmd(cmd) {
  /** 拼成单字符串：带 shell 时再传 args 会触发 DEP0190 警告 */
  const line = isWin ? `where ${cmd}` : `command -v ${cmd}`
  return spawnSync(line, { stdio: 'ignore', shell: true }).status === 0
}

/** 服务器上没装复用终端工具时的安装提示 */
function installHint() {
  const tip = { darwin: 'brew install tmux', win32: '（Windows 请在 WSL 或用服务器）' }
  return (
    tip[process.platform] ||
    'apt install tmux   # Debian/Ubuntu\n              yum install tmux   # CentOS/RHEL\n              apk add tmux       # Alpine'
  )
}

/** 进入 tmux 会话跑起来：已存在则接管，不存在则新建并启动 */
async function cmdSession(args = []) {
  const appArgs = args.filter(a => !a.startsWith('-'))

  /** 与 start 一致的前置：依赖 / 内核编译 / 配置都得先就绪（新克隆的机器上 lib/core 还是空的） */
  ensureDeps()
  ensureBuild()
  ensureConfig()
  applyNodeOptions()

  const tmux = hasCmd('tmux')
  const existingTmux = tmux && spawnSync('tmux', ['has-session', '-t', SESSION], { stdio: 'ignore' }).status === 0
  const existingScreen =
    !tmux &&
    hasCmd('screen') &&
    String(spawnSync('screen -ls', { shell: true, encoding: 'utf8' }).stdout || '').includes(`.${SESSION}`)
  /** 接管已有会话不会新起进程；只有要新建/直接启动时才检查端口 */
  if (!existingTmux && !existingScreen && (await portBusy(serverPort()))) fail(portBusyHint(serverPort()))

  /** 已经身处 tmux / screen 里就不用再套一层，直接跑（screen 用 STY 标识） */
  if (process.env.TMUX || process.env.STY) {
    const which = process.env.TMUX ? 'tmux' : 'screen'
    info(`已在 ${which} 会话内，直接启动 …`)
    return run(process.execPath, [...V8_MEMORY_ARGS, path.join(ROOT, 'app.js'), ...appArgs])
  }

  if (tmux) {
    /** 用登录 shell 起，nvm / nodenv 装的 node 也能找到；退出后留一个 shell 便于翻日志、就地重启 */
    const shell =
      process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/sh'
    const loginFlag = /\/(ba|z)sh$/.test(shell) ? '-lc' : '-c'
    const inner = `${shell} ${loginFlag} '"${process.execPath}" ${V8_MEMORY_ARGS.join(' ')} "${path.join(ROOT, 'app.js')}" ${appArgs.join(' ')}; exec "${shell}"'`
    info(`进入 tmux 会话 ${SESSION}（不存在则新建）…`)
    const ret = run('tmux', ['new-session', '-A', '-s', SESSION, '-c', CWD, inner])
    if (ret.status === 0) {
      console.log()
      info(`脱离会话：Ctrl+B 然后按 D（进程继续跑）`)
      info(`重新接上：node migao.mjs attach        （历史输出：Ctrl+B 然后按 [）`)
      info(`会话列表：tmux ls                  结束会话：tmux kill-session -t ${SESSION}`)
    }
    return ret
  }

  if (hasCmd('screen')) {
    info(`进入 screen 会话 ${SESSION}（不存在则新建）…`)
    const ret = run('screen', ['-D', '-R', SESSION, process.execPath, ...V8_MEMORY_ARGS, path.join(ROOT, 'app.js'), ...appArgs])
    if (ret.status === 0) info(`脱离：Ctrl+A 然后按 D · 重新接上：node migao.mjs attach`)
    return ret
  }

  warn('没找到 tmux / screen，无法提供「可重连的常驻会话」')
  console.log(`
  三个选择：
    1) 装一个（推荐 tmux）：${installHint()}
    2) 前台直接跑：node .（能看到日志也能敲指令，但 SSH 断开就结束）
    3) 纯后台常驻：node migao.mjs s，日志用 node migao.mjs l -f 看（没有终端交互，重启请在 QQ 里发 #重启）
`)
  return { status: 1 }
}

/** 当前运行的实例不是 tmux/screen 会话时，说明 attach 没东西可接，给出准确路径 */
function attachHint() {
  try {
    const current = readInstance(runtimePaths(CWD))
    if (!current) return ''
    if (current.mode === 'internal') {
      return `  当前实例是前台守护模式（PID ${current.pid}），不是 tmux 会话：请回到启动它的终端，或先 node migao.mjs stop 再重新 node migao.mjs start --fg`
    }
    if (current.mode === 'pm2') {
      return `  当前实例由 PM2 启动（PID ${current.pid}）：用 node migao.mjs log 看日志、node migao.mjs rs 重启，不要用 attach`
    }
    return `  当前实例是后台外部模式（PID ${current.pid}）：用 node migao.mjs log 看日志、node migao.mjs stop 停止`
  } catch {
    return ''
  }
}

/** 接回已有会话 */
function cmdAttach() {
  if (process.env.TMUX || process.env.STY) {
    return info(`已经在 ${process.env.TMUX ? 'tmux' : 'screen'} 会话里了`)
  }
  if (hasCmd('tmux')) {
    const has = spawnCmd('tmux', ['has-session', '-t', SESSION], { stdio: 'ignore' })
    if (has.status !== 0) {
      const hint = attachHint()
      fail(`没有名为 ${SESSION} 的 tmux 会话${hint ? `\n${hint}` : '，先执行：node migao.mjs m'}`)
    }
    info(`接上会话 ${SESSION} …`)
    return run('tmux', ['attach', '-t', SESSION])
  }
  if (hasCmd('screen')) {
    const has = spawnCmd('screen', ['-ls'], { shell: true, encoding: 'utf8' })
    if (!String(has.stdout || '').includes(`.${SESSION}`)) {
      const hint = attachHint()
      fail(`没有名为 ${SESSION} 的 screen 会话${hint ? `\n${hint}` : '，先执行：node migao.mjs m'}`)
    }
    return run('screen', ['-D', '-R', SESSION])
  }
  const hint = attachHint()
  fail(`没找到 tmux / screen，无法接回会话${hint ? `\n${hint}` : ''}`)
}

/** 依赖检查 */
function ensureDeps({ auto = true } = {}) {
  /** 判运行时依赖：release 分支使用生产依赖安装 */
  if (fs.existsSync(path.join(ROOT, 'node_modules', 'ws'))) return true
  if (!auto) return false
  info('未检测到依赖，正在安装（pnpm install）…')
  const ret = run('pnpm', ['install'], { cwd: ROOT })
  if (ret.status !== 0) fail('依赖安装失败，请检查网络或包管理器')
  return true
}

function srcNewerThanBuild() { return needsBuild(ROOT) || needsSystemBuild(ROOT) }

function buildSystemPlugins() {
  const ret = run(process.execPath, [path.join(ROOT, 'dev/scripts/build-system-plugins.mjs')], { cwd: ROOT })
  if (ret.status !== 0) fail('内置系统插件编译失败，请检查 src/plugins/system 下的 TypeScript 错误')
}

function ensureBuild({ auto = true } = {}) {
  const core = needsBuild(ROOT)
  const system = needsSystemBuild(ROOT)
  if (!core && !system && fs.existsSync(path.join(ROOT, 'lib', 'core'))) return true
  if (!auto) return false
  if (core) {
    info('正在编译内核（tsc）…')
    cleanLib(ROOT)
    const ret = run(process.execPath, [path.join(ROOT,'node_modules/typescript/bin/tsc')], { cwd: ROOT })
    if (ret.status !== 0) fail('编译失败，请检查 src/ 下的 TypeScript 错误')
    writeCompatForwards(ROOT)
  }
  if (system) {
    info('正在编译内置系统插件（tsc）…')
    buildSystemPlugins()
  }
  ok('内核编译完成')
  return true
}

/** 生成默认配置（由框架本体负责，这里只做提示） */
function ensureConfig() {
  const dir = configRoot()
  fs.mkdirSync(dir, {recursive:true})
  ensurePm2Config(ROOT, CWD, APP_NAME)
  const require = createRequire(import.meta.url)
  const { validateConfig } = require(path.join(ROOT, 'lib/core/config/validate.js'))
  for (const file of sections.map(name => name+'.yaml').filter(file => fs.existsSync(path.join(dir,file)))) {
    const value = readObject(path.join(dir,file))
    if (typeof value !== 'object' || Array.isArray(value)) fail(`配置必须为对象：${file}`)
    validateConfig(file.slice(0, -5), value, file)
  }
  ok('实例配置已就绪')
}

/**
 * 把 core.yaml 的 max_old_space_size 注入接下来启动的 bot 进程。
 * Node 不接受运行中改老生代上限，只能靠 NODE_OPTIONS 传给子进程；
 * pm2 模式走 config/pm2.yaml 的 node_args（由 node migao.mjs tune 写入）。
 */
function applyNodeOptions() {
  const size = readObject(path.join(configRoot(),'core.yaml')).max_old_space_size ??
    readObject(path.join(defaultRoot,'core.yaml')).max_old_space_size
  const current = String(process.env.NODE_OPTIONS || '')
  const flags = []
  if (!current.includes('--max-semi-space-size')) flags.push('--max-semi-space-size=8')
  if (size > 0 && !current.includes('--max-old-space-size')) flags.push(`--max-old-space-size=${size}`)
  if (!flags.length) return
  process.env.NODE_OPTIONS = [current.trim(), ...flags].filter(Boolean).join(' ')
  if (size > 0) info(`V8 老生代上限 ${size}MB（config/core.yaml → max_old_space_size）`)
}

/** 一键内存优化：写配置 + 提示生效方式；--revert 按优化前的备份还原 */
function cmdTune(args = []) {
  const { flags, values } = parseArgs(args, {
    flags: ['--show', '-s', '--revert', '--restore'],
    values: ['--heap', '--idle', '--restart-num'],
    usage: '用法：node migao.mjs tune [--heap 512] [--idle 10] [--restart-num 50] | --show | --revert',
  })

  if (flags.has('--revert') || flags.has('--restore')) {
    const { restored, fallback, issues } = revertTune(CWD)
    if (issues.length) {
      for (const file of restored) info('已还原 ' + file)
      for (const issue of issues) warn(issue)
      fail('调优未完全还原，请核对备份后重试。未对异常目标写入默认值。')
      return
    }
    if (restored.length) {
      ok('已还原到优化前：')
      for (const r of restored) console.log(`  ${r}（从 .tune-bak 恢复）`)
    } else if (fallback.length) {
      warn('没找到优化前的备份，已写回框架默认值：')
      for (const f of fallback) console.log(`  ${f}`)
    } else {
      return ok('没有需要还原的配置')
    }
    info('生效方式：#重启（pm2 模式会重读 config/pm2.yaml）')
    return
  }

  const fmt = v => (v === undefined || v === null ? '未配置' : v)
  const cur = readTune(CWD)

  if (flags.has('--show') || flags.has('-s')) {
    info('当前内存相关配置：')
    console.log(`  config/core.yaml → max_old_space_size : ${fmt(cur.heap)}`)
    console.log(`  config/renderers/puppeteer.yaml → idleTime  : ${fmt(cur.idle)}（分钟，0=不自动关）`)
    console.log(`  config/renderers/puppeteer.yaml → restartNum: ${fmt(cur.restartNum)}（张）`)
    console.log(`  优化前备份：${hasTuneBackup(CWD) ? '有（node migao.mjs tune --revert 可还原）' : '无'}`)
    info(`推荐值：${TUNE_DEFAULTS.heap} / ${TUNE_DEFAULTS.idle} / ${TUNE_DEFAULTS.restartNum}，执行 node migao.mjs tune 应用`)
    return
  }

  const { changes, values: applied } = applyTune(CWD, {
    heap: values.get('--heap'),
    idle: values.get('--idle'),
    restartNum: values.get('--restart-num'),
  })
  if (!changes.length) return ok('已是最优配置，无需改动')
  ok('已应用内存优化：')
  for (const c of changes) console.log(`  ${c}`)
  info(`生效方式：#重启 即可（守护进程按配置注入 --max-old-space-size=${applied.heap}，pm2 模式会重读 config/pm2.yaml）`)
  info('想还原：node migao.mjs tune --revert')
  info('想再压低运行时缓存占用，可配合定时重启：config/core.yaml → restart_cron')
}

/* ---------------- 命令 ---------------- */

function cmdInit() {
  const nodeMajor = Number(process.versions.node.split('.')[0])
  if (nodeMajor < 22 || (nodeMajor === 22 && Number(process.versions.node.split('.')[1]) < 15)) fail(`需要 Node.js >= 22.15，当前 ${process.version}`)
  ensureDeps()
  ensureBuild()
  ensureConfig()
  if (!hasPm2()) warn('未检测到 pm2（依赖内自带，执行 pnpm install 后可用）')
  ok('初始化完成。启动：node migao.mjs start（后台）或 node migao.mjs start --fg（前台）')
}

async function cmdStart(args) {
  const { flags, rest } = parseArgs(args, {
    flags: ['--fg', '-f'],
    usage: '用法：node migao.mjs s [--fg]',
    rest: 1,
  })
  const fg = flags.has('--fg') || flags.has('-f')
  ensureDeps()
  ensureBuild()
  ensureConfig()
  applyNodeOptions()

  /** 已有实例在跑时不再另起一份：插件自带的 npm run start 会命中这里 */
  const port = serverPort()
  if (await portBusy(port)) {
    /** 当前实例是 node . / node migao.mjs m 拉起的守护模式：请求它原地重启，日志仍留在原终端 */
    const pid = Number(envValue('MIGAO_PID'))
    if (envFlag('MIGAO_CHILD') && pid && process.platform !== 'win32') {
      try {
        const current=readInstance(runtimePaths(CWD))
        if(current?.mode!=='internal'||current.pid!==pid) return fail('守护进程身份不匹配')
        process.kill(pid, 'SIGUSR2')
      } catch (err) {
        fail(`${portBusyHint(port)}\n  请求原地重启失败：${err?.message || err}`)
      }
      info(`已请求当前实例（PID ${pid}）原地重启，不会另起后台进程；日志仍在原终端/tmux 会话`)
      for (let i = 0; i < 50; i++) {
        await new Promise(r => setTimeout(r, 200))
        try {
          process.kill(pid, 0)
        } catch {
          return
        }
      }
    }
    fail(portBusyHint(port))
  }

  if (fg) {
    info('前台启动（Ctrl+C 退出）…')
    const child = spawn(process.execPath, [...V8_MEMORY_ARGS, path.join(ROOT, 'app.js')], { stdio: 'inherit', cwd: CWD })
    process.exitCode = await waitForForeground(child)
    return
  }

  if (!hasPm2()) {
    warn('未找到 pm2，改为前台启动（可用 pnpm add -D pm2 后使用后台模式）')
    const child = spawn(process.execPath, [...V8_MEMORY_ARGS, path.join(ROOT, 'app.js')], { stdio: 'inherit', cwd: CWD })
    process.exitCode = await waitForForeground(child)
    return
  }

  const pm2File = path.join(configRoot(), 'pm2.yaml')
  if (!fs.existsSync(pm2File)) fail('缺少 config/pm2.yaml，请先运行一次 node . （会自动生成）')
  info('pm2 后台启动…')
  const settings = createRequire(import.meta.url)('yaml').parse(fs.readFileSync(pm2File, 'utf8'))
  if (!settings?.apps?.some(app => app.name === APP_NAME)) fail(`config/pm2.yaml 中没有 ${APP_NAME}，请设置 MIGAO_PROCESS_NAME 为已有名称或调整配置`)
  checkInstance(settings)
  managedProcess(readInstance(runtimePaths(CWD)))
  const appNames = settings.apps
    .map(app => app.name)
    .filter(name => name === APP_NAME || name.startsWith(`${APP_NAME}-`))
  const running = new Set((pm2List() || []).map(item => item.name))
  const ordered = [
    ...appNames.filter(name => name !== APP_NAME && !running.has(name)),
    ...appNames.filter(name => name === APP_NAME && !running.has(name)),
  ]
  for (const name of ordered) pm2(['start', pm2File, '--only', name])
  pm2(['save'])
  ok('已后台运行。查看日志：node migao.mjs log；重启：node migao.mjs rs；停止：node migao.mjs stop')
}

function managedProcess(instance) {
  const bin = pm2Bin()
  if (!bin || !fs.existsSync(path.join(process.env.PM2_HOME || path.join(os.homedir(),'.pm2'),'rpc.sock'))) {
    if (instance) fail('未找到当前实例的 PM2 守护进程')
    return null
  }
  const result = spawnCmd(bin,['jlist'],{cwd:CWD,encoding:'utf8',maxBuffer:16*1024*1024})
  if (result.status !== 0) fail('无法确认 PM2 进程身份')
  const json=String(result.stdout).split('\n').find(line=>line.trimStart().startsWith('[{')||line.trim()==='[]')
  if(!json)fail('PM2 未返回可核验的进程列表')
  const matches = JSON.parse(json).filter(p=>p.name===APP_NAME)
  if (!matches.length && !instance) return null
  const p = matches[0]
  if (matches.length!==1 || !Number.isInteger(p.pm_id) ||
      path.resolve(p.pm2_env.pm_cwd)!==path.resolve(CWD) ||
      path.resolve(p.pm2_env.pm_exec_path)!==path.resolve(ROOT,'app.js') ||
      (instance ? p.pid!==instance.pid : p.pid>0))
    fail('PM2 实例名称、PID 或路径不匹配，拒绝操作')
  return String(p.pm_id)
}

async function cmdStop() {
  const paths = runtimePaths(CWD)
  const instance = readInstance(paths)
  if (instance && instance.mode!=='pm2') {
    process.kill(instance.pid,'SIGTERM')
    for (let i=0;i<300;i++) {
      await new Promise(r=>setTimeout(r,100))
      if (!fs.existsSync(path.join(paths.run,'instance.pid'))) return ok('已停止 MiGao')
    }
    return fail('停止超时，请检查实例日志')
  }
  const auxIds = managedAuxIds().map(item => String(item.pm_id))
  const id = managedProcess(instance || (process.env.MIGAO_STOPPING_PID===String(process.ppid)?{pid:process.ppid}:null))
  if (id===null && !auxIds.length) return ok('当前实例未运行，无需停止')
  const ids = [...new Set([...(id === null ? [] : [id]), ...auxIds])]
  pm2(['delete', ...ids])
  pm2(['save','--force'])
  ok('已停止 MiGao')
}

const RESTART_TARGETS = {
  icqq: 'ICQQ', qq: 'ICQQ',
  qqbot: 'QQBot', qb: 'QQBot',
  stats: 'Stats', '统计': 'Stats',
}

function restartTargetApp(target) {
  const suffix = RESTART_TARGETS[String(target || '').trim().toLowerCase()]
  return suffix ? `${APP_NAME}-${suffix}` : ''
}

function cmdRestart(args = []) {
  const all = args.includes('--all')
  const positional = args.filter(arg => !arg.startsWith('-'))
  if (all && positional.length) fail('--all 不能同时指定重启目标')
  if (positional.length > 1) fail('用法：node migao.mjs rs [--all|icqq|qq|qqbot|qb|stats|统计]')
  const target = positional[0] || ''
  const targetApp = target ? restartTargetApp(target) : ''
  if (target && !targetApp) fail('未知重启目标，可用：icqq|qq|qqbot|qb|stats|统计')
  const instance = readInstance(runtimePaths(CWD))
  if (instance?.mode==='external') return fail('外部实例缺少可验证的重启管理器')
  if (instance?.mode==='internal') {
    if (targetApp) fail('当前实例未启用进程隔离，无法单独重启适配器或统计进程')
    return process.kill(instance.pid,'SIGUSR2')
  }
  const id = managedProcess(instance)
  if (id===null) return fail('当前实例未运行')
  const pm2File = path.join(configRoot(), 'pm2.yaml')
  /** pm2 restart 用的是守护进程缓存的配置，改过 pm2.yaml（tune、手改阈值）不会生效 */
  if (!fs.existsSync(pm2File)) {
    if (targetApp) fail('缺少 config/pm2.yaml，无法单独重启目标进程')
    pm2(['restart', id])
    return ok('已重启 MiGao')
  }
  const settings = readObject(pm2File)
  checkInstance(settings)
  const configured = settings.apps.map(app => app.name).filter(name => name === APP_NAME || name.startsWith(`${APP_NAME}-`))
  let names
  if (targetApp) {
    if (!configured.includes(targetApp))
      fail(`当前 config/pm2.yaml 未配置 ${targetApp}，可能未启用对应进程分离`)
    names = [targetApp]
  } else if (all) {
    names = [...configured.filter(name => name !== APP_NAME), ...configured.filter(name => name === APP_NAME)]
  } else {
    names = [APP_NAME]
  }
  info(targetApp
    ? `正在重启 ${targetApp}，并按 config/pm2.yaml 重新加载配置…`
    : all
      ? '正在重启全部进程，并按 config/pm2.yaml 重新加载配置…'
      : '正在重启核心进程，并按 config/pm2.yaml 重新加载配置（适配器与统计进程保持运行）…')
  for (const name of names) {
    const ret = pm2(['startOrReload', pm2File, '--only', name])
    if (ret.status) fail('重新加载 config/pm2.yaml 失败，请检查配置')
  }
  pm2(['save'])
  ok(targetApp
    ? `已重启 ${targetApp}`
    : all
      ? '已重启 MiGao 全部进程（已重读 config/pm2.yaml）'
      : '已重启 MiGao 核心进程（适配器与统计进程保持运行）')
}

function cmdLog(args) {
  const lines = args.find(a => /^\d+$/.test(a)) || '100'
  /** --follow/-f 时持续输出，默认打印最近若干行后退出 */
  const follow = args.includes('--follow') || args.includes('-f')
  pm2(follow ? ['logs', APP_NAME, '--lines', String(lines)] : ['logs', APP_NAME, '--lines', String(lines), '--nostream'])
}

function cmdBuild() {
  ensureDeps()
  cleanLib(ROOT)
  const ret = run(process.execPath, [path.join(ROOT,'node_modules/typescript/bin/tsc')], { cwd: ROOT })
  if (ret.status !== 0) fail('编译失败')
  writeCompatForwards(ROOT)
  buildSystemPlugins()
  ok('内核编译完成')
}

function cmdStatus() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  console.log(`MiGao v${pkg.version}`)
  console.log(`Node ${process.version} / ${process.platform} ${process.arch}`)
  console.log(`依赖：${fs.existsSync(path.join(ROOT, 'node_modules')) ? '已安装' : '未安装'}`)
  console.log(`构建：${fs.existsSync(path.join(ROOT, 'lib', 'index.js')) ? '已构建' : '未构建'}`)
  console.log(`配置：${fs.existsSync(configRoot()) ? '已生成' : '未生成'}`)
  const instance = readInstance(runtimePaths(CWD))
  console.log(instance ? '实例 '+instance.mode+' PID '+instance.pid : '当前实例未运行')
  if (pm2Entry()) {
    const local=createRequire(import.meta.url)('pm2/package.json').version
    console.log('本地 PM2',local)
    try {
      const pid=Number(fs.readFileSync(path.join(process.env.PM2_HOME || path.join(os.homedir(),'.pm2'),'pm2.pid'),'utf8'))
      const version=fs.readFileSync('/proc/'+pid+'/cmdline','utf8').match(/^PM2 v([0-9.]+)/)?.[1]
      if(version&&version!==local)warn('PM2 守护进程版本 '+version+' 与本地不同，未自动更新')
    } catch {}
  }
  if(instance?.mode==='pm2') console.log('PM2 ID',managedProcess(instance))
}

function cmdCreate(args) {
  const USAGE = '用法：node migao.mjs c <插件名> [--dsl] [--dir]'
  const { flags, rest } = parseArgs(args, { flags: ['--dsl', '--dir'], usage: USAGE, rest: 1 })
  const name = rest[0]
  const dsl = flags.has('--dsl')
  const asDir = flags.has('--dir')
  if (!name) fail(USAGE)
  if (!/^[\p{L}\p{N}._-]+$/u.test(name)) fail('插件名只能包含字母、数字、汉字、点、下划线、连字符')

  const tplDir = path.join(ROOT, 'src', 'cli', 'templates', dsl ? 'plugin-dsl' : 'plugin-class')
  if (!fs.existsSync(tplDir)) fail(`缺少模板目录 ${tplDir}`)

  let className = /^[a-zA-Z0-9._-]+$/.test(name)
    ? name
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
        .map(s => s[0].toUpperCase() + s.slice(1))
        .join('') || 'MyPlugin'
    : name.replace(/[^\p{ID_Continue}_$]/gu, '') || 'MyPlugin'
  if (!/^[$_\p{ID_Start}][$_\u200C\u200D\p{ID_Continue}]*$/u.test(className)) className = 'Plugin' + className
  const render = text => text.replaceAll('{{name}}', name).replaceAll('{{ClassName}}', className)

  /** 默认：生成到 plugins/example/<名字>.js（你自己的插件目录，改动即时热重载） */
  if (!asDir) {
    const target = path.join(PLUGINS, 'example', `${name}.js`)
    if (fs.existsSync(target)) fail(`plugins/example/${name}.js 已存在`)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, render(fs.readFileSync(path.join(tplDir, 'index.js'), 'utf8')))
    const manifest = path.join(path.dirname(target), 'package.json')
    const metadata = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')) : { name: 'migao-user-plugins', private: true, type: 'module' }
    metadata.dependencies ||= {}
    if (!metadata.dependencies.migao) {
      metadata.dependencies.migao = 'link:' + path.relative(path.dirname(target), ROOT).split(path.sep).join('/')
      fs.writeFileSync(manifest, JSON.stringify(metadata, null, 2) + '\n')
    }
    ok(`已创建 ${target}（${dsl ? 'DSL' : '类'}形态）`)
    prepareFrameworkLink(path.dirname(target))
    console.log('  文档：docs/plugin-guide.md · docs 里的目录说明：plugins/README.md')
    return
  }

  /** --dir：生成独立插件目录（适合带 apps/、resources/、package.json 的插件） */
  const target = path.join(PLUGINS, name)
  if (fs.existsSync(target)) fail(`plugins/${name} 已存在`)
  const copyDir = (from, to) => {
    fs.mkdirSync(to, { recursive: true })
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const src = path.join(from, entry.name)
      const dest = path.join(to, entry.name)
      if (entry.isDirectory()) copyDir(src, dest)
      else fs.writeFileSync(dest, render(fs.readFileSync(src, 'utf8')))
    }
  }
  copyDir(tplDir, target)
  fs.mkdirSync(path.join(target, 'resources'), { recursive: true })
  /** 带自己的 package.json 的插件需要显式声明框架依赖，否则 import 'migao' 解析不到 */
  fs.writeFileSync(
    path.join(target, 'package.json'),
    `${JSON.stringify(
      {
        name: name,
        version: '0.0.0',
        private: true,
        type: 'module',
        description: '插件依赖清单：需要什么库就加到 dependencies，然后 pnpm install',
        dependencies: { migao: 'link:' + path.relative(target, ROOT).split(path.sep).join('/') },
      },
      null,
      2,
    )}\n`,
  )

  ok(`已创建 ${path.join(target, 'index.js')}（独立目录形态）`)
  prepareFrameworkLink(target)
  console.log(`  编辑：${path.join(target, 'index.js')} · 模板放 ${path.join(target, 'resources')}`)
  console.log(`  依赖：plugins/${name}/package.json（已声明 migao，需要别的库加进去后 pnpm install）`)
  console.log('  其他依赖请在该插件目录执行 pnpm install。')
  console.log('  文档：docs/plugin-guide.md')
}

/** Generated plugins use this local checkout without contacting a package registry. */
function prepareFrameworkLink(directory) {
  const entry = path.join(directory, 'index.js')
  const require = createRequire(entry)
  const matches = () => {
    try { return fs.realpathSync(require.resolve('migao/package.json')) === fs.realpathSync(path.join(ROOT, 'package.json')) }
    catch { return false }
  }
  if (!matches()) {
    const link = path.join(directory, 'node_modules', 'migao')
    try {
      // Never replace an existing dependency or dangling link owned by the operator.
      if (!fs.lstatSync(link, { throwIfNoEntry: false })) {
        fs.mkdirSync(path.dirname(link), { recursive: true })
        fs.symlinkSync(ROOT, link, isWin ? 'junction' : 'dir')
      }
    } catch (error) { warn(`本机框架链接建立失败：${error.code || error.message}`) }
  }
  if (!matches()) {
    warn('插件已生成，但 MiGao 依赖尚未就绪；现有依赖未被覆盖。')
    console.log(frameworkDependencyHint(directory, ROOT))
    return
  }
  ok('本机 MiGao 依赖解析通过；运行中的实例开启文件监听时会自动加载，否则需手动重载。')
}

/** 安装第三方插件：克隆到 plugins/ 下并安装依赖 */
function cmdAdd(args) {
  const USAGE = '用法：node migao.mjs a <git地址> [--name 目录名]'
  const { values, rest } = parseArgs(args, { values: ['--name'], usage: USAGE, rest: 1 })
  const url = rest[0]
  if (!url) fail(USAGE)
  const name =
    values.get('--name') ||
    url
      .split('/')
      .pop()
      .replace(/\.git$/, '')

  const target = path.join(PLUGINS, name)
  if (fs.existsSync(target)) fail(`plugins/${name} 已存在，如需更新请进入该目录 git pull`)

  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) fail('插件目录名必须是单个目录名称')
  fs.mkdirSync(PLUGINS, { recursive: true })
  info(`克隆插件 → ${target}`)
  const clone = spawnCmd('git', ['clone', '--depth', '1', url, target], { stdio: 'inherit', cwd: CWD })
  if (clone.status !== 0) fail('克隆失败，请检查仓库地址与网络')

  if (!ensureDeps({ auto: false }) && !fs.existsSync(path.join(ROOT, 'node_modules'))) fail('请先执行 pnpm install')
  info('安装依赖（pnpm install）…')
  const inst = run('pnpm', ['install', '--ignore-workspace'], { cwd: target })
  if (inst.status !== 0) {
    fail(`依赖安装失败，请在 ${target} 执行 pnpm install；修复前不要加载该插件`)
  } else ok('依赖安装完成')

  console.log('  依赖安装成功；运行中的实例开启文件监听时可自动加载，否则手动重载。')
}

function cmdList() {
  const dir = PLUGINS
  if (!fs.existsSync(dir)) return info(`插件目录不存在：${dir}`)
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const files = fs.readdirSync(path.join(dir, entry.name)).filter(f => f.endsWith('.js'))
    const hasIndex = files.includes('index.js')
    console.log(`  ${entry.name.padEnd(28, ' ')} ${hasIndex ? 'index.js' : `${files.length} 个 js`}`)
  }
}

function cmdFlush() {
  pm2(['flush', APP_NAME])
  ok('已清空 pm2 日志文件（下次 pnpm log 只显示新日志）')
}

/* ==================== 插件依赖 ==================== */

/** 递归列出插件代码文件（跳过资源 / 前端产物 / 依赖目录，它们里面的 import 不参与解析） */
function walkFiles(dir, out = []) {
  const SKIP_DIR = ['node_modules', '.git', 'temp', 'dist', 'logs', 'data', 'resources', 'web', 'static', 'assets', 'public']
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (SKIP_DIR.includes(entry.name) || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, out)
    else if (/\.(js|mjs|cjs)$/.test(entry.name) && !entry.name.endsWith('.min.js')) out.push(full)
  }
  return out
}

/** 从源码里抓 import / require / import() 的裸包名；返回包名集合（子路径归到包名） */
function scanSpecifiers(code) {
  const found = new Set()
  const re = /(?:\bimport\s*\(|\brequire\s*\(|\bfrom\s+|\bimport\s+)['"]([^'"]+)['"]/g
  for (const m of code.matchAll(re)) {
    const spec = m[1]
    if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('#') || spec.startsWith('node:')) continue
    if (nodeBuiltins.has(spec)) continue
    /** 取包名部分：@scope/name/子路径 → @scope/name */
    const parts = spec.split('/')
    const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
    /** 过滤掉正则误匹配出来的东西（空格 / 括号 / 引号等都不是合法包名） */
    if (!/^(?:@[a-z0-9-_.]+\/)?[a-z0-9-_.]+$/i.test(name)) continue
    found.add(name)
  }
  return found
}

/** 最近的 package.json（用于取依赖声明的版本） */
function nearestPackage(dir) {
  let cur = path.resolve(dir)
  const boundary = path.resolve(PLUGINS)
  while (true) {
    const pkg = path.join(cur, 'package.json')
    if (fs.existsSync(pkg)) {
      try {
        return { directory: cur, metadata: JSON.parse(fs.readFileSync(pkg, 'utf8')) }
      } catch {
        return { directory: dir, metadata: {} }
      }
    }
    const up = path.dirname(cur)
    if (cur === boundary || up === cur) break
    cur = up
  }
  return { directory: dir, metadata: {} }
}

/**
 * 一键安装松散 JS 插件的依赖
 *
 * 只管「没有 index.js 的平铺插件目录」（如 plugins/example/）——这类插件的 import 没有
 * 任何地方声明依赖。插件包（miao-plugin 等有 index.js 的）依赖由各自 package.json 负责，
 * 跑 pnpm i 即可，扫它们只会报出一堆假缺失。
 */
function cmdDeps(args) {
  const USAGE = '用法：node migao.mjs deps [--dry]'
  const { flags } = parseArgs(args, { flags: ['--dry'], usage: USAGE })
  const dry = flags.has('--dry')

  const pluginDir = PLUGINS
  if (!fs.existsSync(pluginDir)) fail('没有 plugins/ 目录')

  const loose = []
  let packaged = 0
  for (const entry of fs.readdirSync(pluginDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = path.join(pluginDir, entry.name)
    if (fs.existsSync(path.join(dir, 'index.js'))) packaged++
    else loose.push(dir)
  }
  if (!loose.length) return ok('没有需要扫描的松散 JS 插件目录（插件包的依赖由 pnpm i 负责）')

  const names = loose.map(d => path.relative(CWD, d).replace(/\\/g, '/'))
  info(`扫描松散 JS 插件目录：${names.join(' · ')}　（另有 ${packaged} 个插件包的依赖由 pnpm i 负责）`)

  /** 每个目录缺哪些包（同一目录的合成一条 pnpm add） */
  const targets = new Map()
  let scanned = 0
  for (const dir of loose) {
    const files = walkFiles(dir).filter(f => /\.(js|mjs|cjs)$/.test(f))
    scanned += files.length
    const missing = targets.get(dir) || new Map()
    for (const file of files) {
      let code = ''
      try {
        code = fs.readFileSync(file, 'utf8')
      } catch {
        continue
      }
      for (const spec of scanSpecifiers(code)) {
        /** 插件内部自己的文件（如 models/xx.js 这种写法）不算依赖 */
        if (fs.existsSync(path.join(path.dirname(file), spec))) continue
        try {
          createRequire(file).resolve(spec)
          continue
        } catch {}
        missing.set(spec, [...(missing.get(spec) || []), path.relative(CWD, file).replace(/\\/g, '/')])
      }
    }
    if (missing.size) targets.set(dir, missing)
  }

  const total = [...targets.values()].reduce((n, m) => n + m.size, 0)
  if (!total) return ok(`${scanned} 个插件文件，依赖齐全，没有缺失`)

  console.log()
  for (const [dir, missing] of targets) {
    info(`${path.relative(CWD, dir).replace(/\\/g, '/')} 缺失 ${missing.size} 个依赖：`)
    for (const [name, files] of missing)
      console.log(`    ${color(31, name)} ← ${files.slice(0, 3).join(' · ')}${files.length > 3 ? ' …' : ''}`)
  }
  console.log()

  /** 逐目录安装：无清单时在真正安装前创建私有清单，依赖始终安装到对应插件目录 */
  const jobs = []
  for (const [dir, missing] of targets) {
    const manifest = nearestPackage(dir)
    const specs = [...missing.keys()].map(name => {
      const ver = manifest.metadata.dependencies?.[name] || manifest.metadata.devDependencies?.[name]
      if (name === 'migao') return `${name}@link:${ROOT}`
      if (ver && /^(link|file):/.test(ver)) {
        const colon = ver.indexOf(':')
        return `${name}@${ver.slice(0,colon+1)}${path.resolve(manifest.directory,ver.slice(colon+1))}`
      }
      if (!ver) return name
      return `${name}@${ver}`
    })
    const rel = path.relative(CWD, dir).replace(/\\/g, '/')
    const hasPkg = fs.existsSync(path.join(dir, 'package.json'))
    jobs.push({
      dir,
      specs,
      hasPkg,
      args: ['--dir', dir, 'add', '--ignore-workspace', ...specs],
      text: `pnpm --dir ${JSON.stringify(dir)} add --ignore-workspace ${specs.join(' ')}`,
    })
  }

  if (dry) {
    info('--dry：不会真的安装。将要执行：')
    for (const job of jobs) console.log(`    ${job.text}`)
    return
  }

  for (const job of jobs) {
    info(`安装中：${job.text}`)
    if (!job.hasPkg) fs.writeFileSync(path.join(job.dir, 'package.json'), JSON.stringify({private:true,type:'module'},null,2)+'\n', {flag:'wx'})
    const ret = spawnCmd('pnpm', job.args, { cwd: CWD, stdio: 'inherit' })
    if (ret.status !== 0) {
      const detail = `${ret.stdout || ''}${ret.stderr || ''}`.trim().split('\n').slice(-3).join('\n        ')
      fail(`安装失败：\n${detail}\n        也可手动执行：${job.text}`)
    }
    ok(`已安装 ${job.specs.length} 个依赖 → ${path.relative(CWD, job.dir).replace(/\\/g, '/')}`)
  }
  ok('发 #重载 或 #重启 后生效')
}

function cmdHelp() {
  console.log(`MiGao CLI   （node migao.mjs <命令>；全局安装后可用 migao <命令>）

  命令            简写            说明
  ─────────────────────────────────────────────────────────────
  init            i             安装依赖 + 编译内核 + 生成配置
  start           s             pm2 后台启动（自动检查依赖/构建/配置）
  start --fg      f             前台启动（Ctrl+C 退出）
  session         m             在 tmux 会话里启动，可随时脱离/接回（服务器推荐）
  attach          at            接回 tmux/screen 会话（实时日志 + 可输入指令）
  stop            x             停止
  restart [目标]  r / rs        重启；目标：icqq|qq、qqbot|qb、stats|统计
  log [条数]       l             查看日志（-f 持续输出）
  status          st            环境与运行状态（doctor 同义）
  stats                         status / verify [--deep] / backup / rebuild / reparse / rollback
  list            ls            列出 plugins/ 下的插件目录
  create <名称>    c             生成插件骨架（--dsl 函数式 / --dir 独立目录）
  add <git地址>    a             安装第三方插件（克隆到 plugins/ 并装依赖）
                                  --name 目录名 可指定插件目录名（URL 写前面）
  tune                         一键内存优化（堆上限/浏览器释放），--show 查看、--revert 还原
  build           b             编译内核
  config          list | check | show | diff
  deps            d             扫描 plugins/ 下 JS 插件，一键装齐缺失的依赖（--dry 只看不装）
  flush                         清空 pm2 日志文件
  help            h / ?         本说明

  等价 npm scripts：pnpm setup / pnpm start / pnpm stop / pnpm rs / pnpm log / pnpm build

  服务器上想「进程常驻 + 看实时日志 + 能敲 #重启」，用：
    node migao.mjs data journal   只读查看待确认计数批次
    node migao.mjs m         启动进 tmux（首次新建，之后接管已有会话）
    Ctrl+B 再按 D        脱离，进程继续跑（SSH 断了也不受影响）
    node migao.mjs attach    重新接上：日志与终端输入都还在
  会话名默认 MiGao，可用 MIGAO_SESSION 覆盖。`)
}

const [cmd = 'help', ...args] = process.argv.slice(2)
/** 命令表：长命令 + 短别名 */
const commands = {
  stats: async () => (await import('./src/cli/statistics.mjs')).stats(args),
  data: () => {
    if (args.length !== 1 || args[0] !== 'journal') fail('用法 node migao.mjs data journal')
    const result = spawnSync(process.execPath, [path.join(ROOT,'src/cli/maintenance/count-journal.mjs')], { cwd: CWD, stdio: 'inherit' })
    process.exitCode = result.status ?? 1
  },
  // 安装/初始化
  config: async () => {
    try { await (await import('./src/cli/config.mjs')).main(args) }
    catch (error) { fail(error.message) }
  },
  init: cmdInit,
  i: cmdInit,
  setup: cmdInit,
  // 插件
  create: () => cmdCreate(args),
  c: () => cmdCreate(args),
  new: () => cmdCreate(args),
  add: () => cmdAdd(args),
  a: () => cmdAdd(args),
  install: () => cmdAdd(args),
  list: cmdList,
  ls: cmdList,
  // 运行
  start: () => cmdStart(args),
  s: () => cmdStart(args),
  run: () => cmdStart(args),
  f: () => cmdStart(['--fg']),
  fg: () => cmdStart(['--fg']),
  // 可重连的常驻会话（tmux / screen）
  session: () => cmdSession(args),
  tmux: () => cmdSession(args),
  m: () => cmdSession(args),
  attach: cmdAttach,
  at: cmdAttach,
  stop: cmdStop,
  x: cmdStop,
  kill: cmdStop,
  restart: () => cmdRestart(args),
  r: () => cmdRestart(args),
  rs: () => cmdRestart(args),
  // 观测
  log: () => cmdLog(args),
  l: () => cmdLog(args),
  logs: () => cmdLog(args),
  doctor: cmdStatus,
  status: cmdStatus,
  st: cmdStatus,
  info: cmdStatus,
  flush: cmdFlush,
  // 优化
  tune: () => cmdTune(args),
  // 依赖
  deps: () => cmdDeps(args),
  d: () => cmdDeps(args),
  // 开发
  build: cmdBuild,
  b: cmdBuild,
  help: cmdHelp,
  h: cmdHelp,
  '?': cmdHelp,
}

if (!commands[cmd]) {
  const { pluginAdmin } = await import('./src/cli/plugin-admin.mjs')
  try {
    const paths = runtimePaths(CWD)
    if (!(await pluginAdmin(cmd, args, { installRoot: ROOT, runtimeRoot: CWD, paths, configRoot: configRoot(), start: options => cmdStart(options?.foreground ? ['--fg'] : []), portBusy: () => portBusy(serverPort()) }))) {
      warn(`未知命令：${cmd}`); cmdHelp(); process.exitCode = 1
    }
  } catch (error) { fail(error.message) }
} else await commands[cmd]()
