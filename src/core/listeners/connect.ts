import EventListener from '../events.js'
import cfg from '../config/index.js'

const Bot: any = (globalThis as any).Bot

export default class connectEvent extends EventListener {
  constructor() {
    super({ event: 'connect' })
  }

  async execute(e: any) {
    if (!Bot.uin.includes(e.self_id)) Bot.uin.push(e.self_id)

    if (!cfg.bot.online_msg_exp) return
    // 同一账号在 online_msg_exp 分钟内只发送一次登录提示
    if (e.self_id === 'stdin' || !(cfg.master[e.self_id]?.length)) return
    if (!await Bot.storage.loginNotice(e.self_id,cfg.bot.online_msg_exp * 60)) return

    for (const i of cfg.master[e.self_id] || [])
      await e.bot
        .pickFriend(i)
        .sendMsg(
          `MiGao v${cfg.package.version} 已上线\n发送 #帮助 查看全部命令\n常用：#状态 · #水群统计 · #诊断 · #日志 · #更新`,
        )
  }
}
