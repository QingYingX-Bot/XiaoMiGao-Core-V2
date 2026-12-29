import { createHash } from 'node:crypto'
import { isSensitiveText } from '../core/privacy.js'

export const hash = (data: any) => createHash('sha256').update(data).digest('hex')
export const parserVersion = 2
const secret = /^(auth_?token|access_?token|refresh_?token|authorization|app_?secret|cookie|password|secret|token|file_info|ticket|randstr|qimei|sig|auth_key|rkey|signature)$/i

/** Normalize camelCase keys without imposing platform-specific field names. */
export function canonical(value: any) {
  function walk(x: any): any {
    if (Array.isArray(x)) return x.map(walk)
    if (!x || typeof x !== 'object') return x
    const out = Object.create(null)
    for (const [key, item] of Object.entries(x)) {
      const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
      if (normalized === key || !(normalized in out)) out[normalized] = walk(item)
    }
    return out
  }
  return walk(value)
}

export function snapshot(value: any) {
  const chunks: string[] = []
  function scan(node: any) {
    if (node && typeof node === 'object')
      for (const [key, item] of Object.entries(node)) {
        if (typeof item === 'string' && /^(content|text|raw_?message)$/i.test(key)) chunks.push(item)
        else scan(item)
      }
  }
  scan(value)
  const sensitive = isSensitiveText(chunks.join(''))
  const redacted = new Set()
  const json = JSON.stringify(value, (key, item) => {
    if (secret.test(key) || (sensitive && typeof item === 'string' && /^(content|text|raw_?message)$/i.test(key))) {
      redacted.add(key)
      return secret.test(key) ? undefined : '[redacted]'
    }
    if (typeof item === 'bigint') return String(item)
    if (typeof Buffer !== 'undefined' && (Buffer.isBuffer(item) || ArrayBuffer.isView(item))) {
      redacted.add('binary')
      return `[binary ${(item as any).byteLength ?? (item as any).length ?? 0}B]`
    }
    if (item && typeof item === 'object' && (item as any).type === 'Buffer' && Array.isArray((item as any).data)) {
      redacted.add('binary')
      return `[binary ${(item as any).data.length}B]`
    }
    if (typeof item !== 'string') return item
    if (/^(?:auth_token|access_token|authorization|appsecret)=/i.test(item) || isSensitiveText(item)) {
      redacted.add('credential')
      return '[redacted]'
    }
    if (/url|avatar|preview|logo/i.test(key) && /[?&](?:token|auth_key|rkey|sign|signature|access_token|auth_token|key)=/i.test(item)) {
      redacted.add('signed_url')
      return item.split('?')[0]
    }
    return item
  })
  return { raw: JSON.parse(json), redacted: [...redacted] }
}

