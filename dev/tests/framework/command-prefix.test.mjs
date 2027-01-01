import test from 'node:test'
import assert from 'node:assert/strict'
import Help from '../../../plugins/system/help.js'
import MessageStats from '../../../plugins/system/message-stats.js'
import CommandStats from '../../../plugins/system/command-stats.js'
import { Restart, RecallReply } from '../../../plugins/system/ops.js'

const matches = (plugin, msg) => (plugin.rule || []).some((rule) => {
  const reg = rule.reg instanceof RegExp ? rule.reg : new RegExp(rule.reg)
  return reg.test(msg)
})

test('help aliases keep MiGao brand and reject JiuLi aliases', () => {
  const help = new Help()
  for (const msg of ['#帮助', '#米糕帮助', '#米糕菜单', '#MiGao帮助', '#MiGao菜单', '#migao帮助', '#migao菜单'])
    assert.equal(matches(help, msg), true, msg)
  for (const msg of ['#玖璃帮助', '#玖璃菜单', '#JiuLi帮助', '#JiuLi菜单', '#jiuli帮助', '#jiuli菜单'])
    assert.equal(matches(help, msg), false, msg)
})

test('stats and ranking commands require # and removed aliases no longer match', () => {
  const stats = new MessageStats()
  for (const msg of ['#水群榜', '#水群日榜', '#水群总榜', '#水群统计', '#水群查询', '#水群机器人', '#水群机器人 群', '#水群机器人 收发', '#机器人统计'])
    assert.equal(matches(stats, msg), true, msg)
  for (const msg of [
    '/水群榜', '水群榜', '#消息统计', '#水群总统计', '#总水群统计', '#我的水群',
    '#机器人发言', '#机器人群排行', '#全局消息统计', '#水群机器人 全局', '#水群统计 榜',
  ])
    assert.equal(matches(stats, msg), false, msg)
})

test('command stats commands require # and old aliases no longer match', () => {
  const stats = new CommandStats()
  for (const msg of ['#命令统计', '#我的命令统计', '#群命令统计', '#全局命令统计'])
    assert.equal(matches(stats, msg), true, msg)
  for (const msg of ['/命令统计', '命令统计', '#本群命令统计', '#命令统计 群', '#命令统计 本群', '#命令统计 全局', '#命令统计 我的'])
    assert.equal(matches(stats, msg), false, msg)
})

test('ops commands require #', () => {
  const restart = new Restart()
  const recall = new RecallReply()
  for (const msg of ['#关机', '#停机']) assert.equal(matches(restart, msg), true, msg)
  for (const msg of ['关机', '停机']) assert.equal(matches(restart, msg), false, msg)
  for (const msg of ['#重启', '#重启 all', '#重启 全部', '#重启 icqq', '#重启 qq', '#重启 qqbot', '#重启 qb', '#重启 stats', '#重启 统计', '#重启all', '#重启ICQQ', '#重启qq', '#重启qqbot', '#重启qb', '#重启stats', '#重启统计'])
    assert.equal(matches(restart, msg), true, msg)
  for (const msg of ['重启', '#重启foo', '#重启不知道', '#重启更新', '#重启foo bar']) assert.equal(matches(restart, msg), false, msg)
  assert.equal(matches(recall, '#撤回'), true)
  assert.equal(matches(recall, '撤回'), false)
})

test('unknown restart target returns usage without touching process manager', async () => {
  const replies = []
  const restart = new Restart({
    msg: '#重启 foo',
    reply: async (msg) => { replies.push(msg) },
  })
  assert.equal(await restart.restart(), true)
  assert.match(replies[0], /用法：#重启/)
})

test('restart all stores restart notice and launches detached CLI', async () => {
  const { util } = await import('migao/core')
  const originalCmdStart = util.cmdStart
  const calls = []
  const stored = []
  const previousBot = globalThis.Bot
  util.cmdStart = (cmd, args, opts) => {
    calls.push({ cmd, args, opts })
    return { on() {}, unref() {} }
  }
  globalThis.Bot = {
    storage: {
      framework: () => ({
        set: async (key, value, opts) => { stored.push({ key, value, opts }) },
        delete: async () => {},
      }),
      ttl: { restart_notice_ttl: 60000, lifecycle_state_ttl: 60000 },
    },
    getTimeDiff: () => '0秒',
  }
  try {
    const replies = []
    const restart = new Restart({ msg: '#重启 all', self_id: 'bot', user_id: 'u', group_id: 'g', reply: async (msg) => { replies.push(msg) } })
    assert.equal(await restart.restart(), true)
    assert.ok(replies.some(msg => String(msg).includes('开始重启全部进程')))
    assert.equal(stored.length, 1)
    assert.ok(calls.some(call => call.args.includes('rs') && call.args.includes('--all') && call.opts?.stdio === 'ignore'))
  } finally {
    util.cmdStart = originalCmdStart
    globalThis.Bot = previousBot
  }
})

test('slash to hash conversion is a core option and defaults on', async () => {
  const { cfg } = await import('migao/core')
  const { PluginsLoader } = await import('../../../lib/core/loader.js')
  const loader = new PluginsLoader()
  const previous = cfg.bot.slash_to_hash
  try {
    cfg.bot.slash_to_hash = true
    assert.equal(loader.dealText('/帮助'), '#帮助')
    assert.equal(loader.dealText(' / 帮助'), '#帮助')
    assert.equal(loader.dealText('＃帮助'), '#帮助')
    cfg.bot.slash_to_hash = false
    assert.equal(loader.dealText('/帮助'), '/帮助')
  } finally {
    cfg.bot.slash_to_hash = previous
  }
})
