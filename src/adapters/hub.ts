import fs from 'node:fs/promises'
import path from 'node:path'
import { connectRpc, RpcConnection } from './ipc.js'
import { hostPaths } from './paths.js'
import { runtimePaths } from '../../src/bootstrap/paths.js'
import { replyLogs } from '../statistics/log-counts.js'
import segment from '../core/segment.js'

const ACCOUNT_SEP = ':'

function stripBotPrefix(value: any, selfId: any, separator: string) {
  const text = String(value ?? '')
  const prefix = `${selfId}${separator}`
  return text.startsWith(prefix) ? text.slice(prefix.length) : text
}

class VirtualIdentityStore {
  readonly map = new Map<string, any>()
  constructor(private bot: VirtualBot, private proxy: RemoteAdapterProxy) {}

  values() { return this.map.values() }
  get(key: string) { return this.map.get(String(key)) }
  has(key: string) { return this.map.has(String(key)) }
  keys() { return this.map.keys() }

  private apply(record: any) {
    if (!record || typeof record !== 'object') return
    if (record.kind === 'group-unbindable' && record.openid) {
      this.bot.unbindableGroups.add(String(record.openid))
      return
    }
    if (!['user', 'group'].includes(record.kind) || !record.openid || !record.number) return
    const kind = record.kind as 'user' | 'group'
    this.bot.identityByOpenid[kind].set(String(record.openid), String(record.number))
    this.bot.identityByNumber[kind].set(String(record.number), String(record.openid))
  }

  private remove(record: any) {
    if (!record || typeof record !== 'object') return
    if (record.kind === 'group-unbindable' && record.openid) {
      this.bot.unbindableGroups.delete(String(record.openid))
      return
    }
    if (!['user', 'group'].includes(record.kind)) return
    const kind = record.kind as 'user' | 'group'
    const openid = String(record.openid ?? '')
    const number = String(record.number ?? '')
    if (openid && this.bot.identityByOpenid[kind]?.get(openid) === number)
      this.bot.identityByOpenid[kind].delete(openid)
    if (number && this.bot.identityByNumber[kind]?.get(number) === openid)
      this.bot.identityByNumber[kind].delete(number)
  }

  load(entries: any[]) {
    this.map.clear()
    this.bot.identityByOpenid = { group: new Map(), user: new Map() }
    this.bot.identityByNumber = { group: new Map(), user: new Map() }
    this.bot.unbindableGroups = new Set()
    for (const record of Array.isArray(entries) ? entries : []) {
      if (!record || typeof record !== 'object') continue
      if (record.kind === 'group-unbindable' && record.openid) {
        this.map.set(`unbindable:${record.openid}`, record)
        this.apply(record)
        continue
      }
      if (!['user', 'group'].includes(record.kind) || !record.openid || !record.number) continue
      this.map.set(`${record.kind}:${record.openid}`, record)
      this.apply(record)
    }
  }

  async set(key: string, value: any) {
    this.map.set(String(key), value)
    this.apply(value)
    try {
      await this.proxy.hub.callCapability('qqbot', 'capability.identity.set', {
        accountId: this.bot.uin,
        key: String(key),
        value,
      })
    } catch (error) {
      this.map.delete(String(key))
      this.remove(value)
      throw error
    }
    return this
  }

  async delete(key: string) {
    const previous = this.map.get(String(key))
    this.map.delete(String(key))
    this.remove(previous)
    try {
      await this.proxy.hub.callCapability('qqbot', 'capability.identity.delete', {
        accountId: this.bot.uin,
        key: String(key),
      })
    } catch (error) {
      if (previous) {
        this.map.set(String(key), previous)
        this.apply(previous)
      }
      throw error
    }
    return true
  }
}

