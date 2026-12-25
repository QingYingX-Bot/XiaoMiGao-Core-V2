/** 事件监听器基类与加载器；内置监听位于 src/core/listeners/ */
import { ConnectionRegistry } from './accounts/connections.js'
import fs from 'node:fs/promises'
import util from './util.js'
import PluginsLoader from './loader.js'

export default class EventListener {
  prefix: string
  event: string | string[]
  once: boolean
  plugins = PluginsLoader

  /**
   * @param data.prefix 事件名称前缀
   * @param data.event 监听的事件
   * @param data.once 是否只监听一次
   */
  constructor(data: { prefix?: string; event: string | string[]; once?: boolean }) {
    this.prefix = data.prefix || ''
    this.event = data.event
    this.once = data.once || false
  }
}

export class ListenerLoader {
  private listeners: Array<() => void> = []
  private adapters = new Set<any>()
  private stopping = false

  private stopPromise?: Promise<void>
  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise
    this.stopping = true
    this.stopPromise = this.close()
    return this.stopPromise
  }

  pause() {
    this.stopping = true
    for (const off of this.listeners.splice(0)) off()
  }

  private connections = new ConnectionRegistry()
  private async close() { this.pause(); await this.connections.stop() }
  status() { return this.connections.status() }
  releaseAdapter(adapter: any) { return this.connections.release(adapter) }

  async load() {
    util.makeLog('info', '加载事件监听器 core/listeners/ …', 'Listener')
    const dir = new URL('./listeners/', import.meta.url)
    const files = (await fs.readdir(dir)).filter(f => f.endsWith('.js'))
    for (const name of ['message.js', 'notice.js', 'request.js'])
      if (!files.includes(name)) throw new Error('Required listener missing: ' + name)
    const eventPromise = files.map(file => this.loadEvent(file))
    await Promise.all(eventPromise)
    util.makeLog('info', `事件监听器 ${eventPromise.length} 个`, 'Listener')

    await this.loadAdapters()
  }

  /**
   * 加载还没初始化过的适配器。
   *
   * `Bot.adapter` 由适配器插件在模块顶层 push，超时被牵连、之后补拉回来的适配器文件
   * 只完成了 import；`load()` 只在启动时跑一次，缺了这一步它们就永远不会被初始化。
   * 幂等：已加载过的不重复 `load()`（否则会重复起连接/重复注册路由）。
   */
  async loadAdapters() {
    const Bot = (globalThis as any).Bot
    if (this.stopping) return
    const adapters = [...(Bot.adapter as any[])]
    if (!adapters.length) return
    util.makeLog('info', '加载适配器 …', 'Adapter')
    const adapterPromise = adapters.map(adapter => this.loadAdapter(adapter))
    await Promise.allSettled(adapterPromise)
    const names = adapters.map((a: any) => `${a.name}(${a.id})`).join(' · ')
    util.makeLog('info', `适配器 ${adapters.length} 个${names ? ` · ${names}` : ''}`, 'Adapter')
  }

  async loadEvent(file: string) {
    util.makeLog('debug', [`加载监听事件 ${file}`], 'Listener')
    try {
      const dirUrl = new URL('./listeners/', import.meta.url)
      let listener: any = await import(new URL(file, dirUrl).href)
      if (this.stopping || !listener.default) return
      listener = new listener.default()
      const Bot = (globalThis as any).Bot
      const on = listener.once ? 'once' : 'on'

      for (const type of Array.isArray(listener.event) ? listener.event : [listener.event]) {
        const fnc = listener[type] ? type : 'execute'
        const name = listener.prefix + type
        const bound = listener[fnc].bind(listener)
        Bot[on](name, bound)
        this.listeners.push(() => Bot.off(name, bound))
      }
    } catch (err) {
      util.makeLog('error', [`监听事件加载错误 ${file}`, err], 'Listener')
      throw err
    }
  }

  async loadAdapter(adapter: any) {
    if (this.stopping) return false
    const timeout = Math.max(1000, Number((globalThis as any).cfg?.bot?.plugin_load_timeout) * 1000 || 60000)
    return this.connections.load(adapter, timeout)
  }

}

export const listenerLoader = new ListenerLoader()

export async function loadEvents() {
  return listenerLoader.load()
}
