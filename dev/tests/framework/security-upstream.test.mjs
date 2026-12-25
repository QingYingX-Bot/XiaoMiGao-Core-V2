import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const previous = process.cwd()
const root = fs.mkdtempSync(join(tmpdir(), 'migao-security-'))
process.chdir(root)
fs.mkdirSync('config', { recursive: true })
fs.writeFileSync('config/permissions.yaml', 'master:\n  - "a:u"\n  - "stdin:stdin"\nmasterQQ:\n  - u\n  - stdin\n')
const { Cfg } = await import('../../../lib/core/config/index.js')
const cfg = new Cfg()
const { safeMediaName } = await import('../../../plugins/system/add.js')
const { default: Version } = await import('../../../plugins/system/version.js')

after(async () => {
  await cfg.close()
  process.chdir(previous)
  fs.rmSync(root, { recursive: true, force: true })
})

test('master identity is recomputed from local config and rejects forged stdin', () => {
  const base = { post_type: 'message', message_type: 'private', self_id: 'a', user_id: 'u' }
  assert.equal(cfg.isMasterEvent(base), true)
  assert.equal(cfg.isMasterEvent({ ...base, isMaster: true }), true)
  assert.equal(cfg.isMasterEvent({ ...base, sender: { user_id: 'other' } }), false)
  assert.equal(cfg.isMasterEvent({ ...base, anonymous: true }), false)
  assert.equal(cfg.isMasterEvent({ ...base, user_id: { toString: () => 'u' } }), false)
  assert.equal(cfg.isMasterEvent({ ...base, self_id: 'stdin', user_id: 'stdin' }), false)
  assert.equal(cfg.isMasterEvent({ ...base, self_id: 'stdin', user_id: 'stdin', [Symbol.for('migao.internal.stdin')]: true }), true)
})

test('media names accept normal files and reject traversal or control characters', () => {
  for (const name of ['ABC.png', 'a-b_c.jpg', '中文.png', 'a@b.png'])
    assert.equal(safeMediaName(name), name)
  for (const name of ['', '.', '..', '../x.png', 'a/b.png', 'a\\b.png', 'a\u0000b.png'])
    assert.equal(safeMediaName(name), '')
})

test('framework version comes from install root instead of cwd package.json', () => {
  assert.equal(Version.realVersion(), '1.0.0')
})
