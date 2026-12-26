// The outgoing archive is metadata, not a second media store. In particular,
// Buffer becomes Uint8Array across postMessage; JSON then expands every index.
function binarySize(value: any): number | undefined {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value.byteLength
  if (value?.type === 'Buffer' && Array.isArray(value.data)) return value.data.length
  if (typeof value !== 'string') return
  const prefix = /^(?:base64:\/\/|data:[^,]{0,256};base64,)/i.exec(value)
  if (prefix) return Buffer.byteLength(value.slice(prefix[0].length), 'base64')
}

// Non-standard segments (including nested forwards) can also contain binaries.
function compact(value: any, depth = 0): any {
  if (depth > 32) return
  const bytes = binarySize(value)
  if (bytes != null) return { size: bytes }
  if (!value || typeof value !== 'object') return value
  if (media.has(value.type)) return deliveryPart(value)
  if (Array.isArray(value)) return value.map(item => compact(item, depth + 1))
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, compact(item, depth + 1)]))
}

const media = new Set(['image', 'gif', 'video', 'record', 'audio', 'voice', 'file', 'unknown_attachment'])

export function deliveryPart(x: any): any {
  if (typeof x === 'string') return { type: 'text', text: x }
  const type = x?.type || 'text'
  if (type === 'text') return { type, text: x?.text ?? x?.data?.text ?? '' }
  if (['at', 'mention'].includes(type)) return { type: 'mention', id: x.qq ?? x.user_id ?? x.data?.qq }
  if (type === 'reply') return { type, id: x.id ?? x.data?.id }
  if (!media.has(type))
    return compact(x)
  const data = x.attachment ?? x.data?.attachment ?? x.data ?? {}
  const file = x.file ?? data.file ?? x.url ?? data.url
  const url = x.url ?? data.url ?? file
  return {
    type,
    size: binarySize(file) ?? x.size ?? data.size,
    name: x.name ?? x.filename ?? data.name ?? data.filename,
    contentType: x.contentType ?? x.content_type ?? data.contentType ?? data.content_type,
    width: x.width ?? data.width,
    height: x.height ?? data.height,
    duration_ms: x.duration_ms ?? data.duration_ms,
    url: typeof url === 'string' && /^https?:\/\//i.test(url) ? url.split(/[?#]/, 1)[0] : undefined,
  }
}