class VirtualMember {
  [key: string]: any
  constructor(
    private proxy: RemoteAdapterProxy,
    private accountId: string,
    private groupId: string,
    private userId: string,
    info: any = {},
    private eventRef?: string,
  ) {
    this.info = info || {}
  }
  get user_id() { return this.userId }
  get group_id() { return this.groupId }
  get nickname() { return this.info?.nickname || this.info?.card || '' }
  get card() { return this.info?.card || this.info?.nickname || '' }
  get name() { return this.card || this.nickname }
  get is_owner() { return this.info?.role === 'owner' || this.info?.is_owner === true }
  get is_admin() { return this.is_owner || this.info?.role === 'admin' || this.info?.is_admin === true }
  get role() { return this.info?.role }
  async renew() {
    const info = await this.proxy.hub.callAdapter(this.proxy.source, 'contact.info', {
      accountId: this.accountId,
      scene: 'group',
      target: this.groupId,
      userId: this.userId,
    })
    if (info) this.info = info
    return this.info
  }
  async sendMsg(message: any) {
    return this.proxy.hub.callAdapter(this.proxy.source, 'adapter.send', {
      accountId: this.accountId,
      scene: 'private',
      target: this.userId,
      message: normalizeMessage(message),
      eventRef: this.eventRef,
      meta: sendMeta('proactive'),
    })
  }
  async mute(seconds = 1800) {
    return this.proxy.hub.callAdapter(this.proxy.source, 'adapter.group.member', {
      action: 'mute', accountId: this.accountId, groupId: this.groupId, userId: this.userId, seconds,
    }).catch(() => false)
  }
  async kick(message?: string, block = false) {
    return this.proxy.hub.callAdapter(this.proxy.source, 'adapter.group.member', {
      action: 'kick', accountId: this.accountId, groupId: this.groupId, userId: this.userId, message, block,
    }).catch(() => false)
  }
}

class VirtualContact {
  [key: string]: any
  constructor(
    private proxy: RemoteAdapterProxy,
    private accountId: string,
    readonly scene: 'group' | 'private',
    private target: string,
    info: any = {},
    private eventRef?: string,
    private messageId?: string,
    private event?: any,
  ) {
    this.info = info || {}
  }
  get group_id() { return this.scene === 'group' ? this.target : undefined }
  get user_id() { return this.scene === 'private' ? this.target : undefined }
  get id() { return this.target }
  get name() { return this.info?.group_name || this.info?.nickname || this.info?.card || '' }
  get group_name() { return this.info?.group_name || '' }
  get nickname() { return this.info?.nickname || this.info?.card || '' }
  get card() { return this.info?.card || '' }
  get is_owner() {
    if (this.scene !== 'group') return false
    return this.info?.is_owner === true
      || (this.info?.owner_id != null && String(this.info.owner_id) === String(this.accountId))
  }

  /** 只有平台适配器确认支持群退出的场景才暴露该方法。 */
  get quit() {
    if (this.scene !== 'group') return undefined
    const caps = this.proxy.accounts.get(this.accountId)?.capabilities
    const supported = caps?.groupQuit ?? this.proxy.source === 'icqq'
    if (!supported) return undefined
    return () => this.proxy.hub.callAdapter(this.proxy.source, 'adapter.group', {
      action: 'quit', accountId: this.accountId, target: this.target,
    }).catch(() => false)
  }

  async sendMsg(message: any, ...args: any[]) {
    let msg = message
    if (args[0] === true && this.messageId) msg = [segment.reply(this.messageId), msg]
    const normalized = normalizeMessage(msg)
    const trace = replyLogs.getStore()
    const meta = sendMeta(
      this.eventRef ? 'reply' : 'proactive',
      trace?.plugin || this.event?.logPlugin,
      this.event?.logPluginKey,
    )
    const started = Date.now()
    try {
      return await this.proxy.hub.callAdapter(this.proxy.source, 'adapter.send', {
        accountId: this.accountId,
        scene: this.scene,
        target: this.target,
        message: normalized,
        eventRef: this.eventRef,
        meta,
      })
    } finally {
      if (trace) trace.adapterMs = (trace.adapterMs ?? 0) + (Date.now() - started)
    }
  }

  async sendFile(file: any, name?: string) {
    return this.sendMsg(segment.file(file, name))
  }

  async recallMsg(messageId: any) {
    return this.proxy.hub.callAdapter(this.proxy.source, 'contact.recall', {
      accountId: this.accountId, scene: this.scene, target: this.target, id: messageId,
    })
  }

  async getChatHistory(seq: any, count = 1) {
    return this.proxy.hub.callAdapter(this.proxy.source, 'contact.history', {
      accountId: this.accountId, scene: this.scene, target: this.target, seq, count,
    })
  }

  async getMsg(messageId: any) {
    const rows = await this.getChatHistory(messageId, 1)
    return Array.isArray(rows) ? rows[0] : rows
  }

  async getInfo() {
    return this.renew()
  }

  async renew() {
    const info = await this.proxy.hub.callAdapter(this.proxy.source, 'contact.info', {
      accountId: this.accountId, scene: this.scene, target: this.target,
    }).catch(() => undefined)
    if (info) this.info = info
    return this.info
  }

  async getSimpleInfo() {
    return this.renew()
  }

