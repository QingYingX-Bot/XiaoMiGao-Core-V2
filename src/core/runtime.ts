import { runtimePaths } from '../../src/bootstrap/paths.js'
import { pluginResources } from '../../src/bootstrap/plugin-paths.js'
/**
 * Runtime（e.runtime）
 *
 * 轻量挂载到每条消息：默认不初始化用户信息，也不自动加载任何外部生态。
 * 第三方可通过 Runtime.use() 注册 provider（initUser / getMysInfo / getUid / createMysApi），
 * 需要 e.runtime 的旧云崽插件从 provider 取数据；没有 provider 时相关方法返回 false / undefined。
 */
import type { MiGaoEvent, RenderOptions } from './types.js'
import cfg from './config/index.js'
import common from './common.js'
import Handler from './handler.js'
import { migaoFooter } from './branding.js'

export interface RuntimeProvider {
  name: string
  /** 是否需要在分发前初始化用户信息 */
  eagerUser?: boolean
  initUser?: (e: MiGaoEvent, runtime: Runtime) => any
  getMysInfo?: (e: MiGaoEvent, targetType: string, runtime: Runtime) => any
  getUid?: (e: MiGaoEvent, runtime: Runtime) => any
  createMysApi?: (uid: any, ck: any, option: any, isSr: boolean, runtime: Runtime) => any
}

export default class Runtime {
  static providers: RuntimeProvider[] = []

  /** 注册扩展（第三方接入点） */
  static use(provider: RuntimeProvider) {
    this.providers.push(provider)
    return this
  }

  e: MiGaoEvent
  handler: { has: typeof Handler.has; call: typeof Handler.call; callAll: typeof Handler.callAll }
  private _userReady?: Promise<any>

  constructor(e: MiGaoEvent) {
    this.e = e
    this.handler = {
      has: Handler.has,
      call: Handler.call,
      callAll: Handler.callAll,
    }
  }

  /** 兼容：云崽在分发前调用 Runtime.init(e) */
  static async init(e: MiGaoEvent) {
    const runtime = new Runtime(e)
    e.runtime = runtime
    if (Runtime.providers.some(p => p.eagerUser)) await runtime.ready()
    return runtime
  }

  /** MiGao：轻量挂载，重活留给首次访问 */
  static attach(e: MiGaoEvent) {
    if (e.runtime) return e.runtime
    const runtime = new Runtime(e)
    Object.defineProperty(e, 'runtime', {
      value: runtime,
      writable: true,
      configurable: true,
      enumerable: false,
    })
    if (Runtime.providers.length) runtime.ready().catch(() => {})
    return runtime
  }

  /** 用户信息懒初始化，重复调用复用同一 Promise */
  ready() {
    this._userReady ??= (async () => {
      for (const provider of Runtime.providers) if (provider.initUser) await provider.initUser(this.e, this)
      return this
    })()
    return this._userReady
  }

  get uid() {
    return this.user?.uid
  }

  get hasCk() {
    return this.user?.hasCk
  }

  get user() {
    return this.e.user
  }

  get cfg() {
    return cfg
  }

  get common() {
    return common
  }

  async getMysInfo(targetType = 'all') {
    for (const provider of Runtime.providers)
      if (provider.getMysInfo) return provider.getMysInfo(this.e, targetType, this)
    return false
  }

  async getUid() {
    for (const provider of Runtime.providers) if (provider.getUid) return provider.getUid(this.e, this)
    return undefined
  }

  async getMysApi(targetType = 'all', option: any = {}, isSr = false) {
    for (const provider of Runtime.providers)
      if (provider.createMysApi) {
        const mys = await this.getMysInfo(targetType)
        if (!mys?.uid || !mys?.ckInfo?.ck) return false
        return provider.createMysApi(mys.uid, mys.ckInfo.ck, option, isSr, this)
      }
    return false
  }

  createMysApi(uid: any, ck: any, option: any, isSr = false) {
    for (const provider of Runtime.providers)
      if (provider.createMysApi) return provider.createMysApi(uid, ck, option, isSr, this)
    return false
  }

  /** 渲染并发送图片，兼容云崽 e.runtime.render；cfg 见 RenderOptions */
  async render(pluginName: string, path: string, data: any = {}, cfgIn: RenderOptions = {}) {
    const { default: renderService } = await import('../render/index.js')

    let filePath = path.replace(/\.html$/, '')
    const paths = filePath.split('/').filter(Boolean)
    filePath = paths.join('/')

    await (globalThis as any).Bot.mkdir(`${runtimePaths().temp}/html/${pluginName}/${filePath}`)

    const resources = pluginResources(pluginName, filePath + '.html')
    const pluResPath = resources.url

    let out = {
      sys: { scale: 1 },
      copyright: migaoFooter(),
      _res_path: pluResPath,

      ...data,

      _plugin: pluginName,
      _htmlPath: filePath,
      pluResPath,
      tplFile: resources.template,
      saveId: data.saveId || data.save_id || paths[paths.length - 1],
    }

    if (cfgIn.beforeRender) out = cfgIn.beforeRender({ data: out }) || out

    if (process.argv.includes('dev')) {
      const saveDir = `${runtimePaths().temp}/view-data/${pluginName}`
      await (globalThis as any).Bot.mkdir(saveDir)
      const file = `${saveDir}/${out._htmlPath.split('/').join('_')}.json`
      const fs = await import('node:fs/promises')
      await fs.writeFile(file, JSON.stringify(out))
    }

    const event = this.e as any
    const account = event?.statisticsIdentity?.account || event?.account?.id || event?.self_id
    const base64 = await renderService.screenshot(`${pluginName}/${filePath}`, { ...out, statisticsAccount: account })
    if (cfgIn.retType === 'base64') return base64

    let ret: any = true
    if (base64) {
      if (cfgIn.recallMsg) ret = await this.e.reply?.(base64, false, {})
      else ret = await this.e.reply?.(base64)
    }
    return cfgIn.retType === 'msgId' ? ret : true
  }
}
