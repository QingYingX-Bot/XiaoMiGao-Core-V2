import { fileURLToPath } from 'node:url'
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { envValue } from './env.js'

const install = fileURLToPath(new URL('../../', import.meta.url))
const protectedNames = ['src','lib','defaults','dev','docs','resources','renderers','node_modules','.git']

// Resolve at the instance boundary, never at import time.
export function runtimePaths(root = process.cwd(), env = process.env) {
  const dir = (key, fallback) => path.resolve(root, env[key] || fallback)
  const data = dir('MIGAO_DATA_DIR', 'data')
  const run = dir('MIGAO_RUN_DIR', 'runtime/run')
  const logs = dir('MIGAO_LOG_DIR','runtime/logs')
  const temp = dir('MIGAO_TEMP_DIR','runtime/temp')
  const cache = path.resolve(root,'runtime/cache')
  const canonical = p => existsSync(p) ? realpathSync(p) : path.join(canonical(path.dirname(p)),path.basename(p))
  const reserved = [...new Set([path.resolve(root),path.resolve(install)])]
    .flatMap(base => protectedNames.map(name=>path.join(base,name)))
  const config = path.resolve(root, envValue('MIGAO_CONFIG_DIR', env) || 'config')
  const extensions = path.resolve(root, envValue('MIGAO_PLUGINS_DIR', env) || 'plugins')
  const writable = [data,run,logs,temp,cache,config,extensions]
  const dirs = [...writable,...reserved].map(canonical)
  for (let i=0;i<writable.length;i++) for (let j=i+1;j<dirs.length;j++) {
    const a=dirs[i], b=dirs[j]
    if (a===b || a.startsWith(b+path.sep) || b.startsWith(a+path.sep) ||
        a===path.parse(a).root || b===path.parse(b).root) throw Error('Overlapping instance paths: '+a+' / '+b)
  }
  return Object.freeze({
    root:path.resolve(root), data, run, config, extensions,
    logs, temp, cache,
    plugins: path.join(data, 'plugins'),
    adapters: path.join(data, 'adapters'),
    pending: path.join(data, 'framework', 'statistics', 'pending'),
    redis: path.join(data, 'framework', 'redis')
  })
}


export function adapterDataPath(paths, source, instance) {
  if (!source || !instance || /[\\/:]/.test(String(source)) || /[\\/:]/.test(String(instance)))
    throw Error('Invalid adapter path identity')
  return path.join(paths.adapters, String(source), String(instance))
}

export function adapterRuntimePath(paths, source, instance) {
  if (!source || !instance || /[\\/:]/.test(String(source)) || /[\\/:]/.test(String(instance)))
    throw Error('Invalid adapter path identity')
  return path.join(paths.run, 'adapters', String(source), String(instance))
}

export function pluginData(name, paths = runtimePaths()) {
  const parts = name.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\:]/.test(part)))
    throw Error('Invalid plugin data namespace')
  return path.join(paths.plugins, ...parts)
}
