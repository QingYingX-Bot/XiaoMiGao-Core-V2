import EventListener from '../events.js'

export default class requestEvent extends EventListener {
  constructor() {
    super({ event: 'request' })
  }

  async execute(e: any) {
    return this.plugins.deal(e).catch(error => { e.__dispatchFailed = true; (globalThis as any).logger?.error(error) })
  }
}
