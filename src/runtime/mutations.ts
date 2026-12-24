import { AsyncLocalStorage } from 'node:async_hooks'
/** Per-owner mutation queue, with reentrant calls confined to the same async operation. */
export class MutationQueue {
  private context = new AsyncLocalStorage<Map<string, { active: boolean }>>()
  readonly pending = new Map<string, Promise<any>>()
  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (this.context.getStore()?.get(key)?.active) return work()
    const active = new Map(this.context.getStore()), token = { active: true }; active.set(key, token)
    const result = (this.pending.get(key) ?? Promise.resolve()).catch(() => {}).then(() => this.context.run(active, async () => { try { return await work() } finally { token.active = false } }))
    this.pending.set(key, result)
    void result.finally(() => { if (this.pending.get(key) === result) this.pending.delete(key) }).catch(() => {})
    return result
  }
}