  pickMember(userId: any, eventRef = this.eventRef) {
    const key = String(userId)
    const gid = String(this.target)
    const info = this.proxy.botById(this.accountId)?.gml?.get?.(gid)?.get?.(key)
      || this.proxy.botById(this.accountId)?.gml?.get?.(Number(gid))?.get?.(key)
      || {}
    return new VirtualMember(this.proxy, this.accountId, gid, key, info, eventRef)
  }

  pickMemberForEvent(userId: any, event: any) {
    const member = this.pickMember(userId, event?.__adapterEventRef)
    const sender = event?.sender || {}
    const author = event?.raw?.author || event?.author || {}
    const role = author.member_role ?? sender.role
    const nickname = sender.nickname || sender.user_name || author.nickname || author.user_name
    const card = sender.card || author.member_nickname || author.nickname
    member.info = {
      ...(member.info || {}),
      ...(nickname ? { nickname } : {}),
      ...(card ? { card } : {}),
      ...(role ? { role } : {}),
      ...(sender.is_owner === true || author.member_role === 'owner' ? { is_owner: true } : {}),
      ...(sender.is_admin === true || ['owner', 'admin'].includes(String(role)) ? { is_admin: true } : {}),
    }
    return member
  }

  async getBotState() {
    return this.info?.bot_state
  }

  getMemberMap(noCache = false) {
    const cached = this.proxy.botById(this.accountId)?.gml?.get?.(String(this.target)) || new Map()
    return this.proxy.hub.callAdapter(this.proxy.source, 'contact.memberMap', {
      accountId: this.accountId,
      scene: this.scene,
      target: this.target,
      noCache: Boolean(noCache),
    }).then(map => {
      if (map instanceof Map) return map
      return new Map(Object.entries(map || {}))
    }).catch(() => cached)
  }

  get announcement() {
    return {
      list: () => this.proxy.hub.callAdapter(this.proxy.source, 'contact.announcement', {
        accountId: this.accountId, scene: this.scene, target: this.target,
      }).catch(() => []),
    }
  }
}

function normalizeMessage(message: any): any[] {
  const list = Array.isArray(message) ? message : [message]
  return list.map(item => typeof item === 'string' ? { type: 'text', text: item } : item)
}

function sendMeta(origin: 'reply' | 'proactive', plugin?: string, pluginKey?: string) {
  return {
    ...(plugin ? { plugin } : {}),
    ...(pluginKey ? { pluginKey } : {}),
    origin,
  }
}

export class VirtualBot {
  [key: string]: any
  adapter: RemoteAdapterProxy
  uin: string
  info: any = {}
  nickname = ''
  version: any
  stat: any = {}
  fl = new Map<any, any>()
  gl = new Map<any, any>()
  gml = new Map<any, any>()
  callback = new Map<any, any>()
  identityStore: VirtualIdentityStore
  identityByOpenid: { group: Map<string, string>; user: Map<string, string> } = { group: new Map(), user: new Map() }
  identityByNumber: { group: Map<string, string>; user: Map<string, string> } = { group: new Map(), user: new Map() }
  unbindableGroups = new Set<string>()
  sdk: any
  avatar = ''
  private accountSnapshot: any = {}

  constructor(proxy: RemoteAdapterProxy, account: any) {
    this.adapter = proxy
    this.uin = String(account.id)
    this.version = { id: proxy.id, name: proxy.name, version: proxy.version || account.version || '' }
    this.sdk = {
      uin: this.uin,
      config: { appid: account.appid || proxy.snapshot?.adapter?.appid },
      user: (id: any) => ({ getAvatarUrl: () => `https://q.qlogo.cn/qqapp/${account.appid || ''}/${id}/640` }),
      groupMember: (group: any, user: any) => ({ getAvatarUrl: () => `https://q.qlogo.cn/qqapp/${account.appid || ''}/${user}/640` }),
    }
    this.identityStore = new VirtualIdentityStore(this, proxy)
    this.update(account)
  }

  update(account: any) {
    this.accountSnapshot = account
    this.info = account.info || {}
    this.nickname = String(account.nickname || account.info?.username || '')
    this.avatar = String(account.info?.avatar || this.info?.avatar || `https://q1.qlogo.cn/g?b=qq&nk=${this.uin}&s=140`)
    this.version = { id: this.adapter.id, name: this.adapter.name, version: account.version || this.adapter.version || '' }
    this.stat = account.stat || {}
    this.fl = new Map(Array.isArray(account.friends) ? account.friends : [])
    this.gl = new Map(Array.isArray(account.groups) ? account.groups : [])
    this.gml = new Map()
    this.identityStore.load(account.identities || [])
    this.sdk = {
      ...this.sdk,
      uin: this.uin,
      config: { appid: account.appid || '' },
    }
  }

