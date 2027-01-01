import test from 'node:test'
import assert from 'node:assert/strict'

const { default: util } = await import('../../../lib/core/util.js')
const { logger, setLog } = await import('../../../lib/core/log.js')

test('log scene strips repeated bot prefixes and shortens scoped identifiers', () => {
  assert.equal(util.shortId('4015469418:FB57F2580960B41BCC3E356F87390D42', '4015469418'), 'FB57..0D42')
  assert.equal(util.shortId('4015469418:FB57F2580960B41BCC3E356F87390D42'), 'FB57..0D42')
  assert.equal(util.shortId('4015469418:123456789', '4015469418'), '123456789')
  assert.equal(util.shortId('4015469418/0123456789abcdef', '4015469418'), '0123..cdef')
  assert.equal(util.shortId('123456789'), '123456789')

  const group = {
    isGroup: true,
    self_id: '4015469418',
    group_id: '4015469418:FB57F2580960B41BCC3E356F87390D42',
    group_name: '崩坏：星穹铁道交流',
    user_id: '4015469418:8B64A775AE442688DC888197A5D3BF37',
    sender: { nickname: '夕落', role: 'admin' },
    isMaster: true,
    atBot: true,
  }
  assert.equal(
    util.describeScene(group),
    '群 崩坏：星穹铁道交流(FB57..0D42) · 夕落(8B64..BF37) · 管理员/主人/@Bot',
  )
  const coloredGroup = util.describeScene(group, true)
  assert.ok(coloredGroup.includes(logger.green('管理员')))
  assert.ok(coloredGroup.includes(logger.red('主人')))
  assert.ok(!util.describeScene(group, true).includes('4015469418'))

  const privateEvent = {
    isPrivate: true,
    self_id: '4015469418',
    user_id: '4015469418:3B1253D871C88BCE95EAE0F4D42E5DE2',
    sender: { nickname: '清影' },
  }
  assert.equal(util.describeScene(privateEvent), '好友 清影(3B12..5DE2) · 私聊')

  const bound = {
    isGroup: true,
    self_id: '4015469418',
    group_id: '123456789',
    group_name: '测试群',
    user_id: '987654321',
    sender: { nickname: '清影', role: 'owner' },
  }
  assert.equal(util.describeScene(bound), '群 测试群(123456789) · 清影(987654321) · 群主')
  assert.ok(util.describeScene(bound, true).includes(logger.yellow('群主')))
})

test('log at extraction omits self mention because scene tags already show @Bot', () => {
  const event = {
    self_id: '3911591474',
    message: [
      { type: 'reply', id: 1 },
      { type: 'at', qq: 3911591474, text: '@米糕？' },
      { type: 'at', qq: 2621529331, text: '@清影' },
      { type: 'text', text: ' qwe' },
    ],
  }
  assert.deepEqual(util.extractAts(event), ['@清影'])
})

test('log origin labels distinguish adapters while preserving full account ids', () => {
  assert.equal(util.formatOrigin('ICQQ', '3911591474'), '[ICQQ 3911591474]')
  assert.equal(util.formatOrigin('QQBot', '4015469418'), '[QBot 4015469418]')
  assert.equal(util.describeOrigin({ adapter_name: 'ICQQ', self_id: '3911591474' }), '[ICQQ 3911591474]')
  assert.equal(util.describeOrigin({ adapter_id: 'QQ', self_id: '3911591474' }), '[ICQQ 3911591474]')
  assert.equal(util.describeOrigin({ adapter_name: 'QQBot', self_id: '4015469418' }), '[QBot 4015469418]')
  assert.ok(util.formatOrigin('ICQQ', '3911591474', true).includes(logger.cyanBright('ICQQ')))
  assert.ok(util.formatOrigin('QQBot', '4015469418', true).includes(logger.magentaBright('QBot')))
  assert.equal(util.formatAccount('3911591474', 'ICQQ'), '[3911591474]')
  assert.equal(util.formatAccount('4015469418', 'QQBot'), '[4015469418]')
  assert.ok(util.formatAccount('3911591474', 'ICQQ', true).includes(logger.cyanBright('3911591474')))
  assert.ok(util.formatAccount('4015469418', 'QQBot', true).includes(logger.magentaBright('4015469418')))
})

