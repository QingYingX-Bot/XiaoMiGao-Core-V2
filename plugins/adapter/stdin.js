/**
 * 标准输入适配器
 *
 * 在终端直接输入指令即可触发插件（等价于一个私聊用户），
 * 机器人发出的消息打印回终端。默认配置里主人的账号就是 stdin:stdin。
 *
 * 仅在 TTY 环境下启用；可用 MIGAO_FORCE_TTY=1 强制开启（管道输入场景）
 */
import readline from 'node:readline/promises'
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'

import { saveAttachment } from '../../lib/core/attachments.js'
import { runtimePaths } from '../../src/bootstrap/paths.js'
import { envFlag } from '../../src/bootstrap/env.js'
import { isSensitiveInput } from '../../lib/core/privacy.js'
import { setTerminalPrompt } from '../../lib/core/log.js'

const safeHistory = msg => typeof msg === 'string' && msg.length <= 2048 && !isSensitiveInput(msg)

Bot.adapter.push(
  new (class stdinAdapter {
    id = 'stdin'
    name = '标准输入'
    path = path.join(Bot.host?.paths?.adapters ?? runtimePaths().adapters, 'stdin') + path.sep
    catimg = file =>
      new Promise(resolve =>
        spawn('catimg', ['-l0', file], { stdio: 'inherit' })
          .on('error', () => (this.catimg = () => {}))
          .on('close', resolve),
      )

    async sendMsg(msg) {
      if (!Array.isArray(msg)) msg = [msg]
      for (let i of msg) {
        if (typeof i != 'object') i = { type: 'text', text: i }

        let file
        if (i.file) {
          file = await Bot.fileType(i)
          if (Buffer.isBuffer(file.buffer)) {
            const temp = Bot.host?.paths?.temp ?? runtimePaths().temp
            const write = (this.filesPending ?? Promise.resolve()).then(() => saveAttachment(temp,file.name,file.buffer))
            this.filesPending = write.catch(() => {})
            file.path = await write
            file.url = `${file.url}\n路径: ${logger.cyan(file.path)}\n网址: ${logger.green(await Bot.fileToUrl(file))}`
          }
        }

        switch (i.type) {
          case 'text':
            if (i.text.match('\n')) i.text = `发送文本: \n${i.text}`
            Bot.makeLog('info', i.text, this.id)
            break
          case 'image':
            await this.catimg(file.path)
            Bot.makeLog('info', `发送图片: ${file.url}`, this.id)
            break
          case 'record':
            Bot.makeLog('info', `发送音频: ${file.url}`, this.id)
            break
          case 'video':
            Bot.makeLog('info', `发送视频: ${file.url}`, this.id)
            break
          case 'file':
            Bot.makeLog('info', `发送文件: ${file.url}`, this.id)
            break
          case 'reply':
          case 'at':
            break
          case 'node':
            Bot.sendForwardMsg(msg => this.sendMsg(msg), i.data)
            break
          default:
            Bot.makeLog('info', i, this.id)
        }
      }
      return { message_id: Date.now().toString(36) }
    }

    recallMsg(message_id) {
      Bot.makeLog('info', `撤回消息: ${message_id}`, this.id)
    }

    async sendFile(file, name = path.basename(file)) {
      return this.sendMsg(segment.file(file, name))
    }

    pickFriend() {
      return {
        sendMsg: msg => this.sendMsg(msg),
        recallMsg: message_id => this.recallMsg(message_id),
        sendFile: (file, name) => this.sendFile(file, name),
        pickMember: function () {
          return this
        },
      }
    }

    /** 确保数据目录存在（运行期间被清理掉也能自愈） */
    async ensureDir() {
      if (this.dirReady) return
      await Bot.mkdir(this.path)
      this.dirReady = true
    }

    /** 记录输入历史（失败只记 debug，不影响正常使用） */
    appendHistory(msg) {
      if (!safeHistory(msg)) return
      this.pending = (this.pending ?? Promise.resolve()).then(async () => {
          await this.ensureDir()
          const target = path.join(this.path, 'history')
          const previous = await fs.readFile(target, 'utf8').catch(error => {
            if (error.code !== 'ENOENT') throw error
            return ''
          })
          const rows = previous.split('\n').filter(line => line && safeHistory(line.replace(/^[0-9a-z]+?:/, '')))
          rows.push(`${Date.now().toString(36)}:${msg}`)
          const tmp = target + '.' + process.pid + '.tmp'
          await fs.writeFile(tmp, rows.slice(-500).join('\n') + '\n', { mode: 0o600, flag: 'wx' })
          await fs.rename(tmp, target)
        })
        .catch(err => {
          this.dirReady = false
          Bot.makeLog('debug', ['写入 stdin 历史失败', err.message], this.id)
        })
    }

    /** 把一行输入包装成私聊消息事件 */
    message(msg) {
      if (!safeHistory(msg)) {
        Bot.makeLog('warn', '已忽略含凭据、多行或过长的终端输入', this.id)
        return
      }
      this.appendHistory(msg)
      const data = {
        bot: Bot[this.id],
        self_id: this.id,
        user_id: this.id,
        post_type: 'message',
        message_type: 'private',
        sender: { user_id: this.id, nickname: this.name },
        message: [{ type: 'text', text: msg }],
        raw_message: msg,
      }
      // Symbol 不参与 JSON 序列化，网络侧伪造的 stdin 事件带不上这个标记
      data[Symbol.for('migao.internal.stdin')] = true
      Bot.makeLog('info', `系统消息: ${safeHistory(msg) ? msg : '[已隐藏]'}`, this.id)
      Bot.em(`${data.post_type}.${data.message_type}`, data)
    }

    stop() {
      this.stopping = true
      this.detachPrompt?.()
      this.signal?.removeEventListener('abort', this.abort)
      this.sdk?.close()
      if (Bot[this.id]?.adapter === this) {
        delete Bot[this.id]
        const index = Bot.uin?.indexOf(this.id) ?? -1
        if (index >= 0) Bot.uin.splice(index, 1)
      }
      return Promise.all([this.pending,this.filesPending])
    }

    async load(signalOrForce) {
      const signal = typeof signalOrForce === 'object' ? signalOrForce : undefined
      if (signal?.aborted || !(process.stdin.isTTY || envFlag('MIGAO_FORCE_TTY') || signalOrForce === true)) return

      await Bot.mkdir(this.path)
      if (signal?.aborted) return
      this.dirReady = true
      const tty = Boolean(process.stdin.isTTY)
      let promptVisible = false
      let promptCleared = false
      let promptClosed = false
      const adapter = this
      const prompt = tty
        ? {
            clear() {
              if (!promptVisible) return
              promptVisible = false
              promptCleared = true
              process.stderr.write('\r\x1b[2K')
            },
            restore() {
              if (!promptCleared) return
              promptCleared = false
              if (adapter.stopping || promptClosed) return
              sdk.prompt(true)
              promptVisible = true
            },
          }
        : null
      this.detachPrompt = () => {
        if (tty && promptVisible) process.stderr.write('\r\x1b[2K')
        promptClosed = true
        promptVisible = false
        promptCleared = false
        if (prompt) setTerminalPrompt(null)
      }
      const sdk = readline
        .createInterface({
          input: process.stdin,
          output: process.stderr,
        })
        .on('history', rows => {
          // readline adds the current line before emitting 'line'.
          for (let i = rows.length - 1; i >= 0; i--)
            if (!safeHistory(rows[i])) rows.splice(i, 1)
        })
        .on('line', data => {
          if (tty) {
            promptVisible = false
            promptCleared = false
          }
          this.message(String(data))
          if (tty && !promptClosed && !this.stopping) {
            sdk.prompt()
            promptVisible = true
          }
        })
        .on('SIGINT', () => {
          // In raw TTY mode readline consumes Ctrl+C instead of delivering an OS signal.
          if (!this.stopping) process.emit('SIGINT', 'SIGINT')
        })
        .on('close', () => {
          this.detachPrompt?.()
          if (this.stopping || signal?.aborted || Bot.stat?.stage === 'stopping') return
          Bot.makeLog('mark', '标准输入已断开（EOF）', this.id)
          this.stop()
        })
      this.sdk = sdk
      this.stopping = false
      this.abort = () => this.stop()
      this.signal = signal
      signal?.addEventListener('abort', this.abort, { once: true })

      Bot[this.id] = {
        adapter: this,
        sdk,

        uin: this.id,
        nickname: this.name,
        version: { id: this.id, name: this.name },

        pickFriend: () => this.pickFriend(),
        get stat() {
          return Bot.stat
        },
        get pickUser() {
          return this.pickFriend
        },
        get pickMember() {
          return this.pickFriend
        },
        get pickGroup() {
          return this.pickFriend
        },

        fl: new Map().set(this.id, {
          user_id: this.id,
          nickname: this.name,
          group_id: this.id,
          group_name: this.name,
        }),
        get gl() {
          return this.fl
        },
        gml: new Map(),
      }
      Bot[this.id].gml.set(this.id, Bot[this.id].fl)

      try {
        Bot[this.id].sdk.history = (await fs.readFile(`${this.path}history`, 'utf8'))
          .split('\n')
          .slice(-Bot[this.id].sdk.historySize - 1, -1)
          .map(i => i.replace(/^[0-9a-z]+?:/, ''))
          .filter(safeHistory)
          .reverse()
      } catch (err) {
        Bot.makeLog('trace', err, this.id)
      }

      if (this.stopping || signal?.aborted) return
      Bot.makeLog('mark', `${this.name}(${this.id}) 已连接，可直接输入指令`, this.id)
      Bot.em(`connect.${this.id}`, { self_id: this.id })

      if (tty) {
        setTerminalPrompt(prompt)
        sdk.setPrompt('> ')
        sdk.prompt()
        promptVisible = true
      }
    }
  })(),
)
