import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../../../lib/storage/sqlite/database.js'
import { settings } from '../../../lib/statistics/service.js'
import { normalizeRaw, parsePayload } from '../../../plugins/ICQQ-Plugin/Model/statistics-parser.js'
import { canonicalMessageContent } from '../../../plugins/ICQQ-Plugin/Model/message-content.js'
import { rawMessageLine } from '../../../plugins/ICQQ-Plugin/Model/raw-log.js'
import { stripImplicitReplyAt } from '../../../plugins/ICQQ-Plugin/Model/reply-at.js'

test('ICQQ stores a reparseable raw message snapshot without binary payloads', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'icqq-raw-'))
  const cfg = settings({ config: dir })
  cfg.ranking.avatar = false
  const db = new Database(dir, cfg, false, { icqq: { parsePayload } })
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const event = normalizeRaw({
    post_type: 'message', message_type: 'group', sub_type: 'normal', self_id: 3911591474,
    user_id: 2621529331, group_id: 1070221868, group_name: '测试2', message_id: 'm1', seq: 1, rand: 2, time: 3,
    raw_message: 'hello', sender: { user_id: 2621529331, nickname: '清影', card: '', role: 'admin' },
    message: [{ type: 'text', text: 'hello' }, { type: 'image', file: Buffer.from('image-bytes'), name: 'a.png', size: 12 }],
    source: { user_id: 1, seq: 2, message: 'quote' },
  }, { source: 'icqq', app: '3911591474', bot: '3911591474', self: '3911591474' })
  const row = db.ingest(event)
  const payload = db.get('SELECT payload_format,payload_version,payload_json FROM message_payloads WHERE message_id=?', row.id)
  assert.equal(payload.payload_format, 'icqq.raw')
  assert.equal(payload.payload_version, 2)
  const raw = JSON.parse(payload.payload_json)
  assert.equal(raw.raw_format, 'icqq.raw')
  assert.equal(raw.raw_version, 2)
  assert.equal(raw.raw_message, 'hello')
  assert.ok(raw.message.some((part) => part.type === 'image' && part.file === '[binary 11B]'))
  const rebuilt = await db.rebuild({ reparse: true })
  assert.equal(rebuilt.processed, 1)
  assert.equal(db.verify({ deep: true }).ok, true)
})


test('ICQQ reply snapshots rebuild content without the duplicated ICQQ at marker', () => {
  const segments = [
    { type: 'reply', id: 40928, text: '312' },
    { type: 'at', qq: 2621529331, text: '@清影' },
    { type: 'text', text: ' 123' },
  ]
  assert.equal(canonicalMessageContent(segments, '{at:2621529331} {at:2621529331} 123'), '{at:2621529331} 123')
  const event = normalizeRaw({
    post_type: 'message', message_type: 'group', sub_type: 'normal', self_id: 3911591474,
    user_id: 2621529331, group_id: 780710871, message_id: 'm-reply', seq: 1, rand: 2, time: 3,
    raw_message: '@清影 123',
    content: '{at:2621529331} {at:2621529331} 123',
    sender: { user_id: 2621529331, nickname: '清影' },
    message: segments,
  }, { source: 'icqq', app: '3911591474', bot: '3911591474', self: '3911591474' })
  assert.equal(event.raw.content, '{at:2621529331} 123')
  assert.equal(event.raw.message.filter((part) => part.type === 'at').length, 1)
  assert.equal(event.message.content, '@清影 123')
})


test('ICQQ raw message debug line includes complete metadata, source and full segments', () => {
  const line = rawMessageLine({
    post_type: 'message', message_type: 'group', sub_type: 'normal', self_id: 3911591474,
    group_id: 1070221868, group_name: '测试2', user_id: 2621529331,
    sender: { user_id: 2621529331, nickname: 'QingYingX', card: '清影', role: 'admin', title: '称号', level: 7 },
    message_id: 'm-full', seq: 19962, rand: 2000107931, time: 1798465412, msg_id: '1234567890',
    nt: true, pktnum: 1, index: 0, div: 0, atme: true, atall: false, font: 'unknown',
    raw_message: '@米糕？ qwe', content: '{at:3911591474} {at:3911591474} qwe',
    source: { user_id: 3911591474, time: 1798465412, seq: 19962, rand: 2000107931, message: '[图片]' },
    parsed: { brief: '@米糕？ qwe', extra: { 16: { 1: Buffer.from('abc') } }, anon: null },
    message: [
      { type: 'reply', id: 19962, text: '[图片]' },
      { type: 'at', qq: 3911591474, text: '@米糕？' },
      { type: 'text', text: ' qwe' },
      { type: 'face', id: 14, faceType: 1, extraFlag: 'kept' },
    ],
  })
  for (const expected of [
    '原始消息',
    '群=1070221868(测试2)',
    '账号=3911591474',
    '类型=message/group/normal',
    'sender={"user_id":2621529331',
    '"nickname":"QingYingX"',
    'ID=m-full',
    'seq=19962',
    'rand=2000107931',
    'time=1798465412',
    'atme=true',
    'atall=false',
    'source={"user_id":3911591474',
    'parsed=',
    '[binary 3B]',
    '"faceType":1',
    '"extraFlag":"kept"',
    'content="{at:3911591474} qwe{face:14}"',
  ]) assert.ok(line.includes(expected), `missing ${expected} in ${line}`)
})

