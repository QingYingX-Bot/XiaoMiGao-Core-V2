import EventListener from '../events.js'

export default class messageEvent extends EventListener {
  constructor() {
    super({ event: 'message' })
  }

  async execute(e: any) {
    return this.plugins.deal(e).catch(error => { e.__dispatchFailed = true; (globalThis as any).logger?.error(error) })
  }
}
