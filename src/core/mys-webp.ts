import { detectImageFormat } from '../render/image.js'

let sharpPromise: Promise<any> | undefined

function loadSharp() {
  return (sharpPromise ??= import('sharp').then((module) => module.default))
}

export function isMysPluginSource(event: any): boolean {
  const key = String(event?.logPluginKey ?? '').trim()
  return key === 'Mys-plugin' || key.startsWith('Mys-plugin/')
}

function asPngBuffer(value: any): Buffer | undefined {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  if (typeof value === 'string') {
    const data = /^data:image\/png;base64,(.+)$/i.exec(value)?.[1]
    const base64 = data ?? /^base64:\/\/(.+)$/i.exec(value)?.[1]
    if (base64) return Buffer.from(base64, 'base64')
  }
  return undefined
}

function imageSegmentFile(segment: any): any {
  if (segment?.type === 'image') return segment.file ?? segment.data?.file
  if (segment?.data?.type === 'image') return segment.data.file
  return undefined
}

function replaceImageFile(segment: any, file: Buffer): any {
  const next = { ...segment }
  if (Object.hasOwn(segment, 'file')) {
    next.file = file
    if (typeof next.name === 'string') next.name = next.name.replace(/\.png$/i, '.webp')
  }
  if (segment?.data && typeof segment.data === 'object' && Object.hasOwn(segment.data, 'file')) {
    next.data = { ...segment.data, file }
    if (typeof next.data.name === 'string') next.data.name = next.data.name.replace(/\.png$/i, '.webp')
  }
  return next
}

async function convertSegment(segment: any, quality: number): Promise<any> {
  const file = imageSegmentFile(segment)
  const buffer = asPngBuffer(file)
  if (!buffer || detectImageFormat(buffer) !== 'png') return segment
  try {
    const sharp = await loadSharp()
    const webp = await sharp(buffer).webp({ quality }).toBuffer()
    return replaceImageFile(segment, webp)
  } catch {
    // 转码失败时保留原图，不能因为兼容增强阻塞正常发送。
    return segment
  }
}

/** Mys-plugin 的回复图片在发送前转成 WebP；只处理 PNG，其他格式原样返回。 */
export async function convertMysWebpReply(msg: any, quality = 90): Promise<any> {
  const normalized = Number.isInteger(quality) && quality >= 1 && quality <= 100 ? quality : 90
  if (Array.isArray(msg)) return Promise.all(msg.map((part) => convertSegment(part, normalized)))
  return convertSegment(msg, normalized)
}
