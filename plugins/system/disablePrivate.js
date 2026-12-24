import { MiGaoPlugin, cfg } from 'migao'

/**
 * 私聊禁用
 * config/permissions.yaml → disablePrivate: true 时，
 * 私聊仅放行 cookie / 抽卡链接 / 日志文件等（主人不受限）
 */
export class disPri extends MiGaoPlugin {
  constructor() {
    super({
      name: '禁止私聊',
      dsc: '对私聊禁用做处理当开启私聊禁用时只接收cookie以及抽卡链接',
      event: 'message.private',
      priority: -Infinity,
    })
  }

  async accept() {
    if (!cfg.other?.disablePrivate || this.e.isMaster) return

    /** 发送日志文件，xlsx，json */
    if (this.e.file) {
      if (!/(.*)\.txt|xlsx|json/gi.test(this.e.file?.name)) {
        await this.sendTips()
        return 'return'
      }
      return false
    }

    /** 绑定ck，抽卡链接 */
    let wordReg =
      /(.*)(ltoken|_MHYUUID|authkey=)(.*)|导出记录(json)*|(记录|安卓|苹果|ck|cookie|体力)帮助|^帮助$|^#*(删除|我的)ck$|^#(我的)?(uid|UID)[0-9]{0,2}$/g
    /** 自定义通行字符 */
    let disableAdopt = cfg.other?.disableAdopt
    if (!Array.isArray(disableAdopt)) disableAdopt = []
    disableAdopt = disableAdopt.filter(str => str != null && str !== '')
    const disableReg = `(.*)(${disableAdopt.join('|')})(.*)`
    if (this.e.raw_message) {
      if (
        !new RegExp(wordReg).test(this.e.raw_message) &&
        (disableAdopt.length === 0 || !new RegExp(disableReg).test(this.e.raw_message))
      ) {
        await this.sendTips()
        return 'return'
      }
    }
  }

  async sendTips() {
    if (this.e.user_id == this.e.self_id) return

    const cache = Bot.storage.plugin('disable-private')
    if (await cache.acquire(['cooldown',this.e.self_id,this.e.user_id],Bot.storage.ttl.private_cooldown_ttl))
      await this.e.reply(cfg.other.disableMsg)
  }
}

/** 私聊戳一戳同样提示 */
export class disFriPoke extends MiGaoPlugin {
  constructor() {
    super({
      name: '禁止私聊',
      dsc: '私聊禁用时戳一戳提示',
      event: 'notice.friend.poke',
      priority: -Infinity,
    })
  }

  async accept() {
    if (!cfg.other?.disablePrivate || this.e.isMaster) return
    this.e.reply(cfg.other.disableMsg)
    return 'return'
  }
}

export default disPri
