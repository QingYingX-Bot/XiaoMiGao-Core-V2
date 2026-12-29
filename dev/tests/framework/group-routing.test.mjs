import test from 'node:test'
import assert from 'node:assert/strict'

const { default: MiGaoBot } = await import('../../../lib/core/bot.js')

test('group routing uses ICQQ priority and never persists handlers', async (t) => {
  const bot = new MiGaoBot()
  t.after(async () => { await bot.shutdown().catch(() => {}) })
  const icqq = {
    adapter: { name: 'ICQQ', id: 'QQ' },
    gl: new Map([[780710871, { group_id: 780710871, group_name: '米糕糕？' }]]),
    nickname: '小米糕',
  }
  const qqbot = {
    adapter: { name: 'QQBot', id: 'QQBot' },
    gl: new Map([['4015469418:BE3DDDDFB0B526F4CB71481881E15C81', { group_id: 'BE3DDDDFB0B526F4CB71481881E15C81' }]]),
    nickname: '小米糕',
  }
  bot.bots['3911591474'] = icqq
  bot.bots['4015469418'] = qqbot
  bot.uin.push('3911591474', '4015469418')

  assert.deepEqual(bot.accounts({ adapter: 'ICQQ', online: true }).map((item) => item.id), ['3911591474'])
  assert.equal((await bot.groupMembership('3911591474', 780710871)).state, 'in')
  assert.deepEqual((await bot.findAccountsInGroup(780710871, { adapter: 'ICQQ' })).map((item) => item.accountId), ['3911591474'])

  const qqbotRoute = bot.routeGroupMessage({ accountId: '4015469418', adapter: 'QQBot', groupId: 780710871 })
  assert.equal(qqbotRoute.skip, true)
  assert.equal(qqbotRoute.primary.id, '3911591474')
  assert.equal(bot.shouldSkipDuplicateGroupMessage({ accountId: '3911591474', adapter: 'ICQQ', groupId: 780710871 }), false)
  assert.equal(bot.shouldSkipDuplicateGroupMessage({ accountId: '4015469418', adapter: 'QQBot', groupId: 780710871, bypass: true }), false)
  assert.equal('groupHandlers' in bot, false)
})

test('QQBot takes over when ICQQ leaves, goes offline, or membership is unknown', async (t) => {
  const bot = new MiGaoBot()
  t.after(async () => { await bot.shutdown().catch(() => {}) })
  const icqq = {
    adapter: { name: 'ICQQ', id: 'QQ' },
    gl: new Map([[1070221868, { group_id: 1070221868 }]]),
  }
  const qqbot = {
    adapter: { name: 'QQBot', id: 'QQBot' },
    gl: new Map(),
    identityByNumber: { group: new Map([['1070221868', 'group-openid']]), user: new Map() },
  }
  bot.bots['3911591474'] = icqq
  bot.bots['4015469418'] = qqbot
  bot.uin.push('3911591474', '4015469418')

  const qqbotInput = { accountId: '4015469418', adapter: 'QQBot', groupId: '1070221868' }
  const icqqInput = { accountId: '3911591474', adapter: 'ICQQ', groupId: '1070221868' }
  assert.equal(bot.shouldSkipDuplicateGroupMessage(qqbotInput), true)
  assert.equal(bot.shouldSkipDuplicateGroupMessage(icqqInput), false)

  icqq.gl.clear()
  assert.equal(bot.shouldSkipDuplicateGroupMessage(qqbotInput), false)
  assert.equal(bot.shouldSkipDuplicateGroupMessage(icqqInput), true)
  bot.uin.splice(0, bot.uin.length)
  assert.equal(bot.shouldSkipDuplicateGroupMessage(qqbotInput), false)
  assert.equal(bot.shouldSkipDuplicateGroupMessage(icqqInput), false)
})