  pickFriend(userId: any, eventRef?: string) {
    const key = String(userId)
    const info = this.fl.get(key) || this.fl.get(Number(key)) || {}
    return new VirtualContact(this.adapter, this.uin, 'private', key, info, eventRef)
  }

  pickUser(userId: any) {
    return this.pickFriend(userId)
  }

  pickGroup(groupId: any, eventRef?: string) {
    const key = String(groupId)
    const info = this.gl.get(key) || this.gl.get(Number(key)) || {}
    return new VirtualContact(this.adapter, this.uin, 'group', key, info, eventRef)
  }

  pickMember(groupId: any, userId: any, eventRef?: string) {
    return this.pickGroup(groupId, eventRef).pickMember(userId, eventRef)
  }

  pickGroupForEvent(groupId: any, event: any) {
    const key = String(groupId)
    const info = this.gl.get(key) || this.gl.get(Number(key)) || {}
    return new VirtualContact(this.adapter, this.uin, 'group', key, info, event?.__adapterEventRef, event?.message_id, event)
  }

  pickFriendForEvent(userId: any, event: any) {
    const key = String(userId)
    const info = this.fl.get(key) || this.fl.get(Number(key)) || {}
    return new VirtualContact(this.adapter, this.uin, 'private', key, info, event?.__adapterEventRef, event?.message_id, event)
  }

  async getGroupInfo(groupId: any, noCache = false) {
    const info = await this.adapter.hub.callAdapter(this.adapter.source, 'contact.info', {
      accountId: this.uin, scene: 'group', target: String(groupId), noCache,
    }).catch(() => undefined)
    return info || this.gl.get(String(groupId)) || this.gl.get(Number(groupId))
  }

  async getGroupMemberInfo(groupId: any, userId: any, noCache = false) {
    const info = await this.adapter.hub.callAdapter(this.adapter.source, 'contact.info', {
      accountId: this.uin, scene: 'group', target: String(groupId), userId: String(userId), noCache,
    }).catch(() => undefined)
    return info || this.pickMember(groupId, userId).info
  }

  getGroupMemberList(groupId: any) {
    return this.gml.get(String(groupId)) || new Map()
  }

  getFriendList() { return this.fl }
  getGroupList() { return this.gl }
  async getStrangerInfo(userId: any) { return this.pickFriend(userId).renew() }

  sendPrivateMsg(userId: any, message: any, source?: any) {
    const contact = this.pickFriend(userId, source?.eventRef)
    return contact.sendMsg(message)
  }

  sendGroupMsg(groupId: any, message: any, source?: any) {
    const contact = this.pickGroup(groupId, source?.eventRef)
    return contact.sendMsg(message)
  }

  private callBotApi(method: string, args: any[]) {
    return this.adapter.hub.callAdapter(this.adapter.source, 'adapter.botCall', {
      accountId: this.uin, method, args,
    }, 60000)
  }

  setGroupBan(...args: any[]) { return this.callBotApi('setGroupBan', args) }
  setGroupKick(...args: any[]) { return this.callBotApi('setGroupKick', args) }
  getGroupBotState(...args: any[]) { return this.callBotApi('getGroupBotState', args) }
  getGroupNotice(...args: any[]) { return this.callBotApi('getGroupNotice', args) }
  getSystemMsg(...args: any[]) { return this.callBotApi('getSystemMsg', args) }
  getJoinApprovalStrategyList(...args: any[]) { return this.callBotApi('getJoinApprovalStrategyList', args) }
  addJoinApprovalStrategy(...args: any[]) { return this.callBotApi('addJoinApprovalStrategy', args) }
  setJoinApprovalStrategy(...args: any[]) { return this.callBotApi('setJoinApprovalStrategy', args) }
  deleteJoinApprovalStrategy(...args: any[]) { return this.callBotApi('deleteJoinApprovalStrategy', args) }
  applyJoinApprovalStrategy(...args: any[]) { return this.callBotApi('applyJoinApprovalStrategy', args) }
  setJoinApprovalStrategyWhitelist(...args: any[]) { return this.callBotApi('setJoinApprovalStrategyWhitelist', args) }
  setGroupAddRequest(...args: any[]) { return this.callBotApi('setGroupAddRequest', args) }
  deleteMsg(...args: any[]) { return this.callBotApi('deleteMsg', args) }
  sendGuildMsg(...args: any[]) { return this.callBotApi('sendGuildMsg', args) }
}

