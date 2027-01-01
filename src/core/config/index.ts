import { ensurePm2Config } from '../../../src/bootstrap/instance-config.js'
import { validateConfig } from './validate.js'
/**
 * 配置中心（兼容 Mys-plugin 使用的 config 形态）
 * cfg 是 Proxy：未定义的属性回落为 getAllCfg(prop)，即 default_config 与用户配置的合并结果。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { defaultRoot, configRoot, sections, readObject, logical, mergeConfig, sources, writeObject } from '../../../src/bootstrap/config-layout.js'
import { closeAll } from '../resource-scope.js'
import { logger } from '../log.js'

const requireModule = createRequire(import.meta.url)
let chokidarModule: any

function validId(id: unknown): id is string | number {
  return typeof id === 'string' ? id.length > 0 : typeof id === 'number' && Number.isSafeInteger(id) && id > 0
}

/** id 对齐到 log_align 宽度（此处自带实现：util 依赖 config，反向 import 会成环） */
function makeId(id: string) {
  const align: string | undefined = (globalThis as any).cfg?.bot?.log_align
  if (!align) return id
  const pad = (align.length - id.length) / 2
  if (pad > 0) return `${' '.repeat(Math.ceil(pad))}${id}${' '.repeat(Math.floor(pad))}`
  if (pad < 0) return `${id.slice(0, align.length - 1)}.`
  return id
}

/** 配置文件读取错误时安全记录（Bot 可能尚未创建） */
function safeLog(msg: any) {
  try {
    logger.warn(logger.blue(`[${makeId('Config')}]`), msg)
  } catch {
    /* ignore */
  }
}

export class Cfg {
  private static readonly MAX_GROUP_CACHE = 2048
  config: Record<string, any> = {}
  watcher: Record<string, any> = {}
  _package?: Record<string, any>
  /** getAllCfg 合并结果缓存，配置变更时失效 */
  mergedCache = new Map<string, any>()
  /** 群配置 4 层合并结果缓存，(bot_id,group_id) → 配置 */
  groupCache = new Map<string, any>()

  /** 用户配置目录，可用 MIGAO_CONFIG_DIR 覆盖（测试/多实例隔离） */
  get userDir(): string {
    return configRoot()
  }

  initialized = false
  private watching = false
  readonly defaultDir = defaultRoot

