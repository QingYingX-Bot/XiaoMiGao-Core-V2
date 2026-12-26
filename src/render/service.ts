import { timings } from '../statistics/timings.js'
import { validateConfig } from '../core/config/validate.js'
import type { RenderBackend, RendererOptions } from './contracts.js'
/**
 * 渲染后端加载器：扫描 renderers/<name>/index.js（默认导出 (config) => renderer）
 * 后端契约 { id, type, render(name, data) }，渲染时依序尝试并返回首个成功结果。
 */
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { ResourceScope, within } from '../core/resource-scope.js'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { defaultRoot, mergeConfig, readObject } from '../../src/bootstrap/config-layout.js'
import { logger } from '../core/log.js'
import cfg from '../core/config/index.js'
import util from '../core/util.js'
import { RenderCache, type RenderCacheOptions } from './cache.js'
import { findStaticCompatibilityIssue, hasExecutableScript, isShotiumTransientError } from './compat.js'
import { formatBytes, formatLabel, summarizeImages } from './image.js'
import type { PreparedTemplate } from './Renderer.js'

/** 优先用注入的全局 segment，未注入时回退到内核实现 */
async function getSegment() {
  const g = globalThis as any
  if (g.segment) return g.segment
  try {
    const mod: any = await import('../core/segment.js')
    return mod.default
  } catch {
    return undefined
  }
}

function getBackendStats(res: any, backend: any): any {
  if (res && typeof res === 'object' && res.__renderStats) return res.__renderStats
  return backend?.lastStats
}

function fallbackFormatFor(data: any, backendId: string): string {
  if (data.multiPage && backendId === 'puppeteer') return 'jpeg'
  return data.imgType || (backendId === 'puppeteer' ? 'jpeg' : 'png')
}

export class RendererLoader {
  renderers = new Map<string, RenderBackend>()
  dir = process.env.MIGAO_RENDERERS_DIR || (fs.existsSync('renderers') ? 'renderers' : fileURLToPath(new URL('../../renderers/', import.meta.url)))
  script_renderers: any[] = []
  noscript_renderers: any[] = []
  loaded = false

  private loading?: Promise<this>
  private readonly loadAbort = new AbortController()
  private active = 0
  private waiting: Array<() => void> = []
  private failures = new Map<string, number>()
  private fallbackTemplates = new Map<string, { template: string; reason: string }>()
  private warnedCompatibility = new Set<string>()
  private cacheInstance?: RenderCache
  constructor(readonly options: RendererOptions = {}) {}

  status() {
    return {
      active: this.active,
      pending: this.inFlight.size,
      waiting: this.waiting.length,
      concurrency: this.options.concurrency ?? cfg.renderer?.concurrency ?? 2,
      stopping: this.isStopping,
      cache: this.getCache().status(),
      fallbacks: [...this.fallbackTemplates.values()].map(item => ({ template: item.template, reason: item.reason })),
      backends: [...this.renderers.values()].map(b => ({
        id: b.id,
        type: b.type,
        runtime: b.status?.(),
        capabilities: b.capabilities ?? ['image'],
        failures: this.failures.get(b.id) ?? 0,
      })),
    }
  }

  private getCache(): RenderCache {
    if (!this.cacheInstance) {
      const base = (cfg.renderer?.cache ?? {}) as RenderCacheOptions
      const override = (this.options.cache ?? {}) as RenderCacheOptions
      this.cacheInstance = new RenderCache(mergeConfig(base, override) as RenderCacheOptions)
    }
    return this.cacheInstance
  }

