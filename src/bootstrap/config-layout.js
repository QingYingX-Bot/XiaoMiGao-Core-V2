import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

export const defaultRoot = fileURLToPath(new URL('../../defaults/', import.meta.url))
export const configRoot = (cwd = process.cwd()) =>
  path.resolve(cwd, process.env.MIGAO_CONFIG_DIR || process.env.JIULI_CONFIG_DIR || 'config')
export const sections = ['core','logger','plugins','groups','permissions','server','storage','redis','statistics','renderer','compat','adapters/milky','adapters/satori']
export const sources = {
  bot: ['core','logger','plugins'], migao: ['core','plugins','redis'], jiuli: ['core','plugins','redis'],
  other: ['permissions'], group: ['groups'], db: ['storage'], milky: ['adapters/milky'], satori: ['adapters/satori']
}
export function mergeConfig(...layers) {
  const out = {}
  for (const layer of layers) for (const [key,value] of Object.entries(layer ?? {})) {
    if (['__proto__','constructor','prototype'].includes(key)) throw Error('Invalid configuration key')
    out[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? mergeConfig(Array.isArray(out[key]) || typeof out[key] !== 'object' ? {} : out[key], value)
      : structuredClone(value)
  }
  return out
}
export function readObject(file, strict = false) {
  try {
    const data = YAML.parse(fs.readFileSync(file,'utf8')) ?? (strict ? null : {})
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error()
    return data
  } catch (error) {
    if (!strict && error.code === 'ENOENT') return {}
    throw Error('Invalid YAML object: ' + file)
  }
}
export function logical(name, get) {
  if (name === 'bot') {
    const {compat, perf, ...bot} = mergeConfig(get('core'),get('logger'),get('plugins'))
    return bot
  }
  if (name === 'migao' || name === 'jiuli') {
    const core = get('core')
    return {compat:core.compat,perf:mergeConfig(core.perf,get('plugins').perf),redis_fallback:get('redis').redis_fallback}
  }
  return get(sources[name]?.[0] ?? name)
}
export function splitLegacy(name, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid legacy ' + name)
  const out = {}
  function set(file,key,v) { (out[file] ??= {})[key] = v }
  if (name === 'other') {
    const { masters, masterQQs, ...permissions } = value
    const convert = (key, ids) => {
      if (!Array.isArray(ids)) throw Error('Invalid legacy ' + key)
      const old = permissions[key]
      if (old !== undefined) {
        const current = new Set([old].flat().map(String))
        if (current.size !== new Set(ids.map(String)).size || ids.some(id => !current.has(String(id))))
          throw Error('Conflicting legacy ' + key)
      }
      permissions[key] = ids
    }
    if (masters !== undefined) {
      if (!masters || typeof masters !== 'object' || Array.isArray(masters)) throw Error('Invalid masters')
      convert('master', Object.entries(masters).flatMap(([bot, users]) => {
        if (!bot.trim() || bot.includes(':') || !Array.isArray(users)) throw Error('Invalid masters')
        return users.map(user => {
          if (!(typeof user === 'string' && user.trim()) && !Number.isSafeInteger(user)) throw Error('Invalid masters')
          return bot + ':' + user
        })
      }))
    }
    if (masterQQs !== undefined) convert('masterQQ',masterQQs)
    return { permissions }
  }
  if (name === 'bot') {
    const browser = {chromium_path:'chromiumPath',puppeteer_ws:'puppeteerWS',puppeteer_timeout:'puppeteerTimeout'}
    for (const [key,v] of Object.entries(value)) {
      if (Object.hasOwn(browser,key)) {
        if (v != null) set('renderers/puppeteer',browser[key],v)
      } else set(key.startsWith('log_') ? 'logger' : ['file_watch','plugin_load_timeout','reload_restart_on_error'].includes(key) ? 'plugins' : 'core',key,v)
    }
  } else if (['migao','jiuli'].includes(name)) {
    for (const [key,v] of Object.entries(value)) {
      if (key === 'perf') {
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('Invalid legacy perf')
        for (const [k,n] of Object.entries(v)) {
          const target = /^(reload_|load_concurrency|once_instance|event_index|slow_plugin_ms)/.test(k) ? 'plugins' : 'core'
          ;((out[target] ??= {}).perf ??= {})[k] = n
        }
      } else set(key === 'redis_fallback' ? 'redis' : 'core',key,v)
    }
  } else out[sources[name]?.[0] ?? name] = value
  return out
}
export function writeObject(file, data) {
  fs.mkdirSync(path.dirname(file),{recursive:true})
  const tmp = file + '.' + process.pid + '.tmp'
  try {
    fs.writeFileSync(tmp,YAML.stringify(data),{mode:0o600,flag:'wx'})
    fs.renameSync(tmp,file)
  } finally { fs.rmSync(tmp,{force:true}) }
}
export function assertMigrated(root = configRoot()) {
  if ([...['bot','other','migao','jiuli','group','db','milky','satori'].flatMap(k=>[k+'.yaml','config/'+k+'.yaml']), 'config/redis.yaml','config/server.yaml','config/renderer.yaml'].some(p => fs.existsSync(path.join(root,p)))) {
    throw Error('检测到旧配置，请先备份并执行 node migao.mjs config migrate --dry')
  }
}
