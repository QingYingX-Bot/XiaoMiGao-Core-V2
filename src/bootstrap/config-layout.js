import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'
import { envValue } from './env.js'

export const defaultRoot = fileURLToPath(new URL('../../defaults/', import.meta.url))
export const configRoot = (cwd = process.cwd(), env = process.env) =>
  path.resolve(cwd, envValue('MIGAO_CONFIG_DIR', env) || 'config')
export const sections = ['core','logger','plugins','groups','permissions','server','redis','statistics','renderer','compat']
export const sources = {
  bot: ['core','logger','plugins','compat'], migao: ['core','plugins','redis'],
  other: ['permissions'], group: ['groups']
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
    const legacy = get('compat')?.yunzai?.legacy ?? {}
    const {compat, perf, ...bot} = mergeConfig(get('core'),get('logger'),get('plugins'),legacy)
    delete bot['/→#']
    return bot
  }
  if (name === 'migao') {
    const core = get('core')
    return {perf:mergeConfig(core.perf,get('plugins').perf),redis_fallback:get('redis').redis_fallback}
  }
  if (name === 'jiuli') return {}
  return get(sources[name]?.[0] ?? name)
}
export function writeObject(file, data) {
  fs.mkdirSync(path.dirname(file),{recursive:true})
  const tmp = file + '.' + process.pid + '.tmp'
  try {
    fs.writeFileSync(tmp,YAML.stringify(data),{mode:0o600,flag:'wx'})
    fs.renameSync(tmp,file)
  } finally { fs.rmSync(tmp,{force:true}) }
}
