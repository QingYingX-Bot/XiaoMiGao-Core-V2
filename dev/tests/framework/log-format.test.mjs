import test from 'node:test'
import assert from 'node:assert/strict'

const { default: util } = await import('../../../lib/core/util.js')
const { logger } = await import('../../../lib/core/log.js')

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
  assert.ok(!util.describeSceneBadge(group).includes('4015469418'))
  assert.match(util.describeSceneBadge(group), /FB57\.\.0D42/)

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

test('terminal prompt is cleared before log output and restored afterwards', async (t) => {
  const { setTerminalPrompt } = await import('../../../lib/core/log.js')
  const order = []
  t.mock.method(console, 'log', () => order.push('log'))
  t.after(() => setTerminalPrompt(null))
  setTerminalPrompt({ clear: () => order.push('clear'), restore: () => order.push('restore') })
  util.makeLog('info', 'prompt fixture', 'Render')
  assert.deepEqual(order, ['clear', 'log', 'restore'])
})
