import { runtimePaths } from '../../src/bootstrap/paths.js'
import levelStorage from '../storage/level.js'
/**
 * 工具层（兼容云崽 util / Bot.* 工具方法面）
 * Bot 的 Proxy 会将未命中的属性回落到这里，故这些方法同时是 Bot.fsStat / Bot.String 等的实现。
 */
import fs from 'node:fs/promises'
import timers from 'node:timers/promises'
import path from 'node:path'
import nodeUtil from 'node:util'
import { exec, execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { fileTypeFromBuffer } from 'file-type'
import { ulid } from 'ulid'
import cfg from './config/index.js'
import { effectiveChannelLevel, isBadgeLogStyle, logger, logEnabled, writeLog } from './log.js'

class Util {
  /** 最近发言过的 user_id → 昵称缓存（徽章日志里用于 @ 显示名字） */
  userNameCache = new Map<string, string>()

  /** 日志显示 ID：去掉机器人 scoped 前缀，普通 QQ/群号保持完整，长标识显示首尾 */
  shortId(id: any, selfId?: any) {
    let s = String(id ?? '')
    if (!s) return ''
    const bot = selfId == null ? '' : String(selfId)
    const sep = bot && s.startsWith(bot) ? s.charAt(bot.length) : ''
    if (bot && [':', '♦', '/'].includes(sep)) s = s.slice(bot.length + 1)
    else if (s.includes('♦')) s = s.split('♦').pop()!
    else if (/^\d{5,12}[:/]/.test(s)) s = s.replace(/^\d{5,12}[:/]/, '')
    return s.length > 12 ? `${s.slice(0, 4)}..${s.slice(-4)}` : s
  }

  /** 截断文本（日志预览用） */
  truncate(str: any, length = 60) {
    let text = String(str ?? '')
    if (isBadgeLogStyle()) text = text.replace(/<faceType=\d+,faceId="[^"]*",ext="[^"]*">/g, '[表情]')
    text = text.replace(/\s+/g, ' ').trim()
    return text.length > length ? `${text.slice(0, length)}…(${text.length}字)` : text
  }

  /** 记录 user_id → 昵称（上限 2000 条） */
  rememberUserName(userId: any, name: any) {
    if (!userId || !name) return
    const key = String(userId)
    if (this.userNameCache.size >= 2000 && !this.userNameCache.has(key)) {
      const first = this.userNameCache.keys().next().value
      if (first !== undefined) this.userNameCache.delete(first)
    }
    this.userNameCache.set(key, String(name))
  }

  /** 查找用户显示名：优先消息段自带，其次群成员/好友缓存，最后最近发言缓存 */
  resolveUserName(qq: any, e?: any) {
    if (!qq) return ''
    const key = String(qq)
    const gml = e?.bot?.gml?.get?.(e.group_id)
    const member = gml?.get?.(qq) ?? gml?.get?.(key)
    if (member?.card || member?.nickname) return String(member.card || member.nickname)
    const friend = e?.bot?.fl?.get?.(qq) ?? e?.bot?.fl?.get?.(key)
    if (friend?.card || friend?.nickname) return String(friend.card || friend.nickname)
    return this.userNameCache.get(key) || ''
  }

  /** 格式化单个 at 消息段（徽章日志用） */
  formatAt(item: any, e?: any) {
    if (e?.self_id !== undefined && item?.qq == e.self_id) return '@Bot'
    const label =
      String(item?.text || item?.name || '')
        .replace(/^@+/, '')
        .trim() || this.resolveUserName(item?.qq, e)
    return `@${label || this.shortId(item?.qq, e?.self_id)}`
  }

  /** 提取消息中的非自身 @ 列表；@机器人本身由场景标签统一展示，避免日志正文重复。 */
  extractAts(e: any) {
    if (!Array.isArray(e?.message)) return []
    const ats: string[] = []
    for (const item of e.message) {
      if (item?.type !== 'at') continue
      if (e?.self_id !== undefined && item?.qq == e.self_id) continue
      ats.push(this.formatAt(item, e))
    }
    return ats
  }

  /** 提取消息中的附件标签（用于文字+图片/语音/文件混排时的日志预览） */
  extractMediaTags(e: any) {
    if (!Array.isArray(e?.message)) return []
    const tags: string[] = []
    let imageCount = 0
    for (const item of e.message) {
      if (!item || typeof item !== 'object') continue
      switch (item.type) {
        case 'image':
          imageCount++
          break
        case 'record':
          tags.push('[语音]')
          break
        case 'video':
          tags.push('[视频]')
          break
        case 'file':
          tags.push(`[文件${item.name ? `:${item.name}` : ''}]`)
          break
        case 'node':
          tags.push(`[转发:${Array.isArray(item.data) ? item.data.length : 1}]`)
          break
      }
    }
    if (imageCount === 1) tags.unshift('[图片]')
    else if (imageCount > 1) tags.unshift(`[图片×${imageCount}]`)
    return tags
  }

  /** 判断消息是否包含引用回复 */
  hasReply(e: any) {
    return Boolean(e?.reply_id || (Array.isArray(e?.message) && e.message.some((m: any) => m?.type === 'reply')))
  }

  /** 描述消息内容（日志用），输出如 `"你好" + @10001 + 图片(11.5KB)` */
  describeMsg(msg: any, e?: any): string {
    if (isBadgeLogStyle()) return this.describeMsgBadge(msg, e)
    if (msg === undefined || msg === null) return '(空)'
    const items = Array.isArray(msg) ? msg : [msg]
    const parts: string[] = []
    for (const item of items) {
      if (typeof item !== 'object' || item === null) {
        parts.push(`"${this.truncate(item)}"`)
        continue
      }
      switch (item.type) {
        case 'text':
          parts.push(`"${this.truncate(item.text)}"`)
          break
        case 'image': {
          const size = Buffer.isBuffer(item.file) ? ` ${(item.file.length / 1024).toFixed(1)}KB` : ''
          parts.push(`图片${size}`)
          break
        }
        case 'record':
          parts.push('语音')
          break
        case 'video':
          parts.push('视频')
          break
        case 'file':
          parts.push(`文件(${item.name || '未命名'})`)
          break
        case 'at':
          parts.push(`@${item.qq}`)
          break
        case 'reply':
          parts.push('引用')
          break
        case 'face':
          parts.push(`表情(${item.id})`)
          break
        case 'node':
          parts.push(`转发(${Array.isArray(item.data) ? item.data.length : 1}节点)`)
          break
        case 'button':
          parts.push('按钮')
          break
        case 'markdown':
          parts.push('markdown')
          break
        case 'raw':
          parts.push('raw')
          break
        default:
          parts.push(item.type ? `${item.type}` : '未知段')
      }
    }
    return parts.join(' + ') || '(空)'
  }

  /** 徽章风格的 describeMsg：@ 解析昵称、图片显示 MB、空文本段跳过 */
  describeMsgBadge(msg: any, e?: any): string {
    if (msg === undefined || msg === null) return '(空)'
    const items = Array.isArray(msg) ? msg : [msg]
    const parts: string[] = []
    for (const item of items) {
      if (typeof item !== 'object' || item === null) {
        parts.push(`"${this.truncate(item)}"`)
        continue
      }
      switch (item.type) {
        case 'text': {
          const t = this.truncate(item.text)
          if (t) parts.push(`"${t}"`)
          break
        }
        case 'image': {
          let size = ''
          if (Buffer.isBuffer(item.file)) {
            const kb = item.file.length / 1024
            size = kb >= 1024 ? ` ${(kb / 1024).toFixed(2)}MB` : ` ${kb.toFixed(1)}KB`
          }
          parts.push(`图片${size}`)
          break
        }
        case 'record':
          parts.push('语音')
          break
        case 'video':
          parts.push('视频')
          break
        case 'file':
          parts.push(`文件(${item.name || '未命名'})`)
          break
        case 'at':
          parts.push(this.formatAt(item, e))
          break
        case 'reply':
          parts.push('引用')
          break
        case 'face':
          parts.push(`表情(${item.id})`)
          break
        case 'node':
          parts.push(`转发(${Array.isArray(item.data) ? item.data.length : 1}节点)`)
          break
        case 'button':
          parts.push('按钮')
          break
        case 'markdown':
          parts.push('markdown')
          break
        case 'raw':
          parts.push('raw')
          break
        default:
          parts.push(item.type ? `${item.type}` : '未知段')
      }
    }
    return parts.join(' + ') || '(空)'
  }

  /** 场景标签：主人、群主、管理员分别着色，其余标签保持普通提示色。 */
  private sceneTags(
    e: any,
    colored: boolean,
    palette: { owner: (s: string) => string; admin: (s: string) => string; master: (s: string) => string; extra: (s: string) => string },
  ): string[] {
    const paint = (fn: (s: string) => string, text: string) => (colored ? fn(text) : text)
    const tags: string[] = []
    if (e.sender?.role === 'owner') tags.push(paint(palette.owner, '群主'))
    else if (e.sender?.role === 'admin') tags.push(paint(palette.admin, '管理员'))
    if (e.isMaster) tags.push(paint(palette.master, '主人'))
    if (e.atBot) tags.push(paint(palette.extra, '@Bot'))
    if (e.hasAlias) tags.push(paint(palette.extra, '别名'))
    if (e.isPrivate) tags.push(paint(palette.extra, '私聊'))
    return tags
  }

  /** 日志归属标签：适配器 + 账号，例如 [ICQQ 3911591474] / [QBot 4015469418] */
  formatOrigin(adapter: any, account: any, colored = false) {
    let name = String(adapter ?? '').trim()
    if (/^(?:qq|icqq)$/i.test(name)) name = 'ICQQ'
    else if (/^qqbot$/i.test(name)) name = 'QBot'
    let id = account == null || account === '' ? '' : String(account)
    if (name && id && name === id) id = ''
    if (!name && !id) return ''
    if (!colored) return `[${[name, id].filter(Boolean).join(' ')}]`
    const adapterColor = name === 'ICQQ'
      ? logger.cyanBright
      : name === 'QBot'
        ? logger.magentaBright
        : logger.gray
    const open = logger.gray('[')
    const close = logger.gray(']')
    return `${open}${name ? adapterColor(name) : ''}${name && id ? logger.gray(' ') : ''}${id ? logger.gray(id) : ''}${close}`
  }

  /** 原生适配器日志的账号标签：来源列已经显示适配器时只补账号。 */
  formatAccount(account: any, adapter: any, colored = false) {
    const id = account == null || account === '' ? '' : String(account)
    if (!id) return ''
    if (!colored) return `[${id}]`
    const name = String(adapter ?? '').trim()
    const color = /^(?:qq|icqq)$/i.test(name)
      ? logger.cyanBright
      : /^qqbot$/i.test(name)
        ? logger.magentaBright
        : logger.gray
    return `${logger.gray('[')}${color(id)}${logger.gray(']')}`
  }

  /** 从事件读取适配器和账号，生成统一的日志归属标签。 */
  describeOrigin(e: any, colored = false) {
    if (!e) return ''
    const adapter = e.adapter_name || e.bot?.adapter?.name || e.account?.source || e.adapter_id || e.bot?.adapter?.id
    const account = e.self_id ?? e.account?.id ?? e.bot?.uin
    return this.formatOrigin(adapter, account, colored)
  }

  /** 事件场景描述（日志用），如 `群 测试群(888777666) · 测试用户(10001) · 主人` */
  describeScene(e: any, colored = false): string {
    if (isBadgeLogStyle()) return this.describeSceneBadge(e, colored)
    const paint = (fn: (s: string) => string, text: any) => (colored ? fn(String(text)) : String(text))
    const scene: string[] = []

    if (e.isGroup || e.group_id) {
      const gid = this.shortId(e.group_id, e.self_id)
      const uid = this.shortId(e.user_id, e.self_id)
      scene.push(`群 ${paint(logger.cyan, e.group_name || '')}(${paint(logger.cyan, gid)})`)
      const who = e.sender?.card || e.sender?.nickname
      if (who) scene.push(`${paint(logger.magenta, who)}(${paint(logger.magenta, uid)})`)
      else if (e.user_id) scene.push(paint(logger.magenta, uid))
    } else if (e.user_id) {
      const who = e.sender?.nickname || e.sender?.card || ''
      const uid = this.shortId(e.user_id, e.self_id)
      scene.push(`好友 ${paint(logger.magenta, who)}(${paint(logger.magenta, uid)})`)
    } else if (e.notice_type || e.request_type) {
      scene.push(paint(logger.cyan, `${e.post_type}.${e.notice_type || e.request_type}`))
    }

    const tags = this.sceneTags(e, colored, { owner: logger.yellow, admin: logger.green, master: logger.red, extra: logger.yellow })
    if (tags.length) scene.push(tags.join('/'))
    return scene.join(' · ') || String(e.self_id ?? '')
  }

  /** 徽章风格的场景描述：缩略长 ID、标签方括号、收紧分隔符 */
  describeSceneBadge(e: any, colored = false): string {
    const paint = (fn: (s: string) => string, text: any) => (colored ? fn(String(text)) : String(text))
    const dim = (text: any) => paint(logger.gray, text)
    const scene: string[] = []

    if (e.isGroup || e.group_id) {
      const gid = this.shortId(e.group_id, e.self_id)
      const gname = e.group_name ? `${paint(logger.cyan, e.group_name)}` : ''
      scene.push(`${dim('群')}${gname ? ` ${gname}` : ''}${dim(`(${gid})`)}`)
      const who = e.sender?.card || e.sender?.nickname
      if (who && e.user_id) this.rememberUserName(e.user_id, who)
      const uid = this.shortId(e.user_id, e.self_id)
      if (who) scene.push(`${paint(logger.magentaBright, who)}${dim(`(${uid})`)}`)
      else if (e.user_id) scene.push(paint(logger.magentaBright, uid))
    } else if (e.user_id) {
      const who = e.sender?.nickname || e.sender?.card || ''
      if (who && e.user_id) this.rememberUserName(e.user_id, who)
      const uid = this.shortId(e.user_id, e.self_id)
      scene.push(`${dim('私')}${who ? ` ${paint(logger.magentaBright, who)}` : ''}${dim(`(${uid})`)}`)
    } else if (e.notice_type || e.request_type) {
      scene.push(paint(logger.cyan, `${e.post_type}.${e.notice_type || e.request_type}`))
    }

    const tags = this.sceneTags(e, colored, { owner: logger.yellowBright, admin: logger.greenBright, master: logger.redBright, extra: logger.yellowBright })
    if (tags.length) scene.push(`${dim('[')}${tags.join(dim('/'))}${dim(']')}`)
    return scene.join(' ') || String(e.self_id ?? '')
  }

  /** 耗时着色：<300ms 绿、<1s 黄、再慢红 */
  colorCost(ms: number, colored = true) {
    const text = `${ms}ms`
    if (!colored) return text
    if (ms < 300) return logger.green(text)
    if (ms < 1000) return logger.yellow(text)
    return logger.red(text)
  }

  /** 日志中标记的消息来源（分发时写入，回复时读取） */
  markPlugin(e: any, name: string, key: string) {
    e.logPlugin = name
    e.logPluginKey = key
  }

  makeLogID(id: any) {
    if (!id) return cfg.bot?.log_align || 'MiGao'
    if (!cfg.bot?.log_align) return id
    if (typeof id !== 'string') id = this.String(id)
    const width = (s: string) => {
      let w = 0
      for (const ch of s) w += ch.charCodeAt(0) > 0x7f ? 2 : 1
      return w
    }
    const target = width(cfg.bot.log_align)
    const length = (target - width(id)) / 2
    if (length > 0) id = `${' '.repeat(Math.ceil(length))}${id}${' '.repeat(Math.floor(length))}`
    else if (length < 0) id = `${id.slice(0, Math.max(1, target - 1))}.`
    return id
  }

  isLogLevelEnabled(level: string, id?: any, channel?: string) {
    return logEnabled(level, id, channel)
  }

  effectiveLogLevel(channel?: string, id?: any) {
    return effectiveChannelLevel(channel, id)
  }

  makeLog(level: string, msg: any, id?: any, force?: boolean, channel?: string) {
    if (!this.isLogLevelEnabled(level, id, channel)) return
    const list: any[] = []
    for (const i of Array.isArray(msg) ? msg : [msg]) list.push(this.Loging(i))
    writeLog(level, id === false ? false : id, list, !!force, channel)
  }

  makeError(msg: string, ...obj: any[]) {
    return Object.assign(Error(msg), ...obj)
  }

  /**
   * 堆栈里第一处「业务代码」位置：优先 plugins/ 下的帧，找不到就退回第一处非内核帧
   * （node: 内部 / node_modules / lib/core 都不算），用于把报错落到具体文件行
   */
  errorFrame(error: any, keyword = 'plugins/'): string {
    const stack = String(error?.stack || '')
    const root = `${process.cwd().replace(/\\/g, '/')}/`
    const frames: string[] = []
    for (const line of stack.split('\n')) {
      /**
       * 模块 URL 上可能带查询串（插件热重载会给 plugins/ 下的模块加 `?migao_reload=N`），
       * 所以 `.js` 与 `:行:列` 之间要允许一段 `?xxx`；不给这个口子整条帧都匹配不上，
       * 报错里就只剩原因、没有位置了。
       */
      const m = line.match(/\(?((?:file:\/\/)?[^()\s]+?\.(?:js|mjs|cjs|ts))(?:\?[^()\s]*)?:(\d+):(\d+)\)?/)
      if (!m) continue
      /** Node 的堆栈会把中文/空格路径 percent-encode，先还原再展示 */
      let file = m[1].replace(/^file:\/\//, '')
      try {
        file = decodeURIComponent(file)
      } catch {
        /* 非法转义序列：保持原样 */
      }
      frames.push(`${file.replace(/\\/g, '/').replace(/^\/([A-Za-z]:)/, '$1')}:${m[2]}:${m[3]}`)
    }
    const pick =
      frames.find(f => f.includes(keyword)) ||
      frames.find(f => !/^node:|node_modules\/|\/lib\/core\//.test(f))
    return pick ? pick.replace(root, '') : ''
  }

  /** 统一的插件报错格式：一行原因 + 插件内出错位置 + 可选提示（完整堆栈由调用方按 debug 输出） */
  describeError(error: any, title: string, hint = ''): string {
    let text = `${title} · ${logger.red(String(error?.message || error))}`
    const frame = this.errorFrame(error)
    if (frame) text += `\n        ${logger.gray(frame)}`
    if (hint) text += `\n        ${logger.gray(hint)}`
    return text
  }

  async fsStat(file: string, opts?: any) {
    try {
      return await fs.stat(file, opts)
    } catch (err) {
      this.makeLog('trace', ['获取', file, '状态错误', err])
      return false
    }
  }

  async mkdir(dir: string, opts?: any) {
    try {
      await fs.mkdir(dir, { recursive: true, ...opts })
      return true
    } catch (err) {
      this.makeLog('error', ['创建', dir, '错误', err])
      return false
    }
  }

  async rm(file: string, opts?: any) {
    try {
      await fs.rm(file, { force: true, recursive: true, ...opts })
      return true
    } catch (err) {
      this.makeLog('error', ['删除', file, '错误', err])
      return false
    }
  }

  async glob(pattern: string, opts: any = {}) {
    if (!opts.force && (await this.fsStat(pattern))) return [pattern]
    if (!(fs as any).glob) return []
    const array: string[] = []
    try {
      for await (const i of (fs as any).glob(pattern, opts)) array.push(i)
    } catch (err) {
      this.makeLog('error', ['匹配', pattern, '错误', err])
    }
    return array
  }

  async download(url: string, file?: string, opts?: any) {
    let buffer: any
    let target = file
    if (!target || ((await this.fsStat(target)) as any)?.isDirectory?.()) {
      const type = await this.fileType({ file: url }, opts)
      target = target ? path.join(target, type.name) : type.name
      buffer = type.buffer
    } else {
      await this.mkdir(path.dirname(target))
      buffer = await this.Buffer(url, opts)
    }
    await fs.writeFile(target as string, buffer)
    return { url, file: target, buffer }
  }

  get mapHandles() { return levelStorage.mapHandles }
  getMap(dir: string) { return levelStorage.getMap(dir) }
  importMap(dir: string, map: Map<any, any>) { return levelStorage.importMap(dir, map) }
  makeMap(parent: any, key: string, map: Map<any, any>) { return levelStorage.makeMap(parent, key, map) }
  setMap(map: any, set: any, key: string, value: any) { return levelStorage.setMap(map, set, key, value) }
  delMap(map: any, del: any, key: string) { return levelStorage.delMap(map, del, key) }

  StringOrNull(data: any) {
    if (typeof data === 'object' && typeof data.toString !== 'function') return '[object null]'
    return String(data)
  }

  StringOrBuffer(data: any, base64?: boolean) {
    const string = String(data)
    return string.includes('\ufffd') || string.includes('\u0000')
      ? base64
        ? `base64://${Buffer.from(data).toString('base64')}`
        : data
      : string
  }

  getCircularReplacer() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const _this_ = this
    const ancestors: any[] = []
    return function (this: any, _key: string, value: any) {
      switch (typeof value) {
        case 'function':
        case 'bigint':
          return String(value)
        case 'object':
          if (value === null) return null
          if (value instanceof Map || value instanceof Set) return Array.from(value)
          if (value instanceof Error) return value.stack
          if (value.type === 'Buffer' && Array.isArray(value.data))
            try {
              return _this_.StringOrBuffer(Buffer.from(value), true)
            } catch {}
          break
        default:
          return value
      }
      while (ancestors.length > 0 && ancestors.at(-1) !== this) ancestors.pop()
      if (ancestors.includes(value)) return `[Circular ${_this_.StringOrNull(value)}]`
      ancestors.push(value)
      return value
    }
  }

  String(data: any, opts?: any) {
    switch (typeof data) {
      case 'string':
        return data
      case 'function':
        return String(data)
      case 'object':
        if (data instanceof Error) return data.stack
        if (Buffer.isBuffer(data)) return this.StringOrBuffer(data, true)
        if (data instanceof URL) return String(data)
    }

    try {
      return JSON.stringify(data, this.getCircularReplacer(), opts) || this.StringOrNull(data)
    } catch {
      return this.StringOrNull(data)
    }
  }

  Loging(data: any, opts: any = cfg.bot?.log_object) {
    if (typeof data === 'string') {
      /* 保持原样 */
    } else if (data instanceof Error) {
      /** 错误对象不截断，保证调用栈完整 */
      data = nodeUtil.inspect(data, {
        depth: 10,
        colors: true,
        showHidden: true,
        breakLength: 120,
        maxArrayLength: 100,
        maxStringLength: Infinity,
      })
    } else if (!opts) data = this.StringOrNull(data)
    else
      data = nodeUtil.inspect(data, {
        depth: 10,
        colors: true,
        showHidden: true,
        showProxy: true,
        getters: true,
        breakLength: 100,
        maxArrayLength: 100,
        maxStringLength: 1000,
        ...opts,
      })

    const length = opts?.length || cfg.bot?.log_length || 10000
    if (data.length > length)
      data = `${data.slice(0, length)}${logger.gray(`... ${data.length - length} more characters`)}`
    return data
  }

  /** 统一取 Buffer / base64:// / http(s) / file:// / 本地路径 */
  async Buffer(data: any, opts: any = {}): Promise<any> {
    if (!Buffer.isBuffer(data)) {
      data = this.String(data)
      if (data.startsWith('base64://')) {
        data = Buffer.from(data.replace('base64://', ''), 'base64')
      } else if (data.match(/^https?:\/\//)) {
        if (opts.http) return data
        data = Buffer.from(await (await fetch(data, opts)).arrayBuffer())
      } else {
        const file = data.replace(/^file:\/\//, '')
        if (await this.fsStat(file)) {
          if (opts.file) return `file://${path.resolve(file)}`
          const buffer = await fs.readFile(file)
          if (typeof opts.size === 'number' && buffer.length > opts.size) return `file://${path.resolve(file)}`
          return buffer
        }
      }
    }

    if (typeof opts.size === 'number' && data.length > opts.size) {
      const file = path.join(runtimePaths().temp, ulid())
      await this.mkdir(runtimePaths().temp)
      await fs.writeFile(file, data)
      setTimeout(this.rm.bind(this, file, {}), 60000)
      data = `file://${path.resolve(file)}`
    }
    return data
  }

  async fileType(data: any, opts: any = {}) {
    const file: any = { name: data.name }
    try {
      if (Buffer.isBuffer(data.file)) {
        file.url = data.name || 'Buffer'
        file.buffer = data.file
      } else {
        file.url = this.String(data.file).replace(/^base64:\/\/.*/, 'base64://...')
        file.buffer = await this.Buffer(data.file, { ...opts, size: undefined })
      }
      if (Buffer.isBuffer(file.buffer)) {
        file.type = (await fileTypeFromBuffer(file.buffer)) || {}
        file.md5 = createHash('md5').update(file.buffer).digest('hex')
        file.name ??= `${Date.now().toString(36)}.${file.md5.slice(0, 8)}.${file.type.ext}`
        if (typeof opts.size === 'number' && file.buffer.length > opts.size)
          file.buffer = await this.Buffer(data.file, opts)
      }
    } catch (err) {
      this.makeLog('error', ['文件类型检测错误', file, err])
    }
    file.name ??= `${Date.now().toString(36)}-${path.basename(file.url)}`
    return file
  }

  /**
   * 重启 / 停止命令会被 pm2 的 TreeKill 连带收掉：子进程以 SIGINT 结束，
   * 但 pm2 守护进程早已收到指令，属于预期结果，不能当失败报。
   */
  isExpectedSignal(error: any, opts: any = {}) {
    return !!opts.expectSignal && (error?.signal === 'SIGINT' || error?.signal === 'SIGTERM')
  }

  async exec(cmd: string | string[], opts: any = {}) {
    const { promise, resolve } = Promise.withResolvers<any>()
    const raw = this.String(cmd)
    /** 命令可能很长（如 base64 编码的脚本），日志里截断显示 */
    const name = logger.cyan(raw.length > 160 ? `${raw.slice(0, 160)}…（共 ${raw.length} 字）` : raw)
    this.makeLog(opts.quiet ? 'debug' : 'mark', name, 'Command')
    opts.encoding ??= 'buffer'
    const start_time = Date.now()
    const callback = (error: any, stdout: any, stderr: any) => {
      const raw = { stdout, stderr }
      stdout = String(stdout).trim()
      stderr = String(stderr).trim()
      resolve({ error, stdout, stderr, raw })
      const signalled = this.isExpectedSignal(error, opts)
      const level = opts.quiet || signalled ? 'debug' : 'mark'
      this.makeLog(
        level,
        `${name} ${logger.green(`[完成${this.getTimeDiff(start_time)}]`)} ${stdout ? `\n${stdout}` : ''}${stderr ? logger.red(`\n${stderr}`) : ''}`,
        'Command',
      )
      if (error) this.makeLog(opts.quiet || signalled ? 'debug' : 'error', error, 'Command')
    }
    if (Array.isArray(cmd)) execFile(cmd.shift() as string, cmd, opts, callback)
    else exec(cmd, opts, callback)
    return promise
  }

  async cmdPath(cmd: string, opts: any = {}) {
    const ret = await this.exec(`${process.platform === 'win32' ? 'where' : 'command -v'} "${cmd}"`, {
      quiet: true,
      ...opts,
    })
    return ret.error ? false : ret.stdout
  }

  cmdStart(cmd: string, args: string[] = [], opts: any = {}) {
    if (process.platform === 'win32') {
      args = ['/c', 'start', '', cmd, ...args]
      cmd = 'cmd'
    }
    this.makeLog(opts.quiet ? 'debug' : 'mark', [logger.cyan(cmd), logger.green(args.join(' '))], 'CMDStart')
    return spawn(cmd, args, { stdio: 'inherit', detached: true, ...opts })
  }

  /** 在同一终端内启动进程（重启用，不开新窗口） */
  cmdInherit(cmd: string, args: string[] = [], opts: any = {}) {
    this.makeLog('debug', [logger.cyan(cmd), logger.green(args.join(' '))], 'CMDInherit')
    return spawn(cmd, args, { stdio: 'inherit', detached: false, ...opts })
  }

  getTimeDiff(time1: number = (globalThis as any).Bot?.stat?.start_time * 1000, time2 = Date.now()) {
    let time = time2 - (time1 || Date.now())
    const ms = time % 1000
    time = Math.floor(time / 1000)
    const sec = time % 60
    time = Math.floor(time / 60)
    const min = time % 60
    time = Math.floor(time / 60)
    const hour = time % 24
    time = Math.floor(time / 24)

    let ret = ''
    if (time) ret += `${time}天`
    if (hour) ret += `${hour}时`
    if (min) ret += `${min}分`
    if (sec) ret += `${sec}秒`
    if (ms) ret += ms
    return ret || '0秒'
  }

  promiseEvent(event: any, resolve: string, reject?: string, timeout?: number) {
    const listener = Promise.withResolvers<any>() as any
    event.once(resolve, listener.resolve)
    if (reject) event.once(reject, listener.reject)
    if (timeout)
      listener.timeout = setTimeout(
        () => listener.reject(Object.assign(Error('等待事件超时'), { event, resolve, reject, timeout })),
        timeout,
      )
    return listener.promise.finally(() => {
      event.off(resolve, listener.resolve)
      if (reject) event.off(reject, listener.reject)
      if (timeout) clearTimeout(listener.timeout)
    })
  }

  sleepTimeout = Symbol('timeout')
  sleep(time?: number, promise?: Promise<any>): any {
    if (promise) {
      // 导入提前结束（包括失败）时立即释放超时句柄。
      let timer: NodeJS.Timeout
      const timeout = new Promise<symbol>(resolve => {
        timer = setTimeout(resolve, time ?? 0, this.sleepTimeout)
      })
      return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
    }
    return timers.setTimeout(time ?? 0, this.sleepTimeout)
  }

  debounceTime = Symbol('debounceTime')
  debounce(func: (...args: any[]) => any, time = 5000) {
    const debounceTime = this.debounceTime
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: { promise: Promise<any>; resolve: (v: any) => void; reject: (e: any) => void } | undefined
    let args: any[] = [], receiver: any
    let running: Promise<any> = Promise.resolve()
    const flush = () => {
      if (!pending) return running
      clearTimeout(timer)
      const batch = pending, callArgs = args, self = receiver
      pending = undefined
      const work = running.catch(() => {}).then(() => func.apply(self, callArgs))
      running = work
      void work.then(batch.resolve, batch.reject)
      return batch.promise
    }
    function ret(this: any, ...next: any[]) {
      args = next; receiver = this
      if (!pending) {
        let resolve!: (v: any) => void, reject!: (e: any) => void
        const promise = new Promise<any>((a, b) => { resolve = a; reject = b })
        pending = { promise, resolve, reject }
      }
      clearTimeout(timer)
      timer = setTimeout(() => { void flush().catch(() => {}) }, this?.[debounceTime] ?? time)
      return pending.promise
    }
    ret.flush = flush
    ret.cancel = () => {
      clearTimeout(timer)
      pending?.resolve(undefined)
      pending = undefined
    }
    return ret
  }
}

export default new Util()
