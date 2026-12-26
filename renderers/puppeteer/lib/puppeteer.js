/**
 * puppeteer 渲染后端
 * 配置外部 WebSocket 端点时连接已有浏览器，否则本地启动
 */
import path from 'node:path'
import fs from 'node:fs/promises'
import timers from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer'
import Renderer from '../../../lib/render/Renderer.js'
import { formatBytes, formatLabel, inspectImage, summarizeImages } from '../../../lib/render/image.js'


import discovery from '../../../src/build/browser-discovery.cjs'
export const { isSnapBrowser } = discovery

/** 浏览器可执行文件的常见名字：chromiumPath 写成目录 / .app 时按这些名字往里找 */
const BROWSER_BINARIES = [
  'Google Chrome for Testing',
  'Google Chrome',
  'Chromium',
  'Microsoft Edge',
  'chrome',
  'chromium',
  'msedge',
  'chrome-headless-shell',
]

/**
 * 把「目录 / .app 包」补全成可执行文件；已是文件或找不到时返回空串。
 *
 * macOS 上 chromiumPath 常被写成 `…/Google Chrome for Testing.app/Contents/MacOS`（目录），
 * 甚至直接写 `.app` 包 —— 这两种都往里找一层。配置只接受文件时，这类写法会被静默忽略、
 * 然后照旧去下载浏览器，用户只会看到「配置没生效」。
 */
export async function resolveBrowserBinary(p) {
  if (!p) return ''
  const isFile = async f => {
    try {
      return (await fs.stat(f)).isFile()
    } catch {
      return false
    }
  }
  /** .app 包和 Contents/MacOS 目录都当作「里面放二进制」的目录 */
  const dirs = [p, path.join(p, 'Contents', 'MacOS')]
  for (const dir of dirs)
    for (const name of BROWSER_BINARIES) {
      const full = path.join(dir, name)
      if (await isFile(full)) return full
    }
  return ''
}

function validScale(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0.01 && value <= 8
}

export default class Puppeteer extends Renderer {
  constructor(config) {
    super({
      id: 'puppeteer',
      type: 'image',
      render: 'screenshot',
    })
    this.browser = false
    this.disposed = false
    this.externalBrowsers = new WeakSet()
    this.lock = false
    this.browserInitPromise = null
    this.shoting = []
    /** 字体自检只做一次 */
    this.fontChecked = false
    /** 截图数达到时重启浏览器，避免生成速度越来越慢 */
    this.restartNum = config.restartNum || 100
    /** 截图次数 */
    this.renderNum = 0
    /** 空闲自动关闭浏览器时间 ms（0 为不自动关闭） */
    this.idleTime = (config.idleTime ?? 30) * 60000
    this.idleTimer = null
    this.config = {
      headless: 'new',
      args: ['--disable-gpu', '--disable-setuid-sandbox', '--no-sandbox', '--no-zygote'],
      ...config,
    }
    /** puppeteer >= 22：'new' 已等价于 true */
    if (this.config.headless === 'new') this.config.headless = true
    /** chromium 其他路径 */
    if (config.chromiumPath)
      this.config.executablePath = config.chromiumPath
    if (config.puppeteerWS)
      this.config.wsEndpoint = config.puppeteerWS
    this.puppeteerTimeout = config.puppeteerTimeout || 0
    this.pageGotoParams = config.pageGotoParams || { timeout: 120000, waitUntil: 'networkidle2' }
    if (this.config.scale !== undefined && !validScale(this.config.scale)) throw Error('Invalid Puppeteer scale')
  }

  /** 初始化 chromium（并发安全） */
  async browserInit() {
    if (this.disposed) throw new Error('Renderer disposed')
    if (this.browserInitPromise) return this.browserInitPromise
    if (this.browser) return this.browser
    this.lock = true
    this.browserInitPromise = this.createBrowser()
    try {
      const browser = await this.browserInitPromise
      if (this.disposed) { await this.stop(browser); throw new Error("Renderer disposed") }
      return browser
    } finally {
      this.browserInitPromise = null
      this.lock = false
    }
  }

