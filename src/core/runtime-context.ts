import { ResourceScope, within } from './resource-scope.js'

export interface AccountRef { source: string; instance: string; id: string }
export interface MessagePart { type: string; [key: string]: unknown }
export interface EventEnvelope {
  type: 'message' | 'notice' | 'request'
  scene: 'private' | 'group' | 'channel'
  conversation: string
  sender: string
  action?: string
  subtype?: string
  id?: string
  message?: MessagePart[]
  receivedAt?: number
  permissions?: { owner?: boolean; admin?: boolean }
  raw?: unknown
}
export interface SendRequest { scene: EventEnvelope['scene']; target: string; message: MessagePart[] }
export interface SendResult { status: 'sent' | 'failed' | 'unsupported' | 'unknown'; id?: string; reason?: string }
export interface AccountDriver {
  capabilities: readonly string[]
  send(request: SendRequest): Promise<SendResult>
  close?(): unknown | Promise<unknown>
}
export interface DispatchResult { status: 'handled' | 'ignored' | 'rejected' | 'failed'; reason?: string }
export const accountKey = (ref: AccountRef) => JSON.stringify([ref.source, ref.instance, ref.id])
export const conversationKey = (e: any) => JSON.stringify([e.adapter_id ?? '', e.self_id ?? '', e.message_type ?? e.notice_type ?? '', e.group_id ?? e.channel_id ?? e.user_id ?? ''])

/** Core-owned services and explicit accounts. Legacy globals are views of this instance. */
export class RuntimeContext {
  readonly resources = new ResourceScope('runtime')
  private accounts = new Map<string, { ref: AccountRef; driver: AccountDriver; active: boolean; accepting: boolean; work: Set<Promise<unknown>> }>()
  private queues = new Map<string, Promise<unknown>>()
  private duplicates = new Map<string, number>()
  private admitted = new Set<Promise<DispatchResult>>()
  private sends = new Set<Promise<SendResult>>()
  private closing?: Promise<void>
  private accepting = true
  readonly counters = { received: 0, handled: 0, ignored: 0, rejected: 0, failed: 0, sendAttempts: 0, sent: 0, sendFailed: 0, sendUnsupported: 0, sendUnknown: 0 }
  constructor(readonly services: { config: any; logger: any; storage: () => any; renderer: any; dispatch: (event: any) => Promise<void>; ready: () => boolean }, readonly maxPending = 256) {}

  register(ref: AccountRef, driver: AccountDriver) {
    if (!this.accepting) throw new Error('Runtime stopping')
    if (![ref.source, ref.instance, ref.id].every(v => typeof v === 'string' && v.length)) throw new Error('Invalid account identity')
    if (!driver || typeof driver.send !== 'function' || !Array.isArray(driver.capabilities) || driver.capabilities.some(c => typeof c !== 'string')) throw new Error('Invalid account driver')
    const key = accountKey(ref)
    if (this.accounts.has(key)) throw new Error('Account already registered')
    const entry = { ref: { ...ref }, driver, active: true, accepting: true, work: new Set<Promise<unknown>>() }
    this.accounts.set(key, entry)
    const scope = new ResourceScope(`account:${key}`)
    if (driver.close) scope.defer('driver', () => driver.close!())
    let detach = () => {}
    let unregistering: Promise<void> | undefined
    const unregister = (options: { force?: boolean } = {}) => unregistering ??= (async () => {
      detach()
      entry.accepting = false
      if (options.force) entry.active = false
      const errors: unknown[] = []
      try { await within(async () => { while (entry.work.size) await Promise.allSettled([...entry.work]) }, 2000, 'account work drain') } catch (error) { errors.push(error) }
      entry.active = false
      const issues = await scope.close()
      if (this.accounts.get(key) === entry) this.accounts.delete(key)
      errors.push(...issues.map(i => i.error))
      if (errors.length) throw new AggregateError(errors, 'Account cleanup failed')
    })()
    detach = this.resources.defer(key, unregister)
    return {
      ref: Object.freeze({ ...ref }),
      receive: (event: EventEnvelope) => this.receive(key, entry, event),
      send: (request: SendRequest) => this.accepting && entry.accepting ? this.send(entry, request) : Promise.resolve<SendResult>({ status: 'failed', reason: this.accepting ? 'account offline' : 'runtime stopping' }),
      unregister,
    }
  }

