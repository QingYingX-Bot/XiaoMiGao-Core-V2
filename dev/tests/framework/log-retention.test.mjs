import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupOldLogs } from '../../../lib/core/log.js'

function fixture(t, retention = 7) {
  const dir = mkdtempSync(join(tmpdir(), 'migao-log-retention-'))
  const previous = globalThis.cfg
  globalThis.cfg = { bot: { log_retention_days: retention } }
  t.after(() => {
    if (previous === undefined) delete globalThis.cfg
    else globalThis.cfg = previous
    rmSync(dir, { recursive: true, force: true })
  })
  for (const group of ['debug', 'adapters', 'sdk']) fs.mkdirSync(join(dir, group), { recursive: true })
  return dir
}

function write(dir, relative, content = 'log') {
  const file = join(dir, relative)
  fs.mkdirSync(join(file, '..'), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

test('七天轮转保留今天和前六天，并清理三个通道目录的旧日志', (t) => {
  const dir = fixture(t)
  const kept = [
    write(dir, 'debug/framework.2026-12-23.log'),
    write(dir, 'debug/stats.2026-12-29.log'),
    write(dir, 'adapters/ICQQ-1.2026-12-29.log'),
    write(dir, 'sdk/QQBot-1.2026-12-29.log'),
    write(dir, 'debug/notes.txt'),
    write(dir, 'debug/bad.2026-02-30.log'),
    write(dir, 'migao.2026-12-20.log'),
  ]
  const removed = [
    write(dir, 'debug/framework.2026-12-22.log'),
    write(dir, 'debug/stats.2026-12-22.log'),
    write(dir, 'adapters/ICQQ-1.2026-12-22.log'),
    write(dir, 'sdk/QQBot-1.2026-12-22.log'),
  ]
  const outside = write(dir, 'outside.log')
  const link = join(dir, 'debug/link.2026-12-20.log')
  fs.symlinkSync(outside, link)

  const result = cleanupOldLogs({ dir, day: '2026-12-29' })
  assert.deepEqual(result, { removed: 4, days: 7, cutoff: '2026-12-23' })
  for (const file of kept) assert.equal(fs.existsSync(file), true, file)
  for (const file of removed) assert.equal(fs.existsSync(file), false, file)
  assert.equal(fs.existsSync(outside), true)
  assert.equal(fs.existsSync(link), true)
})

test('保留天数设为 0/false/off 时关闭清理', (t) => {
  for (const retention of [0, false, 'off']) {
    const dir = fixture(t, retention)
    const old = write(dir, 'debug/framework.2020-01-01.log')
    const result = cleanupOldLogs({ dir, day: '2026-12-29' })
    assert.equal(result.removed, 0)
    assert.equal(fs.existsSync(old), true)
  }
})

test('保留八天时包含前七天，非法日期不删除', (t) => {
  const dir = fixture(t, 8)
  const keep = write(dir, 'debug/framework.2026-12-22.log')
  const remove = write(dir, 'debug/framework.2026-12-21.log')
  const invalid = write(dir, 'debug/framework.2026-13-40.log')
  const result = cleanupOldLogs({ dir, day: '2026-12-29' })
  assert.equal(result.removed, 1)
  assert.equal(fs.existsSync(keep), true)
  assert.equal(fs.existsSync(remove), false)
  assert.equal(fs.existsSync(invalid), true)
})
