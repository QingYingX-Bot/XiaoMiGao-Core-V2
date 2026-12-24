import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { Cfg } from '../../../lib/core/config/index.js'
import { logger } from '../../../lib/core/log.js'

test('real config watchers ignore initial scans but preserve reload, recovery and shutdown', { timeout: 65000 }, async t => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'migao-config-watch-'))
  const cwd = process.cwd(), previousBot = globalThis.Bot, previousCfg = globalThis.cfg
  const cfg = new Cfg()
  const defaults = path.join(root, 'defaults')
  const users = path.join(root, 'config')
  fs.mkdirSync(defaults, { recursive: true })
  fs.writeFileSync(path.join(defaults, 'plugins.yaml'), 'file_watch: true\n')
  fs.writeFileSync(path.join(defaults, 'server.yaml'), 'port: 1234\n')
  fs.writeFileSync(path.join(defaults, 'permissions.yaml'), 'master: []\n')
  Object.defineProperty(cfg, 'defaultDir', { value: defaults })
  Object.defineProperty(cfg, 'userDir', { value: users })
  process.chdir(root)
  globalThis.Bot = {}
  globalThis.cfg = cfg
  const logs = [], warnings = [], attempts = []
  t.mock.method(logger, 'mark', (...args) => logs.push(args.join(' ')))
  t.mock.method(logger, 'warn', (...args) => warnings.push(args.join(' ')))
  const reload = cfg.reload.bind(cfg)
  cfg.reload = (...args) => { attempts.push(args); return reload(...args) }
  let hooks = 0
  cfg.change_server = () => { hooks++ }
  t.after(async () => {
    await cfg.close()
    globalThis.Bot = previousBot
    globalThis.cfg = previousCfg
    process.chdir(cwd)
    fs.rmSync(root, { recursive: true, force: true })
  })
  fs.mkdirSync(users,{recursive:true})
  fs.writeFileSync(path.join(users,'server.yaml'),'port: 1234\n')
  cfg.initCfg()
  await Promise.all(Object.values(cfg.watcher).map(w => once(w, 'ready')))
  // 默认配置也会在启动后的第一次使用时才注册监听。
  cfg.getdefSet('permissions')
  await once(cfg.watcher['default_config.permissions'], 'ready')
  await delay(5300)
  assert.equal(attempts.length, 0, 'initial discovery must not reload or invoke hooks')
  assert.equal(logs.length, 0)
  assert.equal(hooks, 0)

  const file = path.join(users, 'server.yaml')
  const watcher = cfg.watcher['config.server']
  async function mutate(event, write) {
    const count = attempts.length
    const observed = once(watcher, event)
    write()
    await observed
    const deadline = Date.now() + 7500
    while (attempts.length === count && Date.now() < deadline) await delay(50)
    assert.equal(attempts.length, count + 1, `${event} must cause a real reload`)
    await delay(200)
  }
  await mutate('change', () => fs.writeFileSync(file, 'port: 4321\n'))
  assert.equal(cfg.server.port, 4321)
  assert.equal(hooks, 1)
  assert.match(logs.at(-1), /修改配置文件 \[config\] \[server\]/)

  for (const invalid of ['port: 70000\n', '[']) {
    await mutate('change', () => fs.writeFileSync(file, invalid))
    assert.equal(cfg.server.port, 4321, 'invalid YAML or values retain the last valid snapshot')
    assert.equal(hooks, 1)
    assert.equal(logs.length, 1)
  }
  assert.equal(warnings.length, 2)

  await mutate('unlink', () => fs.unlinkSync(file))
  assert.equal(cfg.server.port, 1234, 'deletion falls back to defaults')
  assert.match(logs.at(-1), /删除配置文件/)
  await mutate('add', () => fs.writeFileSync(file, 'port: 5678\n'))
  assert.equal(cfg.server.port, 5678, 'recreated files are not ignored')
  assert.match(logs.at(-1), /新增配置文件/)
  assert.equal(hooks, 3)
  assert.equal(logs.length, 3)

  const observed = once(watcher, 'change')
  fs.writeFileSync(file, 'port: 6789\n')
  await observed
  const count = attempts.length
  const watchers = Object.values(cfg.watcher)
  await cfg.close()
  await delay(5300)
  assert.equal(attempts.length, count, 'closing cancels pending debounced reloads')
  assert.equal(cfg.server.port, 5678)
  assert.equal(hooks, 3)
  assert.ok(watchers.every(w => w.closed))
  assert.deepEqual(Object.keys(cfg.watcher), [])
})
