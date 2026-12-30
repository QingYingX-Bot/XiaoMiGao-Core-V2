import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { envKeys, envValue, envFlag } from '../../../src/bootstrap/env.js'
import { runtimePaths } from '../../../src/bootstrap/paths.js'
import { configRoot } from '../../../src/bootstrap/config-layout.js'
import { processName, runtimeDirectory } from '../../../src/bootstrap/instance-config.js'

test('MIGAO env values win over legacy XMG fallbacks and ignore JIULI names', () => {
  assert.equal(envValue('MIGAO_CONFIG_DIR', { MIGAO_CONFIG_DIR: 'new', JIULI_CONFIG_DIR: 'old' }), 'new')
  assert.equal(envValue('MIGAO_CONFIG_DIR', { JIULI_CONFIG_DIR: 'old' }), undefined)
  assert.equal(envValue('MIGAO_CONFIG_DIR', { MIGAO_CONFIG_DIR: '', JIULI_CONFIG_DIR: 'old' }), undefined)
  assert.equal(envValue('MIGAO_CONFIG_DIR', {}), undefined)
  assert.equal(envFlag('MIGAO_CHILD', { JIULI_CHILD: '1' }), false)
  assert.equal(envFlag('MIGAO_CHILD', { MIGAO_CHILD: '0', JIULI_CHILD: '1' }), false)
  assert.deepEqual(envKeys('MIGAO_REDIS'), ['MIGAO_REDIS'])
  assert.deepEqual(envKeys('MIGAO_DATA_DIR'), ['MIGAO_DATA_DIR'])
  assert.equal(envFlag('MIGAO_FORCE_TTY', { FORCE_TTY: '1' }), true)
})

test('runtime paths and config root use MIGAO values and ignore JIULI names', () => {
  const root = path.resolve('/tmp/env-fixture')
  const paths = runtimePaths(root, { JIULI_CONFIG_DIR: 'conf', JIULI_PLUGINS_DIR: 'ext' })
  assert.equal(paths.config, path.join(root, 'config'))
  assert.equal(paths.extensions, path.join(root, 'plugins'))
  assert.equal(configRoot(root, { JIULI_CONFIG_DIR: 'conf' }), path.join(root, 'config'))
  assert.equal(configRoot(root, { MIGAO_CONFIG_DIR: 'new', JIULI_CONFIG_DIR: 'old' }), path.join(root, 'new'))
})

test('runtimeDirectory resolves legacy runtime dir and keeps MIGAO_RUNTIME_DIR in sync', () => {
  const cwd = path.resolve('instance')
  const legacy = { XMG_RUNTIME_DIR: cwd }
  assert.equal(runtimeDirectory('/install', legacy), cwd)
  assert.equal(legacy.MIGAO_RUNTIME_DIR, cwd)
  assert.equal(legacy.XMG_RUNTIME_DIR, cwd)
  const current = path.resolve('current')
  assert.equal(runtimeDirectory('/install', { MIGAO_RUNTIME_DIR: current, XMG_RUNTIME_DIR: path.resolve('old') }), current)
})

test('processName reads MIGAO_PROCESS_NAME before legacy XMG_PROCESS_NAME', (t) => {
  const saved = { MIGAO_PROCESS_NAME: process.env.MIGAO_PROCESS_NAME, XMG_PROCESS_NAME: process.env.XMG_PROCESS_NAME }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  delete process.env.MIGAO_PROCESS_NAME
  process.env.XMG_PROCESS_NAME = 'Legacy'
  assert.equal(processName(), 'Legacy')
  process.env.MIGAO_PROCESS_NAME = 'Current'
  assert.equal(processName(), 'Current')
  delete process.env.MIGAO_PROCESS_NAME
  delete process.env.XMG_PROCESS_NAME
  assert.equal(processName(), 'MiGao')
})