export function mediaType(attachment: any) {
  const mime = String(attachment?.content_type || attachment?.contentType || '').toLowerCase().split(';')[0]
  if (mime === 'voice' || mime.startsWith('audio/')) return 'voice'
  if (mime === 'image/gif') return 'gif'
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  return mime === 'file' || mime.startsWith('application/') ? 'file' : 'unknown_attachment'
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
const emoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u
const textToken = /<@!?([^>]+)>|<#([^>]+)>|https?:\/\/[^\s<>]+/gu

export function classicLength(text: any) {
  let count = 0
  for (const codepoint of String(text ?? '')) {
    if (!/[\s\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/u.test(codepoint)) count++
  }
  return count
}

function normalizePartType(type: any) {
  const value = String(type ?? '').toLowerCase()
  if (['text', 'mention', 'mention_all', 'face', 'animated_face', 'image', 'gif', 'voice', 'video', 'file', 'link', 'channel_link', 'reply', 'forward', 'card', 'embed', 'parallel', 'unknown'].includes(value)) return value
  if (['at', 'at_user'].includes(value)) return 'mention'
  if (['at_all', 'everyone'].includes(value)) return 'mention_all'
  if (['record', 'audio'].includes(value)) return 'voice'
  if (['ark', 'miniapp'].includes(value)) return 'card'
  if (['url'].includes(value)) return 'link'
  return value || 'unknown'
}

/** Parse an adapter-neutral event or message projection. */
const scalar = (value: any): any => {
  if (value == null || typeof value === 'string' || typeof value === 'number') return value
  if (typeof value === 'boolean') return +value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}
export function parseEvent(event: any, version: any = parserVersion) {
  const f = Object.fromEntries(
    'text_chars visible_chars content_weight text_parts emoji_count face_count animated_face_count image_count gif_count voice_count voice_duration_ms video_count video_duration_ms file_count file_bytes link_count mention_count mention_all_count reply_count forward_count card_count unknown_count'
      .split(' ')
      .map((key) => [key, 0]),
  )
  const parts: any[] = []
  const types = new Set<any>()
  let plain = ''
  let unknown = false

  function add(type: any, fields: any = {}, role: any = 'body', parent: any = null) {
    const part = {
      ...fields,
      platform_type: scalar(fields.platform_type ?? fields.platformType ?? null),
      source_msg_idx: scalar(fields.source_msg_idx ?? fields.sourceMsgIdx ?? null),
      raw_markup: scalar(fields.raw_markup ?? fields.rawMarkup ?? null),
      part_type: type,
      content_role: role,
      parent,
      part_index: parts.length,
      part_path: (parent ? parent.part_path + '.' : '') + parts.length,
    }
    parts.push(part)
    if (type.startsWith('unknown')) unknown = true
    if (role !== 'body') return part
    if (type !== 'reply') types.add(type)
    if (type === 'text' || type === 'link') {
      const text = String(part.text ?? '')
      plain += text
      f.text_parts++
      if (version >= 2) f.content_weight += classicLength(text)
      for (const { segment } of segmenter.segment(text)) {
        if (!segment.replace(/[\s\u200B-\u200D\uFEFF]/gu, '')) continue
        f.visible_chars++
        if (version === 1) f.content_weight++
        if (emoji.test(segment)) f.emoji_count++
        else f.text_chars++
      }
    } else if (type !== 'reply' || version >= 2) f.content_weight++
    const counter = ({
      mention: 'mention_count', mention_all: 'mention_all_count', face: 'face_count',
      animated_face: 'animated_face_count', image: 'image_count', gif: 'gif_count',
      voice: 'voice_count', video: 'video_count', file: 'file_count', link: 'link_count',
      channel_link: 'link_count', reply: 'reply_count', forward: 'forward_count',
      card: 'card_count', embed: 'card_count', unknown: 'unknown_count', unknown_attachment: 'unknown_count',
    } as Record<string, string>)[String(type)]
    if (counter && counter in f) f[counter]++
    if (part.attachment) {
      if (type === 'file') f.file_bytes += Number(part.attachment.size) || 0
      if (['voice', 'video'].includes(type)) f[type + '_duration_ms'] += Number(part.attachment.duration_ms) || 0
    }
    return part
  }

  function visit(input: any, role: any = 'body', parent: any = null, depth: any = 0) {
    if (input == null) return
    if (typeof input === 'string') input = { type: 'text', text: input }
    if (typeof input !== 'object') return add('unknown', {}, role, parent)
    if (depth > 32) return add('unknown', {}, role, parent)
    const type = normalizePartType(input.type)
    const data = input.data && typeof input.data === 'object' ? input.data : input
    const children = input.children ?? input.elements ?? data.children ?? data.elements
    const base = {
      platform_type: scalar(input.platform_type ?? input.platformType ?? null),
      source_msg_idx: scalar(input.source_msg_idx ?? input.sourceMsgIdx ?? null),
      raw_markup: scalar(input.raw_markup ?? input.rawMarkup ?? null),
    }
    if (type === 'reply') {
      const part = add('reply', { ...base, ...input }, role, parent)
      for (const child of Array.isArray(children) ? children : []) visit(child, 'quoted', part, depth + 1)
      return
    }
    if (type === 'forward') {
      const part = add('forward', { ...base, ...input }, role, parent)
      for (const child of Array.isArray(children) ? children : []) visit(child, 'forwarded', part, depth + 1)
      return
    }
    if (type === 'parallel') {
      const part = add('parallel', { ...base, ...input }, role, parent)
      for (const child of Array.isArray(children) ? children : []) visit(child, role, part, depth + 1)
      return
    }
    const text = String(input.text ?? data.text ?? '')
    if (type === 'text') {
      const part = add('text', { ...base, ...input, text }, role, parent)
      if (role === 'body' && !children) return part
      for (const child of Array.isArray(children) ? children : []) visit(child, 'nested', part, depth + 1)
      return part
    }
    if (type === 'link' || type === 'channel_link') {
      const part = add(type, { ...base, ...input, text: text || String(input.url ?? data.url ?? '') }, role, parent)
      return part
    }
    if (type === 'mention' || type === 'mention_all') {
      const target = input.target ?? data.target ?? null
      const id = input.id ?? input.qq ?? data.id ?? data.qq ?? target?.id ?? 'all'
      return add(type, { ...base, ...input, id: String(id), target, text: text || undefined }, role, parent)
    }
    if (['face', 'animated_face'].includes(type)) {
      return add(type, { ...base, ...input, face_id: scalar(input.id ?? data.id ?? null), face_type: scalar(input.faceType ?? input.face_type ?? null) }, role, parent)
    }
    if (['image', 'gif', 'voice', 'video', 'file', 'unknown_attachment'].includes(type)) {
      const attachment = input.attachment ?? data.attachment ?? {
        content_type: input.content_type ?? input.contentType ?? data.content_type ?? data.contentType,
        filename: input.filename ?? input.name ?? data.filename ?? data.name,
        size: input.size ?? data.size,
        width: input.width ?? data.width,
        height: input.height ?? data.height,
        duration_ms: input.duration_ms ?? data.duration_ms,
        url: input.url ?? input.file ?? data.url ?? data.file,
      }
      return add(type, { ...base, ...input, attachment }, role, parent)
    }
    if (type === 'card' || type === 'embed') return add(type, { ...base, ...input, data: input.data ?? data }, role, parent)
    const part = add(type, { ...base, ...input, text: text || undefined }, role, parent)
    for (const child of Array.isArray(children) ? children : []) visit(child, 'nested', part, depth + 1)
    return part
  }

  const inputParts = [...(event?.message?.parts ?? event?.parts ?? [])]
  const content = String(event?.message?.content ?? event?.content ?? '')
  if ((event?.message?.replyTo != null || event?.message?.replyIndex != null) && !inputParts.some(part => normalizePartType(part?.type) === 'reply'))
    inputParts.unshift({ type: 'reply', id: event.message.replyTo, index: event.message.replyIndex })
  if (inputParts.length) {
    for (const part of inputParts) visit(part)
  } else if (content) {
    let cursor = 0
    for (const match of content.matchAll(textToken)) {
      if (match.index > cursor) visit({ type: 'text', text: content.slice(cursor, match.index) })
      if (match[1]) visit({ type: 'mention', id: match[1] })
      else if (match[2]) visit({ type: 'channel_link', text: match[0], channel_id: match[2] })
      else visit({ type: 'link', text: match[0], url: match[0] })
      cursor = match.index + match[0].length
    }
    if (cursor < content.length) visit({ type: 'text', text: content.slice(cursor) })
  } else {
    add('unknown')
  }

  const primary = types.size > 1 ? 'mixed' : [...types][0] || 'unknown'
  Object.assign(f, {
    is_command: +/^\s*(?:<@[^>]+>\s*)?[#＃/]/.test(content || plain),
    is_pure_image: +(types.size > 0 && [...types].every((type) => ['image', 'gif'].includes(type))),
    is_pure_emoji: +(!f.text_chars && !!(f.face_count + f.animated_face_count + f.emoji_count) && [...types].every((type) => ['text', 'face', 'animated_face'].includes(type))),
    is_mixed: +(primary === 'mixed'),
  })
  return { parts, f, primary, plain, unknown }
}

export function period(range: any = 'month', today: any) {
  if (/^\d{4}-\d\d-\d\d$/.test(range)) return [range, range]
  const date = new Date(today + 'T00:00:00Z')
  if (range === 'total') return ['0001-01-01', today]
  if (range === 'year') return [today.slice(0, 4) + '-01-01', today]
  if (range === 'month') return [today.slice(0, 7) + '-01', today]
  if (range === 'lastMonth') {
    date.setUTCDate(0)
    const end = date.toISOString().slice(0, 10)
    return [end.slice(0, 7) + '-01', end]
  }
  const n = range === 'week' ? (date.getUTCDay() + 6) % 7 : range === 'yesterday' ? 1 : typeof range === 'number' ? range - 1 : 0
  date.setUTCDate(date.getUTCDate() - n)
  const start = date.toISOString().slice(0, 10)
  return [start, range === 'yesterday' ? start : today]
}
