/** 插件配置文件生成（兼容云崽 makeConfig） */
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import YAML from 'yaml'
import path from 'node:path'
import chokidar from 'chokidar'
import cfg from './config/index.js'
import util from './util.js'
import { closeAll } from './resource-scope.js'
import { mergeConfig, readObject } from '../../src/bootstrap/config-layout.js'

const map = new Map<string, any>()

/** Reload from immutable defaults. Keep the object identity held by consumers. */
export function watcher(this: any) {
  if (this.closing) return
  try {
    const next = mergeConfig(this.defaults, readObject(this.configFile), this.keep)
    for (const key of Object.keys(this.config)) delete this.config[key]
    Object.assign(this.config, next)
  } catch {
    util.makeLog('error', ['配置文件', this.configFile, '读取失败，保留有效配置'], 'Config')
  }
}

const closing = new Map<string, Promise<any>>()
const pending = new Map<string, Promise<any>>()
export default async function makeConfig(name: string, config: any = {}, keep: any = {}, opts: any = {}) {
  await closing.get(name)
  let work = pending.get(name)
  if (!work) {
    work = map.has(name) ? Promise.resolve(map.get(name)) : createConfig(name, config, keep, opts)
    pending.set(name, work)
  }
  let item: any
  try {
    item = await work
    if (item.closing) {
      if (pending.get(name) === work) pending.delete(name)
      await item.closing
      return makeConfig(name, config, keep, opts)
    }
    if (opts.resources?.signal.aborted) {
      if (!item.owners.size) { map.delete(name); await closeConfig(item) }
      throw new Error('Configuration owner stopped')
    }
    bindOwner(item, opts.resources)
    return item
  } finally { if (pending.get(name) === work) pending.delete(name) }
}
async function createConfig(name: string, config: any, keep: any, opts: any) {

  if (!name || /[\\/]/.test(name)) throw Error('Invalid plugin configuration name')
  const configFile = opts.file ? path.resolve(String(opts.file)) : cfg.file('plugins/' + name)
  const configSave = util.debounce(async () => {
    const text = typeof opts.replacer === 'function' ? await opts.replacer(YAML.stringify(config)) : YAML.stringify(config)
    const temporary = `${configFile}.${process.pid}.tmp`
    try {
      await fs.mkdir(path.dirname(configFile), { recursive: true })
      await fs.writeFile(temporary, text, {mode:0o600})
      await fs.rename(temporary, configFile)
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
  }, 0)

  const ret: any = { defaults: mergeConfig(config), keep: mergeConfig(keep), config, configSave, configFile, owners: new Set(), name }

  const configData = readObject(configFile)
  Object.assign(config, mergeConfig(ret.defaults, configData, ret.keep))

  if (!existsSync(configFile) || YAML.stringify(config) !== YAML.stringify(configData)) await configSave()

  if (typeof opts.watch === 'boolean' ? opts.watch : cfg.bot.file_watch) {
    ret.onChange = util.debounce(watcher.bind(ret), 5000)
    ret.watcher = chokidar.watch(configFile, { ignoreInitial: true })
    for (const event of ['add','change','unlink'] as const) ret.watcher.on(event, ret.onChange)
  }

  map.set(name, ret)
  return ret
}

async function closeConfig(item: any) {
  if (item.closing) return item.closing
  item.onChange?.cancel?.()
  return item.closing = closeAll([() => item.configSave.flush(), () => item.watcher?.close?.()], 'plugin config cleanup')
}
function bindOwner(item: any, scope: any) {
  if (!scope || item.owners.has(scope)) return
  item.owners.add(scope)
  scope.defer('config:' + item.name, async () => {
    item.owners.delete(scope)
    if (item.owners.size) return
    const work = closeConfig(item)
    closing.set(item.name, work)
    if (map.get(item.name) === item) map.delete(item.name)
    try { await work } finally { if (closing.get(item.name) === work) closing.delete(item.name) }
  })
}

export async function closePluginConfigs() {
  await Promise.allSettled([...pending.values()])
  const configs = [...map.values()]
  map.clear()
  await closeAll(configs.map(item => () => closeConfig(item)), 'plugin config cleanup')
}