export class RemoteAdapterProxy {
  [key: string]: any
  readonly source: string
  readonly hub: AdapterHub
  id: string
  name: string
  version = ''
  path: string
  snapshot: any = { adapter: {}, accounts: [], statuses: [] }
  accounts = new Map<string, any>()
  online = new Set<string>()
  appid: Record<string, any> = Object.create(null)
  sep = ACCOUNT_SEP
  config: any = {}
  messages: any
  connected = false

  constructor(hub: AdapterHub, source: string, defaults: any = {}) {
    this.hub = hub
    this.source = source
    this.id = defaults.id || (source === 'icqq' ? 'QQ' : 'QQBot')
    this.name = defaults.name || (source === 'icqq' ? 'ICQQ' : 'QQBot')
    this.version = defaults.version || ''
    this.path = defaults.path || path.join(runtimePaths().adapters, source) + path.sep
    this.messages = {
      groupKeys: (e: any) => this.groupKeys(e),
      isMarkdownEnabled: (e: any) => {
        if (this.config?.markdown === true) return true
        const per = this.config?.markdown?.[String(e?.self_id)]
        return per === true || per === 'raw'
      },
      shouldDropPluginButtons: () => false,
    }
  }

  get versionLabel() { return this.version }

  applySnapshot(snapshot: any) {
    if (!snapshot || typeof snapshot !== 'object') return
    this.snapshot = snapshot
    this.connected = true
    const adapter = snapshot.adapter || {}
    this.id = adapter.id || this.id
    this.name = adapter.name || this.name
    this.version = adapter.version || this.version
    this.path = adapter.path || this.path
    this.sep = adapter.sep || this.sep
    const nextAccounts = new Map<string, any>()
    const nextOnline = new Set<string>()
    for (const account of snapshot.accounts || []) {
      const id = String(account?.id ?? '')
      if (!id) continue
      nextAccounts.set(id, account)
      if (account.online) nextOnline.add(id)
    }
    this.accounts = nextAccounts
    this.online = nextOnline
    this.appid = Object.create(null)
    for (const [id, account] of nextAccounts) {
      let bot = this.hub.bot.bots[id]
      if (!bot || bot.adapter !== this) {
        bot = new VirtualBot(this, account)
        this.hub.bot.bots[id] = bot
      } else bot.update(account)
      if (account.appid) this.appid[String(account.appid)] = bot
      this.setBotOnline(id, Boolean(account.online))
    }
    for (const id of Object.keys(this.hub.bot.bots)) {
      const bot = this.hub.bot.bots[id]
      if (bot?.adapter === this && !nextAccounts.has(id)) {
        this.setBotOnline(id, false)
      }
    }
    if (!this.hub.bot.adapter.includes(this)) this.hub.bot.adapter.push(this)
    this.hub.broadcastCross()
  }

  setBotOnline(id: string, online: boolean) {
    const bot = this.hub.bot.bots[id]
    if (bot) bot.adapterOnline = online
    const list: any[] = this.hub.bot.uin
    const index = list.findIndex((item: any) => String(item) === String(id))
    if (online && index < 0) list.push(id)
    if (!online && index >= 0) list.splice(index, 1)
  }

  markOnline(id: string, online: boolean) {
    const key = String(id)
    const account = this.accounts.get(key)
    if (account) account.online = online
    if (online) this.online.add(key)
    else this.online.delete(key)
    this.setBotOnline(key, online)
    this.hub.broadcastCross()
  }

  markOfflineAll() {
    for (const id of [...this.online]) {
      const account = this.accounts.get(id)
      if (account) account.online = false
      this.setBotOnline(id, false)
    }
    this.online.clear()
    this.hub.broadcastCross()
  }

  botById(accountId: any) {
    return this.hub.bot.bots[String(accountId)]
  }

  status() {
    if (this.source === 'icqq') {
      const rows = []
      for (const id of this.accounts.keys()) {
        rows.push({ uin: id, state: this.isOnline(id) ? 'connected' : 'disconnected', version: this.version })
      }
      return rows
    }
    const rows = Array.isArray(this.snapshot.statuses) ? this.snapshot.statuses : []
    if (this.connected) return rows
    return rows.map((row: any) => ({
      ...row,
      state: ['disabled', 'stopped'].includes(String(row?.state)) ? row.state : 'disconnected',
    }))
  }

  isOnline(id: any) {
    return this.online.has(String(id))
  }