test('ICQQ reply without explicit at strips the implicit reply at marker', () => {
  const data = {
    self_id: 3911591474,
    source: { user_id: 2621529331, time: 1, seq: 19973, rand: 2, message: 'qwe' },
    message: [
      { type: 'reply', id: 19973, text: 'qwe' },
      { type: 'at', qq: 2621529331, text: '@QingYingX' },
      { type: 'text', text: ' 123' },
    ],
    parsed: {},
  }
  const originalRaw = '@QingYingX 123'
  const originalContent = '{at:2621529331} 123'
  const result = stripImplicitReplyAt(data, originalContent, originalRaw)
  assert.equal(result.removed, true)
  assert.equal(result.raw, '123')
  assert.equal(result.fallback, '123')
  assert.equal(canonicalMessageContent(data.message, result.fallback), '123')
  assert.deepEqual(data.message, [
    { type: 'reply', id: 19973, text: 'qwe' },
    { type: 'text', text: '123' },
  ])
  assert.equal(data.atme, false)
})

test('ICQQ reply with explicit at keeps one at marker', () => {
  const data = {
    self_id: 3911591474,
    source: { user_id: 2621529331, time: 1, seq: 19973, rand: 2, message: 'qwe' },
    message: [
      { type: 'reply', id: 19973, text: 'qwe' },
      { type: 'at', qq: 2621529331, text: '@QingYingX' },
      { type: 'text', text: ' 321' },
    ],
    parsed: {},
  }
  const result = stripImplicitReplyAt(data, '{at:2621529331} {at:2621529331} 321', '@QingYingX 321')
  assert.equal(result.removed, false)
  assert.equal(result.raw, '@QingYingX 321')
  assert.equal(canonicalMessageContent(data.message, result.fallback), '{at:2621529331} 321')
  assert.equal(data.message.filter((part) => part.type === 'at').length, 1)
  assert.equal(data.message[2].text, ' 321')
})

test('ICQQ reply to bot without explicit at clears atme and raw message debug keeps sdk fields', () => {
  const data = {
    post_type: 'message', message_type: 'group', sub_type: 'normal', self_id: 3911591474,
    group_id: 1070221868, group_name: '测试2', user_id: 2621529331,
    message_id: 'm-implicit', seq: 19974, rand: 3, time: 4,
    sender: { user_id: 2621529331, nickname: '清影' },
    source: { user_id: 3911591474, time: 1, seq: 19973, rand: 2, message: 'qwe' },
    message: [
      { type: 'reply', id: 19973, text: 'qwe' },
      { type: 'at', qq: 3911591474, text: '@米糕？' },
      { type: 'text', text: ' 999' },
    ],
    parsed: { brief: '@米糕？ 999', content: '{at:3911591474} 999', atme: true, atall: false },
    raw_message: '@米糕？ 999',
    atme: true, atall: false,
  }
  const result = stripImplicitReplyAt(data, '{at:3911591474} 999', '@米糕？ 999')
  assert.equal(result.removed, true)
  assert.equal(data.atme, false)
  assert.equal(data.parsed.atme, false)
  assert.equal(result.raw, '999')
  Object.defineProperty(data, '__icqqImplicitAtRemoved', { value: true, enumerable: false })
  Object.defineProperty(data, '__icqqOriginalRaw', { value: '@米糕？ 999', enumerable: false })
  Object.defineProperty(data, '__icqqOriginalContent', { value: '{at:3911591474} 999', enumerable: false })
  data.raw_message = result.raw
  const line = rawMessageLine(data)
  assert.ok(line.includes('implicit_at_removed=true'))
  assert.ok(line.includes('raw="999"'))
  assert.ok(line.includes('sdk_raw="@米糕？ 999"'))
  assert.ok(line.includes('sdk_content="{at:3911591474} 999"'))
  assert.ok(!line.includes('"type":"at"'))
})

test('ICQQ config no longer owns SDK debug switches', async () => {
  const { defaults, normalizeConfig, summarizeConfig } = await import('../../../plugins/ICQQ-Plugin/Model/config-schema.js')
  assert.equal(Object.hasOwn(defaults, 'sdk_log_level'), false)
  assert.equal(Object.hasOwn(defaults, 'log_raw_message'), false)
  const normalized = normalizeConfig({ permission: 'master', token: ['1:p:1'], sdk_log_level: 'debug', log_raw_message: true })
  assert.equal(Object.hasOwn(normalized, 'sdk_log_level'), false)
  assert.equal(Object.hasOwn(normalized, 'log_raw_message'), false)
  const summary = summarizeConfig(normalized)
  assert.equal(Object.hasOwn(summary, 'sdkLogLevel'), false)
  assert.equal(Object.hasOwn(summary, 'logRawMessage'), false)
})
