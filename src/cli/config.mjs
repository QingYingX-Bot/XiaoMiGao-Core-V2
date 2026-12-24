import { checkInstance } from '../bootstrap/instance-config.js'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { runtimePaths } from '../bootstrap/paths.js'
import { assertMigrated, defaultRoot, mergeConfig, readObject, sections, splitLegacy, writeObject } from '../bootstrap/config-layout.js'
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

async function migrate(dry) {
  const flat = ['bot', 'other', 'migao', 'jiuli', 'group', 'db', 'milky', 'satori'].some(name => exists(file(root, name)))
  const source = flat ? root : path.join(root, 'config')
  if (flat && ['jiuli', 'migao', 'bot', 'group', 'db', 'milky', 'satori', 'other', 'redis', 'server', 'renderer'].some(k => exists(file(path.join(root, 'config'), k))))
    throw Error('存在两套旧配置，请先核对目录')
  const old = []
  let proposed = {}
  for (const key of ['jiuli', 'migao', 'bot', 'group', 'db', 'milky', 'satori', 'other', 'redis', 'server', 'renderer']) {
    const from = file(source, key)
    if (!exists(from) || (flat && ['server', 'renderer'].includes(key))) continue
    const raw = readObject(from, true)
    validateConfig(key, raw, from)
    const parts = splitLegacy(key, raw)
    for (const [name, part] of Object.entries(parts)) validateConfig(name, part, from)
    proposed = mergeConfig(proposed, parts)
    old.push(from)
  }
  for (const descriptor of descriptors) {
    for (const legacy of descriptor.legacy) {
      const legacyFile = path.join(root, legacy)
      if (!exists(legacyFile)) continue
      const raw = readObject(legacyFile, true)
      await validate(descriptor.path, raw)
      proposed[descriptor.path] = raw
      old.push(legacyFile)
    }
  }
  if (!old.length) { console.log('无待迁移配置'); return }
  for (const name of files) {
    if (!Object.hasOwn(proposed, name) && exists(file(root, name)))
      await validate(name, mergeConfig(name === 'pm2' ? {} : await defaultsFor(name), readObject(file(root, name))))
  }
  const changes = []
  for (const [name, data] of Object.entries(proposed)) {
    const target = file(root, name)
    let value = data
    if (exists(target) && !old.includes(target)) {
      const current = readObject(target)
      if (name === 'renderers/puppeteer') {
        value = mergeConfig(data, current)
        for (const key of Object.keys(data)) if (current[key] == null || current[key] === '') value[key] = data[key]
      } else if (!isDeepStrictEqual(current, data)) throw Error('配置冲突，请先核对 ' + target)
      if (isDeepStrictEqual(value, current)) {
        await validate(name, mergeConfig(await defaultsFor(name), current))
        continue
      }
    }
    await validate(name, mergeConfig(await defaultsFor(name), value))
    changes.push({ name, target, value })
  }
  for (const item of changes) console.log('迁移目标', item.target)
  if (dry) return
  const archive = fs.mkdtempSync(path.join(path.dirname(root), '.migao-config-backup-'))
  const moved = [], created = []
  try {
    for (const src of [...old, ...changes.map(c => c.target).filter(f => exists(f) && !old.includes(f))]) {
      const dest = path.join(archive, path.relative(root, src))
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.renameSync(src, dest)
      moved.push([src, dest])
    }
    for (const { name, target, value } of changes) {
      writeObject(target, value)
      created.push(target)
      fs.chmodSync(target, 0o600)
      if (!isDeepStrictEqual(value, readObject(target))) throw Error('迁移核验失败 ' + name)
    }
    if (!flat && exists(source) && !fs.readdirSync(source).length) fs.rmdirSync(source)
  } catch (error) {
    for (const target of created) fs.unlinkSync(target)
    for (const [src, dest] of moved.reverse()) fs.renameSync(dest, src)
    throw error
  }
  console.log('已保存迁移前原件', archive)
}

export async function main([action = 'list', flag, ...rest]) {
  if (rest.length || (flag && !(action === 'migrate' && flag === '--dry'))) throw Error('无效参数')
  if (action === 'migrate') return migrate(flag === '--dry')
  if (!['list', 'show', 'check', 'diff'].includes(action)) throw Error('config list|check|show|diff|migrate [--dry]')
  assertMigrated(root)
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