  private send(entry: { active: boolean; accepting: boolean; driver: AccountDriver; work: Set<Promise<unknown>> }, request: SendRequest): Promise<SendResult> {
    const work = this.performSend(entry, request)
    this.sends.add(work)
    entry.work.add(work)
    void work.finally(() => { this.sends.delete(work); entry.work.delete(work) }).catch(() => {})
    return work
  }

  private async performSend(entry: { active: boolean; accepting: boolean; driver: AccountDriver; work: Set<Promise<unknown>> }, request: SendRequest): Promise<SendResult> {
    this.counters.sendAttempts++
    if (!entry.active) { this.counters.sendFailed++; return { status: 'failed', reason: 'account offline' } }
    if (!request || !['private', 'group', 'channel'].includes(request.scene) || typeof request.target !== 'string' || !request.target || !Array.isArray(request.message) || request.message.some(p => !p || typeof p.type !== 'string')) { this.counters.sendFailed++; return { status: 'failed', reason: 'invalid message' } }
    const unsupported = request.message.find(p => !entry.driver.capabilities.includes(p.type))
    if (unsupported) { this.counters.sendUnsupported++; return { status: 'unsupported', reason: unsupported.type } }
    try {
      const result = await entry.driver.send({ ...request, message: request.message.map(p => ({ ...p })) })
      if (!result || !['sent', 'failed', 'unknown', 'unsupported'].includes(result.status)) { this.counters.sendUnknown++; return { status: 'unknown', reason: 'invalid driver result' } }
      if (result.status === 'sent') this.counters.sent++
      else if (result.status === 'unknown') this.counters.sendUnknown++
      else if (result.status === 'unsupported') this.counters.sendUnsupported++
      else this.counters.sendFailed++
      return result
    } catch { this.counters.sendUnknown++; return { status: 'unknown', reason: 'driver rejected without delivery confirmation' } }
  }

  private receive(key: string, entry: { active: boolean; accepting: boolean; driver: AccountDriver; ref: AccountRef; work: Set<Promise<unknown>> }, input: EventEnvelope): Promise<DispatchResult> {
    const reject = (reason: string): Promise<DispatchResult> => { this.counters.rejected++; return Promise.resolve({ status: 'rejected', reason }) }
    if (!this.accepting || !entry.accepting || !entry.active || !this.services.ready()) return reject('not ready')
    if (!input || !['message', 'notice', 'request'].includes(input.type) || !['group', 'private', 'channel'].includes(input.scene) || typeof input.conversation !== 'string' || !input.conversation || typeof input.sender !== 'string') return reject('invalid event')
    if ([input.id, input.action, input.subtype].some(v => v !== undefined && typeof v !== 'string')) return reject('invalid routing fields')
    if (input.receivedAt !== undefined && !Number.isFinite(input.receivedAt)) return reject('invalid receipt time')
    if (input.message !== undefined && (!Array.isArray(input.message) || input.message.some(p => !p || typeof p.type !== 'string'))) return reject('invalid message')
    if (this.admitted.size >= this.maxPending) return reject('overloaded')
    const event = { ...input, message: input.message?.map(p => ({ ...p })) }
    const session = JSON.stringify([key, event.scene, event.conversation])
    const now = Date.now()
    for (const [id, until] of this.duplicates) if (until <= now) this.duplicates.delete(id)
    const duplicate = event.id ? JSON.stringify([session, event.type, event.action ?? '', event.subtype ?? '', event.id]) : undefined
    if (duplicate && this.duplicates.has(duplicate)) { this.counters.ignored++; return Promise.resolve({ status: 'ignored', reason: 'duplicate' }) }
    if (duplicate) {
      if (this.duplicates.size >= 4096) this.duplicates.delete(this.duplicates.keys().next().value!)
      this.duplicates.set(duplicate, now + 60000)
    }
    this.counters.received++
    const work = (this.queues.get(session) ?? Promise.resolve()).catch(() => {}).then(async (): Promise<DispatchResult> => {
      if (!entry.active) return { status: 'rejected', reason: 'account offline' }
      const e: any = {
        self_id: key, adapter_id: entry.ref.source, account: Object.freeze({ ...entry.ref }),
        post_type: event.type, message_type: event.type === 'message' ? event.scene : undefined,
        notice_type: event.type === 'notice' ? event.action ?? event.scene : undefined,
        request_type: event.type === 'request' ? event.action ?? event.scene : undefined,
        sub_type: event.subtype,
        user_id: event.sender, group_id: event.scene === 'group' ? event.conversation : undefined,
        channel_id: event.scene === 'channel' ? event.conversation : undefined,
        message_id: event.id, message: event.message ?? [],
        raw_message: (event.message ?? []).filter(p => p.type === 'text').map(p => p.text ?? '').join(''),
        time: (event.receivedAt ?? now) / 1000, raw: event.raw,
        isPrivate: event.scene === 'private', isGroup: event.scene === 'group',
        sender: { user_id: event.sender }, scene: event.scene,
        member: { is_owner: event.permissions?.owner === true, is_admin: event.permissions?.admin === true },
        reply: async (message: any) => {
          const parts = (Array.isArray(message) ? message : [message]).map(p => typeof p === 'string' ? { type: 'text', text: p } : p)
          const result = await this.send(entry, { scene: event.scene, target: event.conversation, message: parts })
          return result.status === 'sent' ? { message_id: result.id, status: result.status } : { error: [result.reason ?? result.status], status: result.status }
        },
      }
      try {
        await this.services.dispatch(e)
        const status = e.__dispatchFailed ? 'failed' : e.__handled ? 'handled' : 'ignored'
        if (status === 'failed' && duplicate) this.duplicates.delete(duplicate)
        this.counters[status]++
        return { status }
      } catch { if (duplicate) this.duplicates.delete(duplicate); this.counters.failed++; return { status: 'failed', reason: 'dispatch failed' } }
    })
    this.queues.set(session, work)
    this.admitted.add(work)
    entry.work.add(work)
    void work.finally(() => { this.admitted.delete(work); entry.work.delete(work); if (this.queues.get(session) === work) this.queues.delete(session) }).catch(() => {})
    return work
  }

