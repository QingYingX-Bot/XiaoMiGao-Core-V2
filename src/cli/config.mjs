import { checkInstance } from '../bootstrap/instance-config.js'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { runtimePaths } from '../bootstrap/paths.js'
import { defaultRoot, mergeConfig, readObject, sections } from '../bootstrap/config-layout.js'
import { pluginConfigDescriptors, loadPluginConfigModule } from '../bootstrap/plugin-manifests.js'
import { validateConfig } from '../../lib/core/config/validate.js'

const frameworkFiles = [...sections, 'pm2', 'renderers/puppeteer', 'renderers/shotium']
const descriptors = pluginConfigDescriptors()
const descriptorByName = new Map(descriptors.map(item => [item.path, item]))
const files = [...frameworkFiles, ...descriptors.map(item => item.path)]
const file = (base, name) => path.join(base, name + '.yaml')
const root = runtimePaths().config
const exists = fs.existsSync
const moduleCache = new Map()

async function pluginModule(descriptor) {
  if (!moduleCache.has(descriptor.name)) moduleCache.set(descriptor.name, await loadPluginConfigModule(descriptor))
  return moduleCache.get(descriptor.name)
}

async function defaultsFor(name) {
  const descriptor = descriptorByName.get(name)
  if (!descriptor) return readObject(file(defaultRoot, name))
  const mod = await pluginModule(descriptor)
  const value = mod[descriptor.defaultsExport]
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid plugin config defaults: ' + descriptor.name)
  return structuredClone(value)
}

async function validate(name, data) {
  const label = name + '.yaml'
  const descriptor = descriptorByName.get(name)
  if (descriptor) {
    const mod = await pluginModule(descriptor)
    const validator = mod[descriptor.exportName]
    if (typeof validator !== 'function') throw Error('Plugin config validator missing: ' + descriptor.name)
    try { validator(data) } catch { throw Error('Invalid ' + label) }
    return
  }
  validateConfig(name, data, label)
  if (name === 'pm2' && exists(file(root, name))) checkInstance(data)
}

function safeValue(name, key, value) {
  if (Array.isArray(value) || name === 'permissions' || name === 'groups' || /auth|token|password|secret|proxy|url|host|path|endpoint|args|apps|ws|https/i.test(key))
    return '[hidden]'
  return value
}

function genericSummary(name, data, base, diff) {
  const out = {}
  for (const [key, value] of Object.entries(data)) {
    if (diff && isDeepStrictEqual(value, base[key])) continue
    if (!Object.hasOwn(base, key)) { out.additional = '[hidden]'; continue }
    if (Array.isArray(value) || name === 'permissions' || name === 'groups' || !(key in base) || /auth|token|password|secret|proxy|url|host|path|endpoint|args|apps|ws|https/i.test(key)) {
      out[name === 'groups' ? 'rules' : key] = '[hidden]'
    } else if (value && typeof value === 'object') {
      out[key] = genericSummary(name, value, base[key] ?? {}, diff)
    } else out[key] = typeof value === 'string' && value !== 'auto' && value !== base[key] ? '[custom]' : value
  }
  return out
}

async function summary(name, data, base, diff) {
  const descriptor = descriptorByName.get(name)
  if (descriptor) {
    const mod = await pluginModule(descriptor)
    const summarize = mod[descriptor.summaryExport]
    if (typeof summarize === 'function') return summarize(data)
    return genericSummary(name, data, base, diff)
  }
  return genericSummary(name, data, base, diff)
}

export async function main([action = 'list', flag, ...rest]) {
  if (rest.length || flag) throw Error('无效参数')
  if (!['list', 'show', 'check', 'diff'].includes(action)) throw Error('config list|check|show|diff')
  for (const name of files) {
    const target = file(root, name)
    if (action === 'list') { console.log(target, exists(target) ? '实例' : '未覆盖'); continue }
    if (descriptorByName.has(name) && !exists(target)) continue
    const base = await defaultsFor(name)
    const raw = readObject(target)
    const value = name === 'pm2' && exists(target) ? raw : mergeConfig(base, raw)
    await validate(name, value)
    if (action === 'check' || (action === 'diff' && isDeepStrictEqual(base, value))) continue
    console.log(name, JSON.stringify(await summary(name, value, base, action === 'diff')))
  }
  if (action === 'check') console.log('配置校验通过')
}