  /** 显式路径优先。自动查找跳过 Snap 和常见包装脚本，运行时不安装浏览器。 */
  async resolveExecutable() {
    const isFile = async p => {
      try {
        return (await fs.stat(p)).isFile()
      } catch {
        return false
      }
    }
    const configured = this.config.executablePath
    if (configured) {
      /** 配置也可能是目录 / .app（macOS 常见写法）：补全成可执行文件再用 */
      const resolved = (await isFile(configured)) ? configured : await resolveBrowserBinary(configured)
      if (resolved) {
        if (await isSnapBrowser(resolved))
          Bot.makeLog(
            'warn',
            `配置的浏览器是 snap 版（${resolved}）：snap 沙箱常导致截图缺内容/白屏\n` +
              '  建议换成系统版 Chrome/Chromium，或在 config/renderers/puppeteer.yaml 里把 chromiumPath 指到别的浏览器',
            'Render',
          )
        else
          Bot.makeLog(
            'info',
            resolved === configured
              ? `使用配置的浏览器 · ${configured}`
              : `使用配置的浏览器 · ${resolved}（由 ${configured} 补全）`,
            'Render',
          )
        return resolved
      }
      Bot.makeLog(
        'warn',
        `配置的 chromiumPath 用不了：${configured}\n` +
          '  这里要指向浏览器可执行文件本身，macOS 上形如\n' +
          '  …/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing\n' +
          '  已忽略该配置，继续自动选择；找不到时请手动安装',
        'Render',
      )
    }

    const found = discovery.findBrowser()
    if (found) return found
    try {
      const cached = puppeteer.executablePath()
      if (discovery.usable(cached)) return cached
    } catch {}

    Bot.makeLog('warn', '未找到浏览器，请显式安装或设置 chromiumPath', 'Render')
    return ''
  }

  /**
   * 中文字体 / emoji 字体自检
   *
   * 缺字体时截图里只会出现方块，不报任何错（插件的 👑 / 💬 就这样变成过豆腐块），
   * 所以在启动浏览器时提醒一次。
   */
  async checkFonts() {
    if (process.platform !== 'linux' || this.fontChecked) return
    const { execSync } = await import('node:child_process')
    const has = cmd => {
      try {
        return Boolean(execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim())
      } catch {
        return false
      }
    }
    if (!has('command -v fc-list')) return
    this.fontChecked = true

    const missing = []
    if (!has('fc-list :lang=zh | head -1')) missing.push(['中文字体', 'fonts-noto-cjk'])
    if (!has('fc-list | grep -i emoji | head -1')) missing.push(['emoji 字体', 'fonts-noto-color-emoji'])
    if (!missing.length) return

    Bot.makeLog(
      'warn',
      `系统缺少${missing.map(i => i[0]).join(' / ')}，截图里会显示成方块（不会报错）\n` +
        `  Debian/Ubuntu：apt-get install -y ${missing.map(i => i[1]).join(' ')}\n` +
        '  CentOS/RHEL：yum install -y google-noto-sans-cjk-fonts google-noto-color-emoji-fonts',
      'Render',
    )
  }

  async createBrowser() {
    await this.checkFonts()
    const headless = this.config.headless === true || this.config.headless === 'new'
    const execPath = this.config.wsEndpoint ? '' : await this.resolveExecutable()
    if (!execPath && !this.config.wsEndpoint) throw Error('未找到可用的非 Snap 浏览器，请设置 chromiumPath')
    if (execPath) this.config.executablePath = execPath
    const info = [
      `程序 ${execPath || '默认'}`,
      `模式 ${headless ? 'headless' : '有界面'}`,
      this.config.wsEndpoint ? `指定端点 ${this.config.wsEndpoint}` : '',
      `参数 ${(this.config.args || []).join(' ')}`,
      this.config.userDataDir ? `数据目录 ${this.config.userDataDir}` : '',
      `截图 ${this.restartNum} 次后重启 · 空闲 ${this.idleTime / 60000} 分钟关闭`,
    ]
      .filter(Boolean)
      .join('\n  ')
    Bot.makeLog('info', `Chromium 启动中\n  ${info}`, 'Render')

    let connectFlag = false
    if (this.config.wsEndpoint) {
      this.browser = await puppeteer.connect({ browserWSEndpoint: this.config.wsEndpoint })
      this.externalBrowsers.add(this.browser)
      connectFlag = true
    }

    if (!this.browser || !connectFlag) {
      // Puppeteer owns temporary profiles. Never remove a shared directory or a user profile.
      const config = this.config
      const launchStart = Date.now()
      this.browser = await puppeteer.launch(config).catch(err => {
        const errMsg = err.toString()
        Bot.makeLog('error', `Chromium 启动失败 · ${errMsg}`, 'Render')
        if (errMsg.includes('Could not find Chromium'))
          Bot.makeLog('error', '未找到 Chromium，可在 config/renderers/puppeteer.yaml 指定 chromiumPath，或执行 node node_modules/puppeteer/install.js', 'Render')
        else if (errMsg.includes('cannot open shared object file')) Bot.makeLog('error', '缺少 Chromium 运行库', 'Render')
      })
      if (this.browser) {
        const version = await this.browser.version().catch(() => '未知版本')
        Bot.makeLog(
          'mark',
          `Chromium 已启动 · ${version} · 用时 ${Date.now() - launchStart}ms · 端点 ${this.browser.wsEndpoint()}`,
          'Render',
        )
      }
    }

    if (!this.browser) {
      Bot.makeLog('error', 'Chromium 不可用，图片渲染功能已停用', 'Render')
      return false
    }

    if (this.disposed) { await this.stop(this.browser); throw new Error('Renderer disposed') }

    this.browser.on('disconnected', this.onDisconnected)
    return this.browser
  }

