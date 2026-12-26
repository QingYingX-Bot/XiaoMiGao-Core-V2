export interface ImageInfo {
  format: string
  width?: number
  height?: number
}

export interface ImageSummary extends ImageInfo {
  pages: number
  bytes: number
}

function asBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  return Buffer.alloc(0)
}

function normalizeFormat(format: unknown): string {
  return String(format || 'unknown').toLowerCase()
}

export function detectImageFormat(buffer: Buffer): string | undefined {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png'
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg'
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  if (buffer.length >= 6 && buffer.toString('ascii', 0, 3) === 'GIF') return 'gif'
  return undefined
}

function pngDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  if (buffer.length < 24) return undefined
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

function jpegDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  let offset = 2
  while (offset + 9 <= buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1
      continue
    }
    let marker = buffer[offset + 1]
    while (marker === 0xff && offset + 2 < buffer.length) {
      offset += 1
      marker = buffer[offset + 1]
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    if (marker === 0xd9 || marker === 0xda) break
    const length = buffer.readUInt16BE(offset + 2)
    if (length < 2) break
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) }
    }
    offset += 2 + length
  }
  return undefined
}

function webpDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  if (buffer.length < 30) return undefined
  const chunk = buffer.toString('ascii', 12, 16)
  if (chunk === 'VP8X') {
    return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) }
  }
  if (chunk === 'VP8L' && buffer.length >= 25 && buffer[20] === 0x2f) {
    const bits = buffer.readUInt32LE(21)
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }
  }
  if (chunk === 'VP8 ' && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff }
  }
  return undefined
}

export function inspectImage(value: unknown, fallbackFormat = 'unknown'): ImageInfo {
  const buffer = asBuffer(value)
  const format = detectImageFormat(buffer) || normalizeFormat(fallbackFormat)
  let size: { width: number; height: number } | undefined
  if (format === 'png') size = pngDimensions(buffer)
  else if (format === 'jpeg') size = jpegDimensions(buffer)
  else if (format === 'webp') size = webpDimensions(buffer)
  else if (format === 'gif' && buffer.length >= 10) size = { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) }
  return size ? { format, width: size.width, height: size.height } : { format }
}

export function summarizeImages(values: unknown[], fallbackFormat = 'unknown'): ImageSummary {
  const images = values.map(asBuffer)
  const infos = images.map(buffer => inspectImage(buffer, fallbackFormat))
  const first = infos[0] ?? { format: normalizeFormat(fallbackFormat) }
  let height = first.height
  if (infos.length > 1 && first.width && infos.every(info => info.width === first.width && info.height)) {
    height = infos.reduce((sum, info) => sum + (info.height ?? 0), 0)
  }
  return {
    format: first.format,
    width: first.width,
    height,
    pages: Math.max(1, images.length),
    bytes: images.reduce((sum, buffer) => sum + buffer.length, 0),
  }
}

export function formatBytes(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0)
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)}MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)}KB`
  return `${n}B`
}

export function formatLabel(format: string): string {
  const value = String(format || 'unknown').toLowerCase()
  if (value === 'jpeg' || value === 'jpg') return 'JPEG'
  if (value === 'png') return 'PNG'
  if (value === 'webp') return 'WEBP'
  if (value === 'gif') return 'GIF'
  return value.toUpperCase()
}