  load(): Promise<this> { return this.loading ??= this.loadBackends() }
  private async loadBackends() {
    if (this.stopping) throw new Error('Renderer service stopped')
    if (this.loaded) return this
    if (!fs.existsSync(this.dir)) {
      this.loaded = true
      util.makeLog('warn', '未找到 renderers 目录，渲染功能不可用', 'Render')
      return this
    }

    const subFolders = fs.readdirSync(this.dir, { withFileTypes: true }).filter(d => d.isDirectory())
    for (const subFolder of subFolders) {
      if (this.loadAbort.signal.aborted) return this
      const name = subFolder.name
      try {
        /** 动态 import 的相对说明符以本文件为基准，故必须传绝对路径 URL */
        const rendererUrl = pathToFileURL(path.resolve(this.dir, name, 'index.js')).href
        const renderer = await this.acquire(name, async signal => {
          const rendererFn = (await import(rendererUrl)).default
          signal.throwIfAborted()
          const defaults = path.join(defaultRoot,'renderers',name+'.yaml')
          const fallback = path.join(this.dir,name,'config_default.yaml')
          const rendererCfg = mergeConfig(readObject(fs.existsSync(defaults) ? defaults : fallback), readObject(cfg.file('renderers/'+name)))
          if (fs.existsSync(defaults)) validateConfig('renderers/'+name,rendererCfg,cfg.file('renderers/'+name))
          return rendererFn(rendererCfg, { signal })
        })
        if (this.stopping) { await this.cleanupBackend(renderer, name); return this }
        if (!renderer?.id || !renderer?.type || typeof renderer.render !== 'function') {
          util.makeLog('warn', `渲染后端 ${renderer?.id || name} 不可用`, 'Render')
          await this.cleanupBackend(renderer, name)
          continue
        }
        if (this.renderers.has(renderer.id)) {
          await this.cleanupBackend(renderer, name)
          throw new Error(`Duplicate renderer id: ${renderer.id}`)
        }
        if (this.released.has(renderer)) throw new Error('Renderer already released')
        this.renderers.set(renderer.id, renderer)
        util.makeLog(
          'info',
          `渲染后端 ${logger.green(renderer.id)} 已就绪 · 类型 ${renderer.type} · 支持 script ${renderer.support_script ? '是' : '否'}${
            typeof renderer.info === 'string' ? ` · ${renderer.info}` : ''
          }`,
          'Render',
        )
      } catch (err) {
        util.makeLog('error', `渲染后端 ${name} 加载失败 · ${(err as any)?.message || err}`, 'Render')
      }
    }

    const renderers = [...this.renderers.values()]
    this.script_renderers = [
      ...renderers.filter(i => i.support_script),
      ...renderers.filter(i => !i.support_script),
    ]
    this.noscript_renderers = [
      ...renderers.filter(i => !i.support_script),
      ...renderers.filter(i => i.support_script),
    ]
    this.loaded = true
    return this
  }

  /** Use the same backend contract for shutdown, rejection and late acquisition. */
  private readonly released = new WeakSet<object>()
  private cleanupBackend(backend: any, name: string): Promise<unknown> {
    return within(() => {
      if (!backend || (typeof backend !== 'object' && typeof backend !== 'function')) return
      if (this.released.has(backend) || [...this.renderers.values()].includes(backend)) return
      this.released.add(backend)
      if (typeof backend.dispose === 'function') return backend.dispose()
      if (typeof backend.stop !== 'function') return
      if (backend.browser) return backend.stop(backend.browser)
      return backend.stop()
    }, 2000, `renderer ${name} cleanup`)
  }