  /**
   * 截图
   * @param name 保存目录名
   * @param data 模板参数
   * @param data.tplFile 模板路径，必传
   * @param data.saveId 生成 html 名称，为空用 name 代替
   * @param data.imgType 图片类型：jpeg/png
   * @param data.quality 图片质量 0-100（jpeg）
   * @param data.omitBackground 背景透明
   * @param data.path 截图保存路径（不传则不落盘）
   * @param data.multiPage 是否分页截图
   * @param data.multiPageHeight 分页高度，默认 4000
   * @param data.pageGotoParams 页面 goto 参数
   * @return Buffer | Buffer[]，不做 segment 包裹
   */
  async screenshot(name, data = {}) {
    return Renderer.withTpl(name, data, () => this.captureScreenshot(name, data))
  }

  /** 执行已取得模板路径锁的截图 */
  async captureScreenshot(name, data = {}) {
    const browser = await this.browserInit()
    if (!browser) return false
    this.resetIdleTimer()
    const pageHeight = data.multiPageHeight || 4000

    const savePath = this.dealTpl(name, data)
    if (!savePath) return false

    let buff = ''
    const start = Date.now()
    const ret = []
    let page
    this.shoting.push(name)

    const puppeteerTimeout = this.puppeteerTimeout
    let overtime
    if (puppeteerTimeout > 0)
      overtime = setTimeout(() => {
        if (this.browser === browser) {
          logger.error(`[图片生成][${name}] 截图超时，当前等待队列：${this.shoting.join(',')}`)
          this.scheduleRestart(true)
        }
      }, puppeteerTimeout)

    try {
      page = await browser.newPage()
      const scale = data.scale ?? this.config.scale
      if (scale !== undefined && !validScale(scale)) throw Error('Invalid Puppeteer scale')
      if (scale !== undefined) {
        const current = page.viewport() || { width: 800, height: 600 }
        await page.setViewport({
          width: data.viewport?.width ?? current.width,
          height: data.viewport?.height ?? current.height,
          deviceScaleFactor: scale,
        })
      }
      const pageGotoParams = { ...this.pageGotoParams, ...data.pageGotoParams }
      await page.goto(pathToFileURL(path.resolve(savePath)).href, pageGotoParams)
      const body = (await page.$('#container')) || (await page.$('body'))

      const boundingBox = await body.boundingBox()
      let num = 1

      const randData = {
        type: data.imgType || 'jpeg',
        omitBackground: data.omitBackground || false,
        quality: data.quality || 90,
        path: data.path || '',
      }

      if (data.multiPage) {
        randData.type = 'jpeg'
        num = Math.round(boundingBox.height / pageHeight) || 1
      }
      if (data.imgType === 'png') delete randData.quality

      if (!data.multiPage) {
        buff = await body.screenshot(randData)
        if (!Buffer.isBuffer(buff)) buff = Buffer.from(buff)
        this.renderNum++
        const info = inspectImage(buff, randData.type)
        const dims = info.width && info.height ? ` ${info.width}×${info.height}` : ''
        Bot.makeLog(
          'debug',
          `生成图片 · ${name} · ${formatLabel(info.format)}${dims} · ${formatBytes(buff.length)} · ${Date.now() - start}ms · 本次进程累计第 ${this.renderNum} 张`,
          'Render',
        )
        ret.push(buff)
      } else {
        if (num > 1)
          await page.setViewport({
            width: boundingBox.width,
            height: pageHeight + 100,
            ...(scale === undefined ? {} : { deviceScaleFactor: scale }),
          })
        for (let i = 1; i <= num; i++) {
          if (i !== 1 && i === num)
            await page.setViewport({
              width: boundingBox.width,
              height: parseInt(String(boundingBox.height), 10) - pageHeight * (num - 1),
              ...(scale === undefined ? {} : { deviceScaleFactor: scale }),
            })
          if (i !== 1 && i <= num) await page.evaluate(h => window.scrollBy(0, h), pageHeight)

          if (num === 1) buff = await body.screenshot(randData)
          else buff = await page.screenshot(randData)
          if (!Buffer.isBuffer(buff)) buff = Buffer.from(buff)
          if (num > 2) await timers.setTimeout(200)

          this.renderNum++
          Bot.makeLog('debug', `长图分页 ${i}/${num} · ${(buff.length / 1024).toFixed(2)}KB`, 'Render')
          ret.push(buff)
        }
        if (num > 1) {
          const summary = summarizeImages(ret, randData.type)
          const dims = summary.width && summary.height ? ` ${summary.width}×${summary.height}` : ''
          Bot.makeLog(
            'debug',
            `生成长图 · ${name} · ${num} 页 · ${formatLabel(summary.format)}${dims} · 共 ${formatBytes(summary.bytes)} · 页面高 ${Math.round(boundingBox.height)}px · ${Date.now() - start}ms`,
            'Render',
          )
        }
      }
    } catch (err) {
      Bot.makeLog('error', `图片渲染失败 · ${name} · ${err.message || err}`, 'Render')
      /** 关闭浏览器 */
      if (this.browser === browser) this.scheduleRestart(true)
      return false
    } finally {
      if (page) await page.close().catch(err => logger.error(err))
      if (overtime) clearTimeout(overtime)
      const index = this.shoting.indexOf(name)
      if (index !== -1) this.shoting.splice(index, 1)
      if (this.browser === browser) this.resetIdleTimer()
    }

    if (ret.length === 0 || !ret[0]) {
      Bot.makeLog('error', `图片内容为空 · ${name}`, 'Render')
      return false
    }

    if (this.browser === browser) this.scheduleRestart()
    return data.multiPage ? ret : ret[0]
  }

