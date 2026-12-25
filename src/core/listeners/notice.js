import EventListener from '../../../lib/core/events.js'

export default class noticeEvent extends EventListener {
  constructor() {
    super({ event: 'notice' })
  }

  async execute(e) {
    return this.plugins.deal(e).catch(error => { e.__dispatchFailed = true; globalThis.logger?.error(error) })
  }
}