  constructor() {
    return new Proxy(this, {
      get: (target: any, prop: string | symbol) => {
        if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON' || prop === 'inspect') {
          return Reflect.get(target, prop)
        }
        const value = target[prop]
        if (value !== undefined) return value
        return target.getAllCfg(String(prop))
      },
    })
  }

  file(name: string) { return path.join(this.userDir, name + '.yaml') }

  updatePermissions(change: (settings: any) => void) {
    const file = this.file('permissions')
    const current = fs.existsSync(file) ? this.parse(file,'permissions') : {}
    const next = mergeConfig(this.getdefSet('permissions'), current)
    change(next)
    validateConfig('permissions',next,file)
    writeObject(file,next)
    this.reload(file,'permissions')
  }

  initCfg(opts: { watch?: boolean } = {}) {
    if (this.initialized) return
    const dir = this.userDir
    ensurePm2Config(path.resolve(defaultRoot, '..'))
    this.config = {}
    this.mergedCache.clear()
    this.groupCache.clear()
    // Validate before registering any watchers.
    for (const name of sections) this.getYaml('config', name)
    this.watching = opts.watch !== false && this.getAllCfg('bot').file_watch !== false
    this.initialized = true
    if (!this.watching) return
    for (const key of Object.keys(this.config)) {
      const [type, name] = key.split('.')
      this.watch(path.join(type === 'config' ? dir : this.defaultDir, name + '.yaml'), name, type)
    }
  }

  async close() {
    this.watching = false
    const watchers = Object.values(this.watcher)
    this.watcher = {}
    await closeAll(watchers.map(w => () => { w.cancelPending?.(); return w.close?.() }), 'config watchers')
  }

  private parse(file: string, name: string) {
    const value = readObject(file)
    mergeConfig(value)
    validateConfig(name, value, file)
    return value
  }

  reload(file: string, name: string, type = 'config') {
    const value = fs.existsSync(file) ? this.parse(file, name) : {}
    const otherKey = (type === 'config' ? 'default_config.' : 'config.') + name
    const other = this.config[otherKey]
    const previous = this.config[`${type}.${name}`]
    if (name === 'plugins' && ['builtin_adapters','disabled_system'].some(k =>
      JSON.stringify(previous?.[k]) !== JSON.stringify(value[k]))) {
      logger.warn('内置模块名单已修改，请重启实例以完整应用，当前已加载的模块仍在运行')
    }
    this.invalidate(name)
    if (other !== undefined) this.config[otherKey] = other
    this.config[`${type}.${name}`] = value
    if (['core', 'migao'].includes(name)) this._package = undefined
  }

  /** 主人账号 [bot_id, user_id][] */
  get master(): Record<string, string[]> {
    const other = this.getAllCfg('other')
    let master = other.master || []
    if (!Array.isArray(master)) master = [master]

    const masters: Record<string, string[]> = Object.create(null)
    for (let i of master) {
      i = String(i).split(':')
      const bot_id = i.shift() as string
      const user_id = i.join(':')
      if (Array.isArray(masters[bot_id])) masters[bot_id].push(user_id)
      else masters[bot_id] = [user_id]
    }
    return masters
  }

  /** 仅本机 stdin 适配器设置此标记，协议事件无法通过 JSON 携带 Symbol。 */
  isLocalStdin(e: any): boolean {
    return e?.self_id === 'stdin' && e?.user_id === 'stdin' && e?.[Symbol.for('migao.internal.stdin')] === true
  }

  /** 主人判断和验证码绑定使用相同的身份校验，禁止对象/数组被隐式转换成账号。 */
  hasValidIdentity(e: any): boolean {
    const { self_id, user_id } = e || {}
    if (!validId(self_id) || !validId(user_id)) return false
    if (self_id === 'stdin') return this.isLocalStdin(e)
    if (e.post_type !== 'message' && !e.message_type) return true
    if (e.anonymous || e.sub_type === 'anonymous') return false
    const sameUser = (id: unknown) => validId(id) && String(id) === String(user_id)
    const icqq = e.bot?.adapter?.name === 'ICQQ' || e.adapter_name === 'ICQQ'
    if ((icqq || e.sender?.user_id != null) && !sameUser(e.sender?.user_id)) return false
    if (icqq) {
      if (e.message_type === 'private' && !sameUser(e.from_id)) return false
      if (e.member?.user_id != null && !sameUser(e.member.user_id)) return false
      if (e.bot?.sdk?.uin != null && String(e.bot.sdk.uin) !== String(self_id)) return false
    }
    return true
  }

  isMasterEvent(e: any): boolean {
    if (!this.hasValidIdentity(e)) return false
    const users = this.master[e.self_id]
    if (!Array.isArray(users)) return false
    const userId = String(e.user_id)
    if (users.includes(userId)) return true
    /** 绑定真实号码后 e.user_id 会变成 QQ 号；仍用适配器保留的原始平台 ID 匹配旧主人项。 */
    const identity = e.statisticsIdentity
    if (!identity || String(identity.account ?? '') !== String(e.self_id)) return false
    const platformUser = identity.user == null ? '' : String(identity.user)
    if (!platformUser) return false
    const scopedPrefix = String(e.self_id)
    return users.some((entry) => {
      const value = String(entry)
      if (value === platformUser) return true
      if (!value.startsWith(scopedPrefix)) return false
      const rest = value.slice(scopedPrefix.length)
      return rest === platformUser ||
        (rest.length === platformUser.length + 1 && !/[A-Za-z0-9]/.test(rest[0]) && rest.slice(1) === platformUser)
    })
  }

  get masterQQ(): Array<number | string> {
    const other = this.getAllCfg('other')
    let masterQQ = other.masterQQ || []
    if (!Array.isArray(masterQQ)) masterQQ = [masterQQ]
    return masterQQ.map((i: any) => Number(i) || i)
  }

  /** 机器人账号 */
  get uin(): string[] {
    return Object.keys(this.master)
  }
  get qq(): string[] {
    return this.uin
  }

  /** package.json；对外使用 MiGao 名称与真实版本，保留原始包名/版本到 real_name / real_version */
  get package(): Record<string, any> {
    if (this._package) return this._package
    let pkg: Record<string, any> = {}
    try {
      pkg = JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
    } catch (err) {
      safeLog(`[Config] 读取 package.json 失败：${err}`)
    }
    const name = this.frameworkName
    const version = this.frameworkVersion
    if (name && name !== pkg.name)
      pkg = { ...pkg, real_name: pkg.name, real_version: pkg.version, name, version }
    return (this._package = pkg)
  }

  /** 对外暴露的框架名 */
  get frameworkName(): string {
    return 'MiGao'
  }

  /** 框架版本号：只使用 package.json 的真实版本 */
  get frameworkVersion(): string {
    return JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version
  }

  /** Mys-plugin 兼容开关（config/compat.yaml → yunzai） */
  getCompat() {
    return this.getAllCfg('compat').yunzai || {}
  }

  getPerf() {
    return this.getAllCfg('migao').perf || {}
  }

  /** Optional process isolation: Core keeps plugins/rendering while hosts own platform and stats workers. */
  isolation(): { stats: boolean; adapters: boolean } {
    const value = this.getAllCfg('core').process_isolation || {}
    return { stats: value.stats === true, adapters: value.adapters === true }
  }

  /** 群配置 4 层合并：default → bot:default → group → bot:group */
  getGroup(bot_id: string | number = '', group_id: string | number = ''): Record<string, any> {
    const key = `${bot_id}:${group_id}`
    const cached = this.groupCache.get(key)
    if (cached) {
      this.groupCache.delete(key)
      this.groupCache.set(key, cached)
      return cached
    }
    const config = this.getAllCfg('group')
    const merged = {
      ...config.default,
      ...config[`${bot_id}:default`],
      ...config[group_id],
      ...config[`${bot_id}:${group_id}`],
    }
    this.groupCache.set(key, merged)
    if (this.groupCache.size > Cfg.MAX_GROUP_CACHE) {
      const oldest = this.groupCache.keys().next()
      if (!oldest.done) this.groupCache.delete(oldest.value)
    }
    return merged
  }

  /** other 配置 */
  getOther(): Record<string, any> {
    return this.getAllCfg('other')
  }

  getdefSet(name: string) {
    return this.getYaml('default_config', name)
  }

  getConfig(name: string) {
    return this.getYaml('config', name)
  }

  /** default_config 与用户配置合并；结果缓存于消息分发热路径，配置变更时失效 */
  getAllCfg(name: string): Record<string, any> {
    const cached = this.mergedCache.get(name)
    if (cached) return cached
    const resolve = (section: string) => mergeConfig(this.getdefSet(section), this.getConfig(section))
    const merged = logical(name, resolve)
    this.mergedCache.set(name, merged)
    return merged
  }

  /** 使某配置及其群配置缓存失效（含 getYaml 自己的解析缓存，否则写完配置再读还是旧值） */
  invalidate(name: string) {
    this.mergedCache.delete(name)
    for (const [alias, keys] of Object.entries(sources)) if (keys.includes(name)) this.mergedCache.delete(alias)
    if (name === 'migao') this.mergedCache.delete('migao')
    this.groupCache.clear()
    delete this.config[`config.${name}`]
    delete this.config[`default_config.${name}`]
  }

  getYaml(type: string, name: string): any {
    const key = `${type}.${name}`
    if (key in this.config) return this.config[key]
    const base = type === 'config' ? this.userDir : this.defaultDir
    const file = path.join(base, `${name}.yaml`)
    try {
      this.config[key] = this.parse(file, name)
    } catch (err: any) {
      if (err?.code === 'ENOENT') { this.watch(file, name, type); return (this.config[key] = {}) }
      throw err
    }
    this.watch(file, name, type)
    return this.config[key]
  }

  watch(file: string, name: string, type = 'default_config') {
    if (!this.initialized || !this.watching) return
    const key = `${type}.${name}`
    if (this.watcher[key]) return
    // 已在 getYaml/initCfg 读取初始快照；首次扫描的 add 不是配置变更。
    // 仍接收 ready 后真实新增/重建文件的 add，以及 change、unlink。
    chokidarModule ||= requireModule('chokidar')
    const watcher = chokidarModule.watch(file, { ignoreInitial: true })
    let timer: NodeJS.Timeout | undefined
    watcher.on('all', (event: string) => {
      if (!['change', 'add', 'unlink'].includes(event)) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        try { this.reload(file, name, type) }
        catch (error) { safeLog(`[Config] 保留有效配置：${error}`); return }
        // package.json 相关内容可能随配置变化
        if (['core', 'migao'].includes(name)) this._package = undefined
        if (typeof (globalThis as any).Bot !== 'object') return
        const action = event === 'add' ? '新增' : event === 'unlink' ? '删除' : '修改'
        logger.mark(logger.blue(`[${makeId('Config')}]`), `${action}配置文件 [${type}] [${name}]`)
        const hook = `change_${name}`
        if (hook in this) void Promise.resolve((this as any)[hook]()).catch(safeLog)
      }, 5000)
    })
    ;(watcher as any).cancelPending = () => clearTimeout(timer)
    this.watcher[key] = watcher
  }

  async change_logger() {
    const { cleanupOldLogs, setLog } = await import('../log.js')
    setLog()
    cleanupOldLogs()
  }
}

const cfg = new Cfg() as Cfg & Record<string, any>
/** 日志对齐（log.ts）与配置模块自身都要读它，挂到全局可避免 log ←→ config 循环 import */
;(globalThis as any).cfg = cfg
export default cfg
