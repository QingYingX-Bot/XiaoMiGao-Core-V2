import EventListener from '../events.js'

export default class noticeEvent extends EventListener {
  constructor() {
    super({ event: 'notice' })
  }

  async execute(e: any) {
    return this.plugins.deal(e).catch(error => { e.__dispatchFailed = true; (globalThis as any).logger?.error(error) })
  }
}