  statusSnapshots(ids: string[]) {
    return ids.map(id => {
      const account = this.accounts.get(String(id))
      const online = this.isOnline(id)
      const snapshot = { ...(account?.snapshot || {}), isOnline: () => online }
      return {
        uin: String(id),
        online,
        snapshot,
        adapter: { version: this.version },
      }
    })
  }

  groupMembershipCache(accountId: any, groupId: any) {
    const account = this.accounts.get(String(accountId))
    if (!account) return 'unknown'
    const gid = String(groupId ?? '')
    if (!gid) return 'unknown'
    const groups = account.groups || []
    for (const [key] of groups) {
      if (String(key) === gid) return 'in'
      if (String(key).endsWith(`${this.sep}${gid}`)) return 'in'
    }
    return 'unknown'
  }

  async groupMembership(accountId: any, groupId: any, options: any = {}) {
    return this.hub.callAdapter(this.source, 'adapter.groupMembership', {
      id: String(accountId), groupId: String(groupId), options,
    })
  }

  async syncAccounts() {
    return this.hub.callAdapter(this.source, 'adapter.sync', {})
  }

  async reconnectAccount(id: any, send?: any) {
    return this.hub.callAdapter(this.source, 'adapter.reconnect', { id: String(id) })
  }

  async load() { return true }
  async stop() { /* host lifetime is owned by PM2, not Core plugin reloads */ }
  isStopped() { return false }

  groupKeys(e: any) {
    const selfId = String(e?.self_id ?? e?.bot?.uin ?? '')
    const keys = new Set<string>()
    const bot = e?.bot
    for (const value of [
      e?.group_id, e?.group_openid, e?.raw_group_id, e?.statisticsIdentity?.group,
      e?.raw?.group_id, e?.raw?.group_openid,
    ]) {
      if (value === undefined || value === null || value === '') continue
      const raw = stripBotPrefix(value, selfId, this.sep)
      if (!raw) continue
      keys.add(raw)
      const number = bot?.identityByNumber?.group?.get(raw)
      if (number) keys.add(String(number))
      const openid = bot?.identityByOpenid?.group?.get(raw)
      if (openid) keys.add(String(openid))
    }
    return keys
  }
}

export class AdapterHub {
  readonly bot: any
  readonly paths: ReturnType<typeof runtimePaths>
  readonly isolation: boolean
  readonly proxies = new Map<string, RemoteAdapterProxy>()
  readonly connections = new Map<string, RpcConnection>()
  readonly handlers = new Map<string, (params: any) => any>()
  private scanTimer?: ReturnType<typeof setInterval>
  private connecting = new Map<string, Promise<void>>()
  private closed = false
  private crossTimer?: ReturnType<typeof setTimeout>
  private seenEvents = new Map<string, number>()

  constructor(options: { bot: any; paths?: any; isolation?: boolean }) {
    this.bot = options.bot
    this.paths = options.paths ?? runtimePaths()
    this.isolation = options.isolation !== false
  }

  createProxy(source: string, defaults: any = {}) {
    let proxy = this.proxies.get(source)
    if (!proxy) {
      proxy = new RemoteAdapterProxy(this, source, defaults)
      this.proxies.set(source, proxy)
      if (!this.bot.adapter.includes(proxy)) this.bot.adapter.push(proxy)
    } else {
      Object.assign(proxy, defaults)
    }
    return proxy
  }

  registerHandler(name: string, handler: (params: any) => any) {
    this.handlers.set(name, handler)
    return () => { if (this.handlers.get(name) === handler) this.handlers.delete(name) }
  }

  identityAliases() {
    const pairs: any[] = []
    for (const bot of Object.values(this.bot.bots || {}) as any[]) {
      if (bot?.adapter?.source !== 'qqbot') continue
      for (const kind of ['user', 'group'] as const) {
        for (const [openid, number] of bot.identityByOpenid?.[kind] || []) {
          pairs.push({ adapter: 'qqbot', kind, openid: String(openid), number: String(number) })
        }
      }
    }
    return pairs
  }

  async start() {
    if (!this.isolation || this.scanTimer) return
    this.bot.statisticsIdentityAliases = () => this.identityAliases()
    await this.scan()
    this.scanTimer = setInterval(() => { void this.scan() }, 1000)
    this.scanTimer.unref?.()
  }