  /** 断开连接时重启浏览器 */
  onDisconnected = () => this.scheduleRestart(true)

  /** 空闲超时自动关闭浏览器，下次截图时自动重启 */
  resetIdleTimer() {
    if (!this.idleTime || this.config.wsEndpoint || !this.browser?.close) return
      if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!this.browser?.close) return
      if (this.shoting.length || this.lock) {
        this.resetIdleTimer()
        return
      }
      Bot.makeLog('mark', `空闲 ${this.idleTime / 60000} 分钟，关闭 Chromium 释放内存（下次截图自动启动）`, 'Render')
      this.stop().catch(error => Bot.makeLog('error', ['Chromium 空闲关闭失败', error], 'Render'))
    }, this.idleTime)
    this.idleTimer.unref?.()
  }

  /** 重启 */
  scheduleRestart(force = false) {
    void Promise.resolve(this.restart(force)).catch(error => Bot.makeLog('error', ['Browser restart failed', error], 'Render'))
  }

  restart(force = false) {
    if (this.disposed) return Promise.reject(new Error('Renderer disposed'))
    if (this.restartPromise) return this.restartPromise
    if (!this.browser?.close || this.lock) return
    if (!force && (this.renderNum % this.restartNum !== 0 || this.shoting.length > 0)) return
    const hadIdleTimer = Boolean(this.idleTimer)
    this.restartPromise = this.stop().then(async () => {
      if (this.disposed) return false
      const browser = await this.browserInit()
      if (hadIdleTimer) this.resetIdleTimer()
      return browser
    }).finally(() => { this.restartPromise = null })
    return this.restartPromise
  }

  /**
   * 关闭浏览器实例（不传则关当前实例）
   *
   * browser.close() 自己会触发 disconnected，而监听器 onDisconnected 就是 restart(true)：
   * 不先摘掉它，退出/空闲关闭的过程中会再拉起一个新的 Chromium。
   */
  async dispose() {
    this.disposed = true
    if (this.browserInitPromise) await this.browserInitPromise.catch(() => {})
    if (this.restartPromise) await this.restartPromise.catch(() => {})
    await this.stop()
  }

  async stop(browser = this.browser) {
    if (this.browser === browser) {
      this.browser = false
      this.shoting.length = 0
      if (this.idleTimer) clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (!browser?.close) return
    /** Browser 只有 on / off，没有 removeListener（用旧 API 会抛错，导致浏览器永远关不掉） */
    if (typeof browser.off === 'function') browser.off('disconnected', this.onDisconnected)
    try {
      if (this.externalBrowsers.has(browser)) browser.disconnect()
      else await browser.close()
    } catch (err) {
      Bot.makeLog('error', `Chromium 关闭错误 · ${err.message || err}`, 'Render')
      throw err
    }
  }
}
