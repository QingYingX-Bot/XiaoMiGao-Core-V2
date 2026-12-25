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
          `欢迎使用【MiGao v${cfg.package.version}】\n【#帮助】查看指令说明\n【#状态】查看运行状态\n【#日志】查看运行日志\n【#重启】重新启动\n【#更新】拉取 Git 更新\n【#全部更新】更新全部插件\n【#更新日志】查看更新日志\n【#设置主人】设置主人账号\n【#安装插件】查看可安装插件`,
        )
  }
}
