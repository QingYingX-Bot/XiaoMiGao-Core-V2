import { runtimePaths } from '../../src/bootstrap/paths.js'
/**
 * 模板渲染器（art-template，兼容云崽）
 * 渲染产物必须落盘 temp/html/：模板内的相对资源路径依赖 html 文件位置。
 */
import template from 'art-template'
import chokidar from 'chokidar'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import cfg from '../core/config/index.js'
import { closeAll } from '../core/resource-scope.js'
import util from '../core/util.js'

export interface PreparedTemplate {
  html: string
  originalPath: string
}

export default class Renderer {
  id: string
  type: string
  render: (...args: any[]) => any
  support_script: boolean
  dealTpl: typeof Renderer.dealTpl

  constructor(data: any) {
    this.id = data.id || 'renderer'
    this.type = data.type || 'image'
    this.render = (this as any)[data.render || 'render'] as any
    this.support_script = data.support_script ?? true
    this.dealTpl = Renderer.dealTpl.bind(Renderer)
  }

  static get dir() { return path.join(runtimePaths().temp, 'html') }
  private static readonly MAX_TEMPLATES = 256
  static html: Record<string, string> = Object.create(null)
  static watcher: Record<string, ReturnType<typeof chokidar.watch>> = Object.create(null)
  /** 生成的 HTML 路径 → 该路径上正在进行的截图队列尾 */
  static tplQueue = new Map<string, Promise<void>>()

  /** 生成 HTML 的落盘路径；name 带层级时文件名只取最后一段 */
  static getTplPath(name: string, data: any): string {
    return `${Renderer.dir}/${name}/${data.saveId ?? path.basename(String(name))}.html`
  }

  /** 相对当前实例目录的短路径；不在实例内时只保留文件名。 */
  static shortPath(file: string): string {
    const resolved = path.resolve(String(file || ''))
    const relative = path.relative(process.cwd(), resolved)
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return relative.split(path.sep).join('/')
    return path.basename(resolved)
  }

  /**
   * 按 HTML 路径串行执行渲染：同一路径的并发渲染会互相覆盖刚写好的模板，
   * 后写入的那份会被先到的 page.goto 读到，截出别人的内容。
   * 不同路径仍然并发。
   */
  static async withTpl<T>(name: string, data: any, render: () => Promise<T>): Promise<T> {
    const key = path.resolve(this.getTplPath(name, data))
    const previous = this.tplQueue.get(key) || Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => {
      release = resolve
    })
    this.tplQueue.set(key, current)
    /** 前一个渲染抛错也要放行：否则本路径的队列尾永远不 resolve */
    try {
      await previous
    } catch {}
    try {
      return await render()
    } finally {
      release()
      if (this.tplQueue.get(key) === current) this.tplQueue.delete(key)
    }
  }

  static createDir(dirname: string): boolean {
    if (fs.existsSync(dirname)) return true
    if (this.createDir(path.dirname(dirname))) {
      fs.mkdirSync(dirname)
      return true
    }
    return false
  }

  /** 读取模板，首次读取后写入静态缓存并监听变更 */
  static readTpl(tplFile: string): string | false {
    if (typeof tplFile !== 'string' || !tplFile) {
      util.makeLog('error', `模板文件不存在或无法读取 · ${tplFile}`, 'Render')
      return false
    }
    tplFile = path.resolve(tplFile)
    if (this.html[tplFile] === undefined) {
      try {
        this.html[tplFile] = fs.readFileSync(tplFile, 'utf8')
      } catch {
        util.makeLog('error', `模板文件不存在或无法读取 · ${tplFile}`, 'Render')
        return false
      }
      const cached = Object.keys(this.html)
      if (cached.length > this.MAX_TEMPLATES) this.releaseTemplate(cached[0])
      this.watch(tplFile)
    }
    return this.html[tplFile]
  }

  /** 只渲染模板得到最终 HTML 与原始输出路径，不落盘（用于缓存 key 与脚本检测） */
  static renderTpl(name: string, data: any): PreparedTemplate | false {
    const html = this.readTpl(data.tplFile)
    if (!html) return false
    data.resPath = './resources/'
    const rendered = template.render(html, data)
    return { html: rendered, originalPath: this.getTplPath(name, data) }
  }

  static dealTpl(name: string, data: any): string | false {
    const started = Date.now()
    data.resPath = './resources/'
    const prepared: PreparedTemplate | false = data?.__preparedTpl && typeof data.__preparedTpl.html === 'string'
      ? data.__preparedTpl as PreparedTemplate
      : this.renderTpl(name, data)
    if (!prepared) return false

    let tmpHtml = prepared.html
    const originalPath = prepared.originalPath || this.getTplPath(name, data)
    const savePath = data.__renderOutputDir ? path.join(data.__renderOutputDir, randomUUID()+'.html') : originalPath
    if (data.__renderOutputDir) {
      const base = `<base href="${pathToFileURL(path.resolve(path.dirname(originalPath))+path.sep).href}">`
      tmpHtml = /<head\b[^>]*>/i.test(tmpHtml) ? tmpHtml.replace(/<head\b[^>]*>/i, (tag: string) => tag+base) : base+tmpHtml
    }
    this.createDir(path.dirname(savePath))
    fs.writeFileSync(savePath, tmpHtml)

    const cost = Date.now() - started
    data.__onDealTpl?.(cost)
    util.makeLog('debug', `HTML 已生成 · ${name} · ${cost}ms`, 'Render')
    return savePath
  }

  static watch(tplFile: string) {
    tplFile = path.resolve(tplFile)
    if (this.watcher[tplFile]) return
    const files = Object.keys(this.watcher)
    if (files.length >= this.MAX_TEMPLATES) this.releaseTemplate(files[0])

    if (cfg.bot.file_watch === false) return
    const watcher = chokidar.watch(tplFile)
    this.watcher[tplFile] = watcher
    const release = () => {
      if (this.watcher[tplFile] === watcher) this.releaseTemplate(tplFile)
    }
    watcher.on('change', () => {
      if (this.watcher[tplFile] !== watcher) return
      delete this.html[tplFile]
      util.makeLog('info', `模板已更新（缓存失效）· ${this.shortPath(tplFile)}`, 'Render')
    })
    watcher.on('unlink', release)
    watcher.on('error', release)
    watcher.once('ready', () => {
      // 读取后、监听完成前删除时，chokidar 可能没有见过文件。
      if (this.html[tplFile] !== undefined && !fs.existsSync(tplFile)) release()
    })
  }

  static async dispose() {
    const watchers = Object.values(this.watcher)
    this.watcher = Object.create(null)
    this.html = Object.create(null)
    await closeAll(watchers.map(w => () => w.close()), 'template watchers')
  }

  private static releaseTemplate(tplFile: string) {
    const watcher = this.watcher[tplFile]
    delete this.watcher[tplFile]
    delete this.html[tplFile]
    try {
      void Promise.resolve(watcher?.close()).catch(() => {})
    } catch {}
  }
}
