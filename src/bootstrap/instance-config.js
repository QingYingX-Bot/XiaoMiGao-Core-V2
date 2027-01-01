import { configRoot, defaultRoot, readObject, mergeConfig } from './config-layout.js'
import { runtimePaths } from './paths.js'
import { envValue, envKeys } from './env.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function runtimeDirectory(root, env = process.env) {
  const cwd = path.resolve(envValue('MIGAO_RUNTIME_DIR', env) || root)
  env.MIGAO_RUNTIME_DIR = cwd
  if (env.XMG_RUNTIME_DIR !== undefined) env.XMG_RUNTIME_DIR = cwd
  return cwd
}

/** Shared by direct startup and CLI. Existing operator configuration is never overwritten. */
export function ensurePm2Config(root, cwd = process.cwd(), name = processName()) {
  const paths = runtimePaths(cwd)
  const file = path.join(paths.config, 'pm2.yaml')
  if (fs.existsSync(file)) return file
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const template = readObject(path.join(defaultRoot,'pm2.yaml')).apps[0]
  const dirs = {MIGAO_PLUGINS_DIR:paths.extensions,MIGAO_DATA_DIR:paths.data,MIGAO_RUN_DIR:paths.run,MIGAO_TEMP_DIR:paths.temp,MIGAO_LOG_DIR:paths.logs}
  const baseEnv = { ...template.env, ...dirs, MIGAO_RUNTIME_DIR: cwd, MIGAO_PROCESS_NAME: name, MIGAO_CONFIG_DIR: configRoot(cwd) }
  const coreConfig = mergeConfig(readObject(path.join(defaultRoot, 'core.yaml')), readObject(path.join(paths.config, 'core.yaml')))
  const isolation = coreConfig.process_isolation || {}
  const apps = [{ ...template, name, script: path.resolve(root, template.script), cwd, interpreter: process.execPath, env: baseEnv }]
  const aux = (suffix, kind, source) => ({
    ...template,
    name: `${name}-${suffix}`,
    script: path.resolve(root, 'host.js'),
    cwd,
    interpreter: process.execPath,
    args: source ? [kind, source] : [kind],
    env: { ...baseEnv, MIGAO_HOST_KIND: kind, ...(source ? { MIGAO_ADAPTER_SOURCE: source } : {}) },
  })
  if (isolation.stats === true) apps.push(aux('Stats', 'stats'))
  if (isolation.adapters === true) {
    if (fs.existsSync(path.join(paths.extensions, 'ICQQ-Plugin', 'index.js'))) apps.push(aux('ICQQ', 'adapter', 'icqq'))
    if (fs.existsSync(path.join(paths.extensions, 'QQBot-Plugin', 'index.js'))) apps.push(aux('QQBot', 'adapter', 'qqbot'))
  }
  const config = { apps }
  try { fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  return file
}

export function processName() {
  return envValue('MIGAO_PROCESS_NAME') || 'MiGao'
}

/** Shared selection for the CLI, diagnostics and tuning. */
export function appIndex(settings, name = processName()) {
  if (!Array.isArray(settings?.apps) || !settings.apps.length) throw Error('Invalid pm2.apps')
  const names = new Set()
  for (const app of settings.apps) {
    if (typeof app?.name !== 'string' || !app.name.trim() || names.has(app.name))
      throw Error('Invalid or duplicate pm2 app name')
    names.add(app.name)
  }
  const index = settings.apps.findIndex(app => app.name === name)
  if (index < 0) throw Error('pm2.yaml 未找到目标进程，请核对 MIGAO_PROCESS_NAME')
  return index
}

export function checkInstance(settings, cwd = process.cwd()) {
  const index = appIndex(settings)
  const app = settings.apps[index]
  const same = (actual, expected) => fs.realpathSync(actual) === fs.realpathSync(expected)
  const env = app.env ?? {}
  if (typeof env !== 'object' || Array.isArray(env)) throw Error('Invalid pm2.env')
  if (typeof app.script !== 'string' || !app.script.trim() ||
      !fs.statSync(path.resolve(cwd, app.script)).isFile() ||
      !same(path.resolve(cwd, app.script), fileURLToPath(new URL('../../app.js',import.meta.url)))) throw Error('Invalid pm2.script')
  if ((app.cwd !== undefined && !same(path.resolve(cwd, app.cwd), cwd)) ||
      envKeys('MIGAO_RUNTIME_DIR').some(key => env[key] !== undefined && !same(path.resolve(cwd, env[key]), cwd)))
    throw Error('Invalid pm2.cwd / MIGAO_RUNTIME_DIR')
  if (envKeys('MIGAO_PROCESS_NAME').some(key => env[key] !== undefined && env[key] !== app.name))
    throw Error('Invalid pm2 MIGAO_PROCESS_NAME')
  const actual = runtimePaths(cwd,{...process.env,...env})
  const expected = runtimePaths(cwd)
  for (const key of ['data','run','temp','logs','extensions']) if (actual[key] !== expected[key])
    throw Error('Invalid pm2 runtime path: '+key)
  const dir = envValue('MIGAO_CONFIG_DIR', env)
  if (dir !== undefined && !same(path.resolve(cwd, dir), configRoot(cwd)))
    throw Error('Invalid pm2 MIGAO_CONFIG_DIR')
  if (app.interpreter !== undefined && app.exec_interpreter !== undefined &&
      app.interpreter !== app.exec_interpreter) throw Error('Conflicting pm2.interpreter / exec_interpreter')
  const exe = app.exec_interpreter !== undefined ? app.exec_interpreter : app.interpreter
  if (exe !== undefined) {
    if (typeof exe !== 'string' || !/^node(js)?(\.exe)?$/i.test(path.basename(exe))) throw Error('Invalid pm2.interpreter')
    const dirs = exe.includes(path.sep) ? [cwd] : (env.PATH ?? process.env.PATH ?? '').split(path.delimiter)
    if (!exe || !dirs.some(dir => {
      try {
        const file = path.resolve(dir,exe)
        fs.accessSync(file,fs.constants.X_OK)
        return fs.statSync(file).isFile()
      } catch { return false }
    })) throw Error('Invalid pm2.interpreter')
  }
}