test('terminal prompt is cleared before log output and restored afterwards', async (t) => {
  const { setTerminalPrompt, writeTerminalNotice } = await import('../../../lib/core/log.js')
  const order = []
  t.mock.method(console, 'log', () => order.push('log'))
  let terminal = ''
  t.mock.method(process.stderr, 'write', (x) => { terminal += x; return true })
  t.after(() => setTerminalPrompt(null))
  setTerminalPrompt({ clear: () => order.push('clear'), restore: () => order.push('restore') })
  util.makeLog('info', 'prompt fixture', 'Render')
  assert.deepEqual(order, ['clear', 'log', 'restore'])
  order.length = 0
  writeTerminalNotice('terminal only\n')
  assert.deepEqual(order, ['clear', 'restore'])
  assert.equal(terminal, 'terminal only\n')
})

test('media-only messages get an INFO log summary without overwriting adapter metadata', async () => {
  const { PluginsLoader } = await import('../../../lib/core/loader.js')
  const loader = new PluginsLoader()
  const event = {
    self_id: '456',
    post_type: 'message',
    message_type: 'group',
    sub_type: 'normal',
    group_id: '123',
    user_id: '789',
    sender: { user_id: '789', nickname: 'tester' },
    message: [{ type: 'image', file: 'a.png', url: 'https://example.test/a.png' }],
  }
  loader.dealEvent(event)
  assert.equal(event.msg, undefined)
  assert.equal(event.__mediaLog, '[图片]')

  const face = {
    ...event,
    __mediaLog: undefined,
    message: [{ type: 'face', id: 14 }],
  }
  loader.dealEvent(face)
  assert.equal(face.msg, undefined)
  assert.equal(face.__mediaLog, '表情(14)')

  const rich = {
    ...event,
    __mediaLog: '[图片 100×100 12B]',
    message: [{ type: 'image', file: 'a.png' }],
  }
  loader.dealEvent(rich)
  assert.equal(rich.__mediaLog, '[图片 100×100 12B]')
})

test('plugin logs use the active plugin key as their source', async (t) => {
  const { runAsLoading } = await import('../../../lib/core/loading.js')
  const lines = []
  t.mock.method(console, 'log', (line) => lines.push(String(line)))
  t.after(() => {
    logger.setWriteFile(false)
    setLog('off')
  })
  logger.setWriteFile(false)
  setLog('info')
  await runAsLoading('Mys-plugin', async () => {
    logger.mark('[米游社推送任务] source attribution')
  })
  assert.ok(lines.some((line) => line.includes('source attribution') && line.includes('米游社')))
  assert.ok(!lines.some((line) => line.includes('source attribution') && line.includes('MiGao')))
})

test('task runner logs use the TASK source', async (t) => {
  const { PluginsLoader } = await import('../../../lib/core/loader.js')
  const lines = []
  t.mock.method(console, 'log', (line) => lines.push(String(line)))
  t.after(() => {
    logger.setWriteFile(false)
    setLog('off')
  })
  logger.setWriteFile(false)
  setLog('info')
  const loader = new PluginsLoader()
  let ran = false
  await loader.runTask('[demo(* * * * * *)]', {
    name: 'demo',
    cron: '* * * * * *',
    log: true,
    self: {},
    fnc: () => { ran = true },
  })
  assert.equal(ran, true)
  assert.ok(lines.some((line) => /\[\s*TASK\s*\]/.test(line) && line.includes('[开始处理]')))
  assert.ok(lines.some((line) => /\[\s*TASK\s*\]/.test(line) && line.includes('[完成')))
})
