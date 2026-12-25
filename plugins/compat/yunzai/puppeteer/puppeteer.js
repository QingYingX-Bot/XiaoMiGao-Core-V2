/**
 * 兼容层：云崽接口；旧插件以 `../../lib/puppeteer/puppeteer.js` 导入（lib/ 下为构建生成的转发文件）
 *
 * 截图相关接口走框架的多后端调度（screenshot / screenshots / render / browserInit …），
 * 其余渲染器接口（createBrowser 等）转发给当前后端，
 * 免得插件报 `puppeteer.xxx is not a function`。
 */
import renderService from '../../../../lib/core/render/index.js'

export default new Proxy(renderService, {
  get(target, prop) {
    if (prop in target) return Reflect.get(target, prop)
    const backend = target.backend
    const value = backend?.[prop]
    if (typeof value !== 'function') return value
    return (...args) => {
      if (target.isStopping) throw new Error('Renderer service stopped')
      return value.apply(backend, args)
    }
  },
})
