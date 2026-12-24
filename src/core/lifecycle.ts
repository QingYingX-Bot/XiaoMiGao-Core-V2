import { ResourceScope, within, type CleanupIssue } from './resource-scope.js'

export type LifecycleState = 'created' | 'starting' | 'ready' | 'stopping' | 'stopped' | 'failed'
export class Lifecycle {
  state: LifecycleState = 'created'
  stage = ''
  readonly resources = new ResourceScope('framework', 15000)
  issues: CleanupIssue[] = []
  private startup?: Promise<void>
  private shutdown?: Promise<CleanupIssue[]>
  get signal(): AbortSignal { return this.resources.signal }
  start(work: () => Promise<void>): Promise<void> {
    if (this.state === 'stopping' || this.state === 'stopped')
      return Promise.reject(new Error('Lifecycle cannot restart in process'))
    if (this.startup) return this.startup
    if (this.state !== 'created') return Promise.reject(new Error('Lifecycle cannot restart in process'))
    this.state = 'starting'
    this.startup = Promise.resolve().then(() => { this.signal.throwIfAborted(); return work() }).then(() => {
      this.signal.throwIfAborted()
      this.state = 'ready'
      this.stage = ''
    }).catch(async error => {
      if (!this.shutdown) {
        this.state = 'failed'
        this.recordIssues(await this.resources.close())
      }
      throw error
    })
    return this.startup
  }
  async step(name: string, start: () => Promise<unknown>, stop: () => unknown | Promise<unknown>) {
    this.signal.throwIfAborted()
    this.stage = name
    // Register before acquisition so partially initialized stages are also reclaimed.
    this.resources.defer(name, stop)
    await start()
    if (this.signal.aborted) {
      // A timed-out startup can finish after cleanup. Reclaim its late resources.
      try { if (this.resources.isClosing) await within(stop, 2000, name) }
      catch (error) { this.issues.push({ owner: 'late-startup', resource: name, error }) }
      this.signal.throwIfAborted()
    }
  }
  private recordIssues(issues: CleanupIssue[]) {
    for (const issue of issues) if (!this.issues.includes(issue)) this.issues.push(issue)
  }
  stop(): Promise<CleanupIssue[]> {
    if (this.shutdown) return this.shutdown
    this.state = 'stopping'
    this.shutdown = Promise.resolve().then(async () => {
      if (this.startup) {
        try { await within(() => this.startup!, 2000, 'startup drain') }
        catch (error) {
          if ((error as Error)?.message?.startsWith('Cleanup deadline'))
            this.issues.push({ owner: 'framework', resource: 'startup drain', error })
        }
      }
      this.recordIssues(await this.resources.close())
      this.state = 'stopped'
      this.stage = ''
      return this.issues
    })
    this.resources.controller.abort()
    return this.shutdown
  }
}