  observeLegacySend(results: Array<{ status: string }>) {
    for (const result of results) {
      this.counters.sendAttempts++
      if (result.status === 'sent') this.counters.sent++
      else if (result.status === 'failed') this.counters.sendFailed++
      else this.counters.sendUnknown++
    }
  }

  dispatchLegacy(event: any, dispatch: () => Promise<void>): Promise<DispatchResult> {
    if (!this.accepting || !this.services.ready() || this.admitted.size >= this.maxPending) { this.counters.rejected++; return Promise.resolve({status:'rejected', reason:'not ready or overloaded'}) }
    this.counters.received++
    const session = conversationKey(event)
    const work = (this.queues.get(session) ?? Promise.resolve()).catch(() => {}).then(async (): Promise<DispatchResult> => {
      try { await dispatch(); const status = event.__dispatchFailed ? 'failed' : event.__handled ? 'handled' : 'ignored'; this.counters[status]++; return {status} } catch { this.counters.failed++; return {status:'failed'} }
    })
    this.queues.set(session, work); this.admitted.add(work)
    void work.finally(() => { this.admitted.delete(work); if(this.queues.get(session) === work) this.queues.delete(session) }).catch(() => {})
    return work
  }

  pause() { this.accepting = false }
  async drain() { this.pause(); await within(async () => { await Promise.allSettled([...this.admitted]); await Promise.allSettled([...this.sends]) }, 2000, 'runtime event and send drain') }
  close(): Promise<void> {
    if (this.closing) return this.closing
    this.pause()
    this.closing = (async () => {
      const errors: unknown[] = []
      try { await this.drain() } catch (e) { errors.push(e) }
      errors.push(...(await this.resources.close()).map(i => i.error))
      this.duplicates.clear()
      if (errors.length) throw new AggregateError(errors, 'Runtime cleanup failed')
    })()
    return this.closing
  }
  status() { return { accounts: this.accounts.size, inFlight: this.admitted.size, sends: this.sends.size, accepting: this.accepting, counters: { ...this.counters } } }
}
