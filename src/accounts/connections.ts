import { within, ResourceScope } from '../core/resource-scope.js'
interface Attempt {
  state: 'loading' | 'ready' | 'failed' | 'timedOut' | 'stopped'
  load: Promise<unknown>
  result: Promise<boolean>
  settled: boolean
  controller: AbortController
  stoppedDuringLoad?: boolean
  lateClosing?: Promise<void>
  closing?: Promise<void>
}
/** Serializes attempts for each driver object. An unfinished attempt cannot be replaced. */
export class ConnectionRegistry {
  private records = new Map<any, Attempt>()
  private stopping = false
  private closing?: Promise<void>
  status() { return [...this.records].map(([driver, attempt]) => ({ id: driver.id, state: attempt.state })) }
  private dispose(driver: any, attempt: Attempt) {
    return attempt.closing ??= Promise.resolve().then(async () => {
      await (driver.stop ?? driver.dispose)?.call(driver)
      if (attempt.controller.signal.aborted && (this.stopping || this.records.get(driver) !== attempt)) attempt.state = 'stopped'
    })
  }
  private async disposeLate(driver: any, attempt: Attempt) {
    await attempt.closing?.catch(() => {})
    return attempt.lateClosing ??= Promise.resolve().then(() => (driver.stop ?? driver.dispose)?.call(driver))
  }
  load(driver: any, timeout: number): Promise<boolean> {
    if (this.stopping) return Promise.resolve(false)
    const old = this.records.get(driver)
    if (old?.state === 'loading') return old.result
    if (old?.state === 'ready') return Promise.resolve(true)
    if (old && !old.settled) return Promise.resolve(false)
    const attempt: Attempt = { state: 'loading', settled: false, load: Promise.resolve(), result: Promise.resolve(false), controller: new AbortController() }
    this.records.set(driver, attempt)
    attempt.load = Promise.resolve().then(async () => {
      if (old) { await this.dispose(driver, old); if (old.stoppedDuringLoad) await this.disposeLate(driver, old) }
      if (this.stopping) throw new Error('Connections stopped')
      return driver.load(attempt.controller.signal, { timeoutMs: timeout })
    }).finally(() => { attempt.settled = true })
    attempt.result = within(() => attempt.load, timeout, 'connection initialization').then(() => {
      if (this.stopping || this.records.get(driver) !== attempt) return false
      attempt.state = 'ready'
      return true
    }, () => {
      attempt.state = attempt.settled ? 'failed' : 'timedOut'
      attempt.stoppedDuringLoad ||= !attempt.settled
      attempt.controller.abort()
      void this.dispose(driver, attempt).catch(() => {})
      return false
    })
    void attempt.load.finally(async () => {
      await attempt.result
      if (attempt.stoppedDuringLoad) {
        await this.disposeLate(driver, attempt)
      } else if (this.stopping || attempt.state === 'timedOut') await this.dispose(driver, attempt)
    }).catch(() => {})
    return attempt.result
  }
  async release(driver: any): Promise<void> {
    const attempt = this.records.get(driver)
    if (!attempt) return
    attempt.stoppedDuringLoad ||= !attempt.settled
    attempt.controller.abort()
    await within(() => this.dispose(driver, attempt), 1500, 'driver release')
    if (attempt.settled && attempt.stoppedDuringLoad) await within(() => this.disposeLate(driver, attempt), 1500, 'late driver release')
    if (this.records.get(driver) === attempt) this.records.delete(driver)
  }
  stop(): Promise<void> {
    if (this.closing) return this.closing
    this.stopping = true
    this.closing = (async () => {
      const scope = new ResourceScope('connections')
      for (const [driver, attempt] of this.records) scope.defer(driver.id || 'driver', async () => {
        attempt.stoppedDuringLoad ||= !attempt.settled
        attempt.controller.abort()
        const results = await Promise.allSettled([
          within(() => this.dispose(driver, attempt), 1500, 'connection cancellation'),
          within(() => attempt.load.catch(() => {}), 1500, 'connection acquisition'),
        ])
        const errors = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map(r => r.reason)
        if (attempt.settled && attempt.stoppedDuringLoad) { try { await within(() => this.disposeLate(driver, attempt), 1500, 'late cancellation') } catch (error) { errors.push(error) } }
        if (errors.length) throw new AggregateError(errors, 'Connection stop failed')
      })
      const issues = await scope.close()
      if (issues.length) throw new AggregateError(issues.map(i => i.error), 'Connection cleanup failed')
    })()
    return this.closing
  }
}
