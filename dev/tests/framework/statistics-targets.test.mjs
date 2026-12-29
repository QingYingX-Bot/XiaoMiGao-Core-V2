import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { settings, Statistics } from '../../../lib/statistics/service.js'
import { meta, messageEvent } from '../fixtures/statistics-events.mjs'
import MessageStats from '../../../plugins/system/message-stats.js'
import CommandStats from '../../../plugins/system/command-stats.js'

test('four query targets use real scoped data, trusted mappings and never substitute the caller', async t => {
  const root = mkdtempSync(join(tmpdir(), 'migao-targets-'))
  const paths = { config: root, pending: join(root,'pending') }
  const cfg = settings(paths)
  cfg.ranking.format = 'text'
  cfg.media.mode = 'metadata'
  const stats = new Statistics(paths, null, cfg)
  const old = globalThis.Bot
  t.after(async () => {
    globalThis.Bot = old
    await stats.close()
    rmSync(root, { recursive:true, force:true })
  })
  await stats.start()
  globalThis.Bot = {
    statistics: stats,
    bots: {
      '456': { nickname: '小米糕', adapter: { name: 'QQBot' } },
      '789012': { nickname: '备用米糕', adapter: { name: 'QQBot' } },
    },
  }
  for (const [token,user,group,bot] of [
    ['#本人','me','g','456'], ['#其他','openid','g','456'], ['#别群','openid','else','456'],
    ['#私人','openid','','456'], ['#离线','offline','g','789012'],
  ]) {
    const row = await stats.capture({...meta, app:bot, bot}, messageEvent(token, {
      user, content:token, scene:group ? 'group':'private', conversation:group || user, conversationName:group,
    }))
    await stats.process({ id:row.id, result:'handled', commandText:token, plugin:'fixture' })
  }
  const e = {self_id:'456', group_id:'g', user_id:'me', resolveStatisticsId:id => ({'123':'openid','321':'else'})[id] || id}
  const show = (msg, extra = {}) => {
    const p = msg.startsWith('命令') ? new CommandStats() : new MessageStats()
    p.e = { ...e, msg:'#'+msg, ...extra }
    p.reply = text => text
    p.render = async () => false
    return p.show(p.e)
  }
  assert.match(await show('水群统计 321'), /else统计/)
  assert.match(await show('水群统计', {group_id:null,isPrivate:true}), /全部群聊统计/)
  assert.match(await show('水群统计', {group_id:null,isPrivate:true}), /全部机器人/)
  assert.match(await show('水群查询 123'), /发言 2 条/)
  assert.match(await show('水群查询'), /发言 1 条/)
  assert.match(await show('命令统计'), /#本人/)
  assert.match(await show('命令统计'), /小米糕\(456\)/)
  for (const result of [await show('命令统计 123'), await show('命令统计 openid'), await show('命令统计',{message:[{type:'at',qq:'openid'}]})]) {
    assert.match(result, /#其他/)
    assert.doesNotMatch(result, /#本人|#别群|#私人|#离线/)
  }
  assert.match(await show('命令统计 123', {isPrivate:true,group_id:null}), /仅可在群内/)
  assert.match(await show('命令统计 123', {isMaster:true}), /#私人/)
  assert.match(await show('水群机器人'), /机器人统计 · 全部机器人/)
  assert.match(await show('水群机器人 789012', {isMaster:true}), /#离线/)
  assert.match(await show('水群机器人 收发 789012'), /机器人统计 · .*789012/)
  assert.match(await show('水群机器人', {message:[{type:'at', qq:'789012'}]}), /机器人统计 · .*789012/)
  const robotPlugin = new MessageStats()
  robotPlugin.e = { ...e, msg: '#机器人统计 789012', isMaster: true }
  robotPlugin.reply = text => text
  assert.match(await robotPlugin.robots(robotPlugin.e), /机器人统计 · .*789012/)
  assert.match(await robotPlugin.robots({ ...robotPlugin.e, msg: '#机器人统计 999' }), /未找到该机器人账号/)
  for (const cmd of ['水群统计','水群查询','命令统计','水群机器人'])
    assert.match(await show(cmd+' 999'), /未找到/)
})