  private async scan() {
    if (this.closed) return
    const root = path.join(this.paths.run, 'hosts', 'adapters')
    let entries: any[] = []
    try { entries = await fs.readdir(root, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const source = entry.name
      if (this.connections.has(source) || this.connecting.has(source)) continue
      const files = hostPaths(source, this.paths)
      const work = (async () => {
        try {
          await fs.access(files.socket)
          await fs.access(files.token)
          await this.connect(source, files)
        } catch (error) {
          this.bot.makeLog?.('debug', ['适配器进程连接失败', source, (error as any)?.message || error], 'Adapter')
        }
      })().finally(() => { this.connecting.delete(source) })
      this.connecting.set(source, work)
      await work
    }
  }

  private async connect(source: string, files: ReturnType<typeof hostPaths>) {
    const connection = await connectRpc({
      socketPath: files.socket,
      tokenFile: files.token,
      role: 'core',
      source: 'core',
      timeoutMs: 5000,
      onRequest: (method, params) => this.handleRequest(source, method, params),
      onEvent: event => this.handleEvent(source, event),
    })
    if (this.closed) { connection.destroy(); return }
    this.connections.set(source, connection)
    const proxy = this.createProxy(source)
    proxy.connected = true
    connection.once('close', () => {
      if (this.connections.get(source) !== connection) return
      this.connections.delete(source)
      proxy.connected = false
      proxy.markOfflineAll()
    })
    try {
      const snapshot = await connection.request('snapshot', undefined, 10000)
      proxy.applySnapshot(snapshot)
      await this.pushCross(source)
      this.bot.makeLog?.('info', `适配器进程已连接 · ${proxy.name}(${proxy.id}) · pid=${snapshot?.adapter?.pid ?? '?'} · 账号 ${snapshot?.accounts?.length || 0} 个`, 'Adapter')
    } catch (error) {
      proxy.connected = false
      if (this.connections.get(source) === connection) this.connections.delete(source)
      connection.destroy()
      this.bot.makeLog?.('warn', ['适配器快照读取失败', source, (error as any)?.message || error], 'Adapter')
    }
  }

  async hostMetrics(source: string) {
    const connection = this.connections.get(source)
    if (!connection || connection.isClosed) return { offline: true }
    try { return await connection.request('host.metrics', undefined, 2500) } catch { return { offline: true } }
  }

  async callAdapter(source: string, method: string, params?: any, timeoutMs = 30000) {
    const connection = this.connections.get(source)
    if (!connection || connection.isClosed) throw new Error(`Adapter ${source} is not connected`)
    return connection.request(method, params, timeoutMs)
  }

  async callCapability(source: string, method: string, params?: any) {
    return this.callAdapter(source, method, params, 60000)
  }

  async handleRequest(source: string, method: string, params: any) {
    if (method === 'core.snapshot') {
      const proxy = this.createProxy(source)
      proxy.applySnapshot(params)
      return true
    }
    if (method === 'core.sendMaster') {
      return this.bot.sendMasterMsg?.(params?.msg)
    }
    if (method === 'core.fileToUrl') {
      return this.bot.fileToUrl(params?.file, params?.opts)
    }
    if (method === 'core.statistics.identityAliases') {
      return typeof this.bot.statisticsIdentityAliases === 'function' ? this.bot.statisticsIdentityAliases() : []
    }
    if (method === 'core.capability') {
      return this.callCapability(String(params?.source || ''), String(params?.method || ''), params?.params)
    }
    if (method === 'core.identity.probe') {
      const handler = this.handlers.get('qqbot.identityProbe')
      if (!handler) return false
      return handler(params)
    }
    if (method === 'core.routing') {
      return this.bot.routeGroupMessage?.(params) || { skip: false }
    }
    throw new Error(`Unsupported core operation: ${method}`)
  }

  async handleEvent(source: string, event: any) {
    const deliveryKey = event?.id ? `${source}:${event.id}` : ''
    if (deliveryKey) {
      const now = Date.now()
      for (const [key, until] of this.seenEvents) if (until <= now) this.seenEvents.delete(key)
      if (this.seenEvents.has(deliveryKey)) return
      if (this.seenEvents.size >= 4096) this.seenEvents.delete(this.seenEvents.keys().next().value!)
      this.seenEvents.set(deliveryKey, now + 300_000)
    }
    try {
      await this.dispatchEvent(source, event)
    } catch (error) {
      if (deliveryKey) this.seenEvents.delete(deliveryKey)
      throw error
    }
  }

  private async dispatchEvent(source: string, event: any) {
    const proxy = this.createProxy(source)
    const name = String(event?.name || '')
    const selfId = event?.selfId ? String(event.selfId) : undefined
    if (name.startsWith('connect.') || name === 'system.online') {
      if (selfId) {
        proxy.markOnline(selfId, true)
        if (!this.bot.bots[selfId]) {
          const account = proxy.accounts.get(selfId) || { id: selfId, online: true }
          const bot = new VirtualBot(proxy, account)
          this.bot.bots[selfId] = bot
        }
      }
    } else if (name.startsWith('system.offline') || name.startsWith('disconnect.')) {
      if (selfId) proxy.markOnline(selfId, false)
    }
    if (name === 'system.login.qrcode' || name === 'system.login.slider' || name === 'system.login.device' || name === 'system.login.auth' || name === 'system.login.error') {
      return
    }
    if (!/^(message|notice|request)(\.|$)/.test(name) && !name.startsWith('connect.')) return
    const data: any = event?.data && typeof event.data === 'object' ? { ...event.data } : {}
    if (selfId && !data.self_id) data.self_id = selfId
    if (event?.statId != null) data.__statId = event.statId
    if (event?.eventRef) data.__adapterEventRef = String(event.eventRef)
    data.__adapterSource = source
    if (event?.eventRef) {
      data.getReply = () => this.callAdapter(source, 'event.getReply', { eventRef: event.eventRef }, 15000)
    }
    if (/^(message|notice|request)(\.|$)/.test(name) && data.message_type === 'group') {
      if (this.shouldSkipDuplicate(source, data)) {
        if (data.__statId) {
          await this.bot.statistics?.process?.({ id: data.__statId, result: 'ignored', reason: 'duplicate_route' }).catch(() => {})
        }
        return
      }
    }
    const bot = this.bot.bots[String(data.self_id)]
    if (bot && event?.eventRef) {
      bot._lastEventRef = event.eventRef
      bot._lastMessageId = data.message_id
    }
    const dispatched = this.bot.em(name, data)
    /**
     * 消息类事件只等 Core 接收并入队，不等插件处理完成：
     * 扫码登录这类长任务可能持续数分钟，继续等待会触发适配器 30 秒 ack 超时，
     * 还会阻塞同一适配器后续事件。同一会话的顺序仍由 RuntimeContext 队列保证。
     */
    if (/^(message|notice|request)(\.|$)/.test(name)) {
      void Promise.resolve(dispatched).catch(error => {
        this.bot.makeLog?.('error', ['事件分发失败', name, (error as any)?.message || error], 'Adapter')
      })
      return
    }
    await dispatched
  }

  private shouldSkipDuplicate(source: string, event: any) {
    if (event?.message_type !== 'group' || event?.anonymous) return false
    const text = String(event.raw_message ?? event.msg ?? (Array.isArray(event.message) ? event.message.filter((p: any) => p?.type === 'text').map((p: any) => p.text || '').join('') : ''))
      .replace(/^\s*\/\s*/, '#')
      .replace(/^\s*[＃井]\s*/, '#')
      .trim()
    if (/^#(?:QQBot|q+bot)/i.test(text)) return false
    if (/^#米糕(?:绑定|解绑|接受绑定)/.test(text)) return false
    if (/米糕\s*正在(?:校验本群绑定|同步本群信息)，可忽略/.test(text)) return false
    const adapterName = source === 'icqq' ? 'ICQQ' : 'QQBot'
    const groupId = event.statisticsIdentity?.group ?? event.group_id
    if (groupId == null) return false
    return Boolean(this.bot.shouldSkipDuplicateGroupMessage?.({
      accountId: String(event.self_id),
      adapter: adapterName,
      groupId: String(groupId),
    }))
  }

  broadcastCross() {
    if (this.crossTimer || this.closed) return
    this.crossTimer = setTimeout(() => {
      this.crossTimer = undefined
      void this.pushCross()
    }, 50)
    this.crossTimer.unref?.()
  }

  async pushCross(only?: string) {
    const icqq = this.proxies.get('icqq')
    const accounts = icqq
      ? [...icqq.accounts.entries()].map(([id, account]) => ({
          id,
          online: Boolean(account.online),
          groups: (account.groups || []).map((entry: any) => String(entry[0])).filter((value: string) => /^\d+$/.test(value)),
        }))
      : []
    const payload = { icqq: { accounts } }
    const targets = only ? [only] : [...this.connections.keys()]
    for (const source of targets) {
      const connection = this.connections.get(source)
      if (!connection || connection.isClosed) continue
      void connection.request('cross.update', payload, 5000).catch(() => {})
    }
  }

  async close() {
    this.closed = true
    if (this.scanTimer) clearInterval(this.scanTimer)
    if (this.crossTimer) clearTimeout(this.crossTimer)
    for (const connection of this.connections.values()) connection.destroy()
    this.connections.clear()
  }
}