  /** Import and factory share one budget. Late objects remain owned by this loader. */
  private async acquire(name: string, factory: (signal: AbortSignal) => Promise<any>) {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, this.loadAbort.signal])
    const ms = this.options.initTimeoutMs ?? cfg.renderer?.init_timeout_ms ?? 10000
    if (!Number.isFinite(ms) || ms <= 0) throw new Error('Invalid renderer initialization timeout')
    const timer = setTimeout(() => controller.abort(new Error(`Renderer initialization deadline exceeded: ${name}`)), ms)
    let abort: (() => void) | undefined
    const work = Promise.resolve().then(() => { signal.throwIfAborted(); return factory(signal) }).then(async renderer => {
      if (signal.aborted) {
        try { await this.cleanupBackend(renderer, `${name} late`) }
        catch (error) { util.makeLog('error', `渲染后端 ${name} 迟到清理失败 · ${(error as Error).message}`, 'Render') }
        signal.throwIfAborted()
      }
      return renderer
    })
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
      })])
    } finally {
      clearTimeout(timer)
      if (abort) signal.removeEventListener('abort', abort)
    }
  }

  get isStopping() { return Boolean(this.stopping) }

  getRenderer(name: string | undefined = cfg.renderer?.name) {
    if (!name || !this.renderers.has(name)) return this
    const backend = this.renderers.get(name)!
    return new Proxy(backend as any, { get: (target, prop) => {
      if (prop === 'render') return (title: string, data: any) => this.render(title, { ...data, renderer: name })
      const value = Reflect.get(target, prop, target)
      if (typeof value !== 'function') return value
      return (...args: any[]) => {
        if (this.isStopping) throw new Error('Renderer service stopped')
        const result = value.apply(target, args)
        if (result && typeof result.then === 'function') {
          const work = Promise.resolve(result)
          this.inFlight.add(work)
          void work.finally(() => this.inFlight.delete(work)).catch(() => {})
          return work
        }
        return result
      }
    } })
  }

  private inFlight = new Set<Promise<any>>()
  render(name: string, data: any): Promise<any> {
    if (this.stopping) return Promise.reject(new Error('Renderer is stopping'))
    if (this.inFlight.size >= (this.options.maxPending ?? cfg.renderer?.max_pending ?? 64)) return Promise.reject(new Error('Renderer overloaded'))
    const queuedAt = Date.now()
    const work = this.schedule(name, data, queuedAt)
    this.inFlight.add(work)
    void work.finally(() => this.inFlight.delete(work)).catch(() => {})
    return work
  }

  private async schedule(name: string, data: any, queuedAt: number) {
    if (this.active >= (this.options.concurrency ?? cfg.renderer?.concurrency ?? 2)) await new Promise<void>(resolve => this.waiting.push(resolve))
    else this.active++
    try { return await this.renderRequest(name, { ...data }, queuedAt) }
    finally { const next = this.waiting.shift(); if (next) next(); else this.active-- }
  }

  private recordRender(sample: any, message: string) {
    if (timings.hasSubscribers && !sample.isProbe) {
      const sampleTimings: Record<string, number> = { 图片渲染: sample.durationMs }
      if (sample.queueMs != null) sampleTimings['渲染排队'] = sample.queueMs
      timings.publish(sampleTimings)
    }
    const log = (result?: any) => {
      const c = result?.counts
      const counts = c
        ? ` · 该模板${c.day}第 ${c.template} 次 · 插件[${sample.pluginKey}] ${c.plugin} 次 · 全局 ${c.total} 次` +
          (c.cache ? ` · 全局命中 ${c.cache} 次` : '')
        : ''
      util.makeLog(sample.ok ? 'mark' : 'error', message + counts, 'Render')
    }
    // Do not hold a renderer slot waiting for the statistics worker.
    let result
    try { result = (globalThis as any).Bot?.statistics?.renderEvent?.(sample) } catch { return log() }
    if (!result?.then) return log(result)
    let done = false
    const finish = (row?: any) => {
      if (done) return
      done = true
      clearTimeout(timer)
      log(row)
    }
    const timer = setTimeout(finish, 500)
    void Promise.resolve(result).then(finish, () => finish())
  }

  private markShotiumFallback(key: string, name: string, reason: string) {
    if (this.fallbackTemplates.has(key)) return
    this.fallbackTemplates.set(key, { template: name, reason })
    util.makeLog('warn', `Shotium 兼容性回退 · ${name} · ${reason} · 后续改用 Puppeteer`, 'Render')
  }

  private warnCompatibility(key: string, name: string, reason: string) {
    const id = `${key}\u0000${reason}`
    if (this.warnedCompatibility.has(id)) return
    this.warnedCompatibility.add(id)
    util.makeLog('warn', `Shotium 兼容性提示 · ${name} · ${reason}`, 'Render')
  }

  private buildCacheKey(name: string, data: any, prepared: PreparedTemplate): string {
    const options = {
      resourceVersion: data.resourceVersion ?? null,
      imgType: data.imgType ?? null,
      quality: data.quality ?? null,
      scale: data.scale ?? null,
      defaultScale: {
        shotium: (this.renderers.get('shotium') as any)?.config?.scale ?? null,
        puppeteer: (this.renderers.get('puppeteer') as any)?.config?.scale ?? null,
      },
      selector: data.selector ?? null,
      viewport: data.viewport ?? null,
      expandViewport: data.expandViewport ?? null,
      omitBackground: data.omitBackground ?? null,
      multiPage: Boolean(data.multiPage),
      multiPageHeight: data.multiPageHeight ?? null,
      waitUntil: data.pageGotoParams?.waitUntil ?? null,
      renderer: data.renderer ?? null,
    }
    const hash = createHash('sha256')
    hash.update(`migao-render-v1\0${name}\0${path.resolve(String(data.tplFile))}\0${path.dirname(path.resolve(prepared.originalPath))}\0`)
    hash.update(JSON.stringify(options))
    hash.update('\0')
    hash.update(prepared.html)
    return hash.digest('hex')
  }

  private async completeRender(params: {
    name: string
    backendId: string
    res: any
    stats?: any
    timing?: any
    backendMs?: number
    prepareMs: number
    queueMs: number
    started: number
    account?: string
    pluginKey: string
    source: string
    inputBytes: number
    isProbe: boolean
    cacheHit?: boolean
    cacheable?: boolean
    cacheKey?: string
    cache?: RenderCache
    fallbackFormat: string
  }): Promise<any> {
    const images = Array.isArray(params.res) ? params.res : [params.res]
    const summary = summarizeImages(images, params.fallbackFormat)
    const totalMs = Math.max(0, Date.now() - params.started)
    const pages = summary.pages
    const dims = summary.width && summary.height ? `${summary.width}×${summary.height}` : ''
    const parts = [
      params.name,
      params.cacheHit ? '缓存命中' : '',
      params.backendId,
      pages > 1 ? `${pages} 张` : '',
      dims,
      `${formatLabel(summary.format)} ${formatBytes(summary.bytes)}`,
    ].filter(Boolean)
    const queued = params.queueMs > 0 ? ` · 排队 ${params.queueMs}ms` : ''
    const message = `渲染完成 · ${parts.join(' · ')} · 总 ${totalMs}ms${queued}`
    this.recordRender({
      ok: true,
      templateKey: String(params.name),
      pluginKey: params.pluginKey,
      account: params.account,
      source: params.source,
      backend: params.backendId,
      format: summary.format,
      pages,
      split: pages > 1,
      cacheHit: Boolean(params.cacheHit),
      inputBytes: params.inputBytes,
      outputBytes: summary.bytes,
      durationMs: totalMs,
      queueMs: params.queueMs,
      prepareMs: params.prepareMs,
      backendMs: params.cacheHit ? 0 : (params.backendMs ?? 0),
      encodeMs: params.timing?.encode,
      isProbe: params.isProbe,
      ts: Date.now(),
    }, message)
    if (!params.cacheHit && params.cacheable && params.cache && params.cacheKey) {
      await params.cache.set(params.cacheKey, {
        images: images.map((item: any) => (Buffer.isBuffer(item) ? item : Buffer.from(item ?? ''))),
        backend: params.backendId,
        format: summary.format,
        width: summary.width,
        height: summary.height,
      }).catch(() => {})
    }
    return params.res
  }

  private async renderRequest(name: string, data: any, queuedAt = Date.now()): Promise<any> {
    const started = queuedAt
    const activeStarted = Date.now()
    const queueMs = Math.max(0, activeStarted - queuedAt)
    if (this.stopping) throw new Error('Renderer is stopping')
    if (!this.loaded) await this.load()
    const { default: Renderer } = await import('./Renderer.js')
    if (this.stopping) throw new Error('Renderer is stopping')
    const rawHtml = Renderer.readTpl(data.tplFile)
    if (!rawHtml) return false
    const pluginKey = data.sourcePlugin || String(name).split('/')[0] || 'unknown'
    const isProbe = /^_?probe(\/|$)|-debug-|^probe$/i.test(String(name))
    const inputBytes = Buffer.byteLength(String(data.documentHtml ?? rawHtml ?? ''))

    const prepareStarted = Date.now()
    let prepared: PreparedTemplate
    try {
      const value = Renderer.renderTpl(name, { ...data })
      if (!value) return false
      prepared = value
    } catch (err) {
      const message = (err as any)?.message || String(err)
      this.recordRender({
        ok: false,
        templateKey: String(name),
        pluginKey,
        account: data.statisticsAccount,
        source: data.source || 'plugin',
        backend: 'none',
        format: data.imgType || 'png',
        pages: 0,
        split: false,
        cacheHit: false,
        inputBytes,
        outputBytes: 0,
        durationMs: Date.now() - started,
        queueMs,
        prepareMs: 0,
        errorCode: 'render_failed',
        isProbe,
        ts: Date.now(),
      }, `渲染失败 · ${name} · ${message}`)
      return false
    }
    const preRenderMs = Date.now() - prepareStarted
    const renderedHtml = prepared.html
    const hasScript = hasExecutableScript(renderedHtml)
    const staticIssue = hasScript ? '' : findStaticCompatibilityIssue(renderedHtml)
    const compatKey = `${name}\u0000${path.resolve(String(data.tplFile))}`
    const knownFallback = this.fallbackTemplates.get(compatKey)?.reason

    const preferred = data.renderer ?? cfg.renderer?.name
    const explicitPreferred = Boolean(data.renderer)
    const baseList = hasScript ? this.script_renderers : this.noscript_renderers
    let candidates = preferred && this.renderers.has(preferred)
      ? [this.renderers.get(preferred)!, ...baseList.filter(i => i.id !== preferred)]
      : [...baseList]
    const preferPuppeteer = !explicitPreferred && (knownFallback || staticIssue)
    if (preferPuppeteer) {
      const isStaticBackend = (backend: any) => backend.support_script === false || backend.id === 'shotium'
      candidates = [...candidates.filter(backend => !isStaticBackend(backend)), ...candidates.filter(isStaticBackend)]
    }

    const cache = this.getCache()
    const cacheable = !data.path && !data.__renderOutputDir
    const cacheKey = cacheable ? this.buildCacheKey(name, data, prepared) : ''
    if (cacheable && cache.enabled) {
      const cached = await cache.get(cacheKey)
      if (cached && cached.images.length) {
        const images = cached.images.map(buffer => Buffer.from(buffer))
        const res = data.multiPage ? images : images[0]
        return this.completeRender({
          name,
          backendId: cached.backend,
          res,
          timing: undefined,
          backendMs: 0,
          prepareMs: preRenderMs,
          queueMs,
          started,
          pluginKey,
          account: data.statisticsAccount,
          source: data.source || 'plugin',
          inputBytes,
          isProbe,
          cacheHit: true,
          fallbackFormat: cached.format || 'unknown',
        })
      }
    }

    let lastError = ''
    let shotiumReason = staticIssue || knownFallback || ''
    let deferred: { backend: any; res: any; stats: any; backendMs: number; prepareMs: number } | null = null
    for (const backend of candidates) {
      try {
        if (hasScript && backend.support_script === false) continue
        let backendPrepareMs = 0
        const backendData = {
          ...data,
          __onDealTpl: (ms: number) => { backendPrepareMs = ms },
          __preparedTpl: prepared,
        }
        const backendStart = Date.now()
        const res = await backend.render(name, backendData)
        const backendMs = Date.now() - backendStart
        if (!res) {
          if (backend.id === 'shotium' && !hasScript && !shotiumReason) shotiumReason = 'Shotium 未返回图片'
          continue
        }
        const stats = getBackendStats(res, backend)
        const failedResources = Number(stats?.failed) || 0
        if (backend.id === 'shotium' && failedResources > 0) {
          shotiumReason = `子资源失败 ${failedResources} 个`
          const hasNext = candidates.some(candidate => candidate !== backend && !(hasScript && candidate.support_script === false))
          if (hasNext) {
            deferred = { backend, res, stats, backendMs, prepareMs: backendPrepareMs }
            lastError = `Shotium ${shotiumReason}`
            continue
          }
          this.warnCompatibility(compatKey, name, shotiumReason)
        }
        if (backend.id !== 'shotium') {
          if (staticIssue && !explicitPreferred && !knownFallback) this.markShotiumFallback(compatKey, name, staticIssue)
          else if (shotiumReason && !explicitPreferred && !knownFallback && !staticIssue) this.markShotiumFallback(compatKey, name, shotiumReason)
        } else if (staticIssue) {
          this.warnCompatibility(compatKey, name, `${staticIssue}（无可用回退后端）`)
        }
        return this.completeRender({
          name,
          backendId: backend.id,
          res,
          stats,
          timing: stats?.timing,
          backendMs,
          prepareMs: preRenderMs + backendPrepareMs,
          queueMs,
          started,
          pluginKey,
          account: data.statisticsAccount,
          source: data.source || 'plugin',
          inputBytes,
          isProbe,
          cacheable,
          cacheKey,
          cache,
          fallbackFormat: fallbackFormatFor(data, backend.id),
        })
      } catch (err) {
        lastError = (err as any)?.message || String(err)
        this.failures.set(backend.id, (this.failures.get(backend.id) ?? 0) + 1)
        util.makeLog('error', `渲染后端 ${backend.id} 渲染出错 · ${lastError}`, 'Render')
        if (backend.id === 'shotium' && !isShotiumTransientError(lastError)) shotiumReason = lastError
      }
    }

    if (deferred) {
      this.warnCompatibility(compatKey, name, shotiumReason || '子资源加载失败')
      return this.completeRender({
        name,
        backendId: deferred.backend.id,
        res: deferred.res,
        stats: deferred.stats,
        timing: deferred.stats?.timing,
        backendMs: deferred.backendMs,
        prepareMs: preRenderMs + deferred.prepareMs,
        queueMs,
        started,
        pluginKey,
        account: data.statisticsAccount,
        source: data.source || 'plugin',
        inputBytes,
        isProbe,
        cacheable,
        cacheKey,
        cache,
        fallbackFormat: fallbackFormatFor(data, deferred.backend.id),
      })
    }

    this.recordRender({
      ok: false,
      templateKey: String(name),
      pluginKey,
      account: data.statisticsAccount,
      source: data.source || 'plugin',
      backend: candidates[0]?.id || 'none',
      format: data.imgType || 'png',
      pages: 0,
      split: false,
      cacheHit: false,
      inputBytes,
      outputBytes: 0,
      durationMs: Date.now() - started,
      queueMs,
      prepareMs: preRenderMs,
      errorCode: 'render_failed',
      isProbe,
      ts: Date.now(),
    }, `渲染失败 · ${name} · ${lastError || '无可用渲染结果'}`)
    return false
  }

  /** 渲染并包成 segment.image（兼容云崽 puppeteer.screenshot） */
  async screenshot(name: string, data: any) {
    const img = await this.render(name, data)
    if (!img) return img
    const segment = await getSegment()
    return segment ? segment.image(img) : img
  }

  /** 分片截图（兼容云崽 puppeteer.screenshots） */
  async screenshots(name: string, data: any) {
    const imgs = (await this.render(name, { ...data, multiPage: true })) || []
    const segment = await getSegment()
    const ret = []
    for (const img of Array.isArray(imgs) ? imgs : [imgs]) ret.push(img ? (segment ? segment.image(img) : img) : img)
    return ret.length > 0 ? ret : false
  }

  /** 当前真正干活的渲染后端（浏览器相关接口都转发给它） */
  get backend(): any {
    return this.renderers.get(cfg.renderer?.name as string) || [...this.renderers.values()][0]
  }

  /**
   * 兼容云崽 puppeteer.browserInit()：返回已启动的浏览器实例。
   * 插件拿它自己 newPage 截图（如「谁艾特我」「水群统计」这类自带 HTML 的插件）。
   */
  async browserInit() {
    if (this.stopping) throw new Error('Renderer service stopped')
    if (!this.loaded) await this.load()
    if (this.stopping) throw new Error('Renderer service stopped')
    const backend = this.backend
    if (!backend) return false
    if (backend.browser) return backend.browser
    if (!backend.browserInit) return false
    const work = Promise.resolve().then(() => backend.browserInit()).then(async browser => {
      if (this.stopping) {
        await backend.stop?.(browser)
        throw new Error('Renderer service stopped')
      }
      return browser
    })
    this.inFlight.add(work)
    try { return await work } finally { this.inFlight.delete(work) }
  }

  get browser() {
    return this.backend?.browser
  }

  get browserIsOpen() {
    return Boolean(this.backend?.browser)
  }

  /** 重启渲染后端（#渲染重启）；name 为空时重启全部已加载后端 */
  async restart(forceOrName: boolean | string = true) {
    if (this.stopping) throw new Error('Renderer service stopped')
    if (!this.loaded) await this.load()
    const name = typeof forceOrName === 'string' ? forceOrName : undefined
    const force = typeof forceOrName === 'boolean' ? forceOrName : true
    const targets = name ? [this.renderers.get(name)].filter(Boolean) : [...this.renderers.values()]
    if (!targets.length) throw new Error(name ? `未找到渲染后端 ${name}` : '没有可用的渲染后端')
    const restarted: string[] = []
    for (const backend of targets as any[]) {
      if (typeof backend.restart !== 'function') throw new Error(`渲染后端 ${backend.id} 不支持重启`)
      await backend.restart(force)
      restarted.push(backend.id)
    }
    this.fallbackTemplates.clear()
    this.warnedCompatibility.clear()
    await this.cacheInstance?.clear({ disk: true }).catch(() => {})
    return restarted
  }

  private stopping?: Promise<void>
  stop(): Promise<void> {
    if (this.stopping) return this.stopping
    this.loadAbort.abort(new Error('Renderer service stopped'))
    this.stopping = (async () => {
      const drainErrors: unknown[] = []
      try { await within(() => Promise.allSettled([...this.inFlight]), 2000, 'render drain') }
      catch (error) { drainErrors.push(error) }
      const scope = new ResourceScope('renderers', 2000)
      const backends = [...this.renderers.values()]
      this.renderers.clear()
      this.script_renderers = []
      this.noscript_renderers = []
      for (const backend of backends) {
        scope.defer(backend.id, () => this.cleanupBackend(backend, backend.id))
      }
      const issues = await scope.close()
      const { default: Renderer } = await import('./Renderer.js')
      try { await Renderer.dispose() } catch (error) { drainErrors.push(error) }
      this.fallbackTemplates.clear()
      this.warnedCompatibility.clear()
      void this.cacheInstance?.clear().catch(() => {})
      drainErrors.push(...issues.map(i => i.error))
      if (drainErrors.length) throw new AggregateError(drainErrors, 'Renderer cleanup failed')
    })()
    return this.stopping
  }

}

export default new RendererLoader()
export { path }
