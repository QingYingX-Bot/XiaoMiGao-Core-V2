import { AsyncLocalStorage } from 'node:async_hooks'
const cleanupDeadline = new AsyncLocalStorage<number>()
/** Owned cleanup callbacks. A deadline bounds waiting, not the underlying operation. */
export interface CleanupIssue { owner: string; resource: string; error: unknown }
/** Remaining time in the current cleanup callback, capped by a default budget. */
export function remainingCleanupMs(defaultMs: number) {
  const deadline = cleanupDeadline.getStore()
  return deadline == null ? defaultMs : Math.max(0, Math.min(defaultMs, deadline - Date.now()))
}
export async function within<T>(work: () => T | Promise<T>, timeoutMs: number, label: string): Promise<T> {
  const deadline = Math.min(Date.now() + timeoutMs, cleanupDeadline.getStore() ?? Infinity)
  timeoutMs = Math.max(1, deadline - Date.now())
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve().then(() => cleanupDeadline.run(deadline, work)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Cleanup deadline exceeded: ${label}`)), timeoutMs)
      }),
    ])
  } finally { clearTimeout(timer) }
}

export class ResourceScope {
  readonly owner: string
  readonly controller = new AbortController()
  private entries: Array<{ name: string; close: () => unknown | Promise<unknown> }> = []
  private closing?: Promise<CleanupIssue[]>
  constructor(owner: string, readonly timeoutMs = 2000, readonly totalMs = 25000) { this.owner = owner }
  get signal(): AbortSignal { return this.controller.signal }
  get isClosing() { return this.closing !== undefined }
  get size() { return this.entries.length }
  defer(name: string, close: () => unknown | Promise<unknown>) {
    if (this.signal.aborted) throw new Error(`Scope closed: ${this.owner}`)
    const entry = { name, close }
    this.entries.push(entry)
    return () => { const i = this.entries.indexOf(entry); if (i >= 0) this.entries.splice(i, 1) }
  }
  close(): Promise<CleanupIssue[]> {
    if (this.closing) return this.closing
    this.closing = Promise.resolve().then(async () => {
      const issues: CleanupIssue[] = []
      const deadline = Date.now() + this.totalMs
      const entries = this.entries.splice(0).reverse()
      for (const [index, entry] of entries.entries()) {
        const budget = Math.max(1, Math.min(this.timeoutMs, (deadline - Date.now()) / (entries.length - index)))
        try { await within(entry.close, budget, entry.name) }
        catch (error) { issues.push({ owner: this.owner, resource: entry.name, error }) }
      }
      return issues
    })
    this.controller.abort()
    return this.closing
  }
}

/** Start every cleanup, collect every failure, and settle before reporting. */
export async function closeAll(callbacks: Array<() => unknown | Promise<unknown>>, label: string) {
  const results = await Promise.allSettled(callbacks.map(fn => Promise.resolve().then(fn)))
  const errors = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map(r => r.reason)
  if (errors.length) throw new AggregateError(errors, label)
}
