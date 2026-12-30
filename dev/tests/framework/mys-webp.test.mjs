import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { convertMysWebpReply, isMysPluginSource } from '../../../lib/core/mys-webp.js'
import { detectImageFormat } from '../../../lib/render/image.js'
import { validateConfig } from '../../../lib/core/config/validate.js'

const png = await sharp({
  create: { width: 8, height: 6, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } }
}).png().toBuffer()
const jpeg = await sharp({
  create: { width: 8, height: 6, channels: 3, background: { r: 10, g: 20, b: 30 } }
}).jpeg().toBuffer()

test('Mys-plugin PNG reply images convert to WebP without touching other segments', async () => {
  const converted = await convertMysWebpReply({ type: 'image', file: png, name: 'card.png' }, 80)
  assert.equal(detectImageFormat(converted.file), 'webp')
  assert.equal(converted.name, 'card.webp')
  const parts = await convertMysWebpReply([
    { type: 'image', file: png },
    { type: 'text', text: '正文' },
    { type: 'image', file: jpeg, name: 'card.jpg' }
  ])
  assert.equal(detectImageFormat(parts[0].file), 'webp')
  assert.deepEqual(parts[1], { type: 'text', text: '正文' })
  assert.equal(parts[2].file, jpeg)
  assert.equal(await convertMysWebpReply('普通文本'), '普通文本')
})

test('Mys-plugin source detection and compat config validation', () => {
  assert.equal(isMysPluginSource({ logPluginKey: 'Mys-plugin' }), true)
  assert.equal(isMysPluginSource({ logPluginKey: 'Mys-plugin/apps/help.js' }), true)
  assert.equal(isMysPluginSource({ logPluginKey: 'QQBot-Plugin' }), false)
  assert.equal(isMysPluginSource({}), false)
  assert.doesNotThrow(() => validateConfig('compat', { yunzai: { mysWebp: true, mysWebpQuality: 90 } }, 'test'))
  assert.throws(() => validateConfig('compat', { yunzai: { mysWebpQuality: 101 } }, 'test'))
})

test('PluginsLoader reply wrapper converts only Mys-plugin PNG images', async () => {
  const { PluginsLoader } = await import('../../../lib/core/loader.js')
  const loader = new PluginsLoader()
  const send = async (logPluginKey) => {
    let sent
    const event = {
      self_id: '1',
      user_id: 'u',
      message_type: 'private',
      isPrivate: true,
      logPlugin: logPluginKey,
      logPluginKey,
      reply: async (value) => {
        sent = value
        return { message_id: 'm' }
      }
    }
    loader.reply(event)
    await event.reply({ type: 'image', file: png, name: 'card.png' })
    return sent
  }
  const mys = await send('Mys-plugin')
  assert.equal(detectImageFormat(mys.file), 'webp')
  assert.equal(mys.name, 'card.webp')
  const other = await send('Other-plugin')
  assert.equal(other.file, png)
  assert.equal(other.name, 'card.png')
})
