const max = 10 * 1024
export function encode(value: unknown) {
  const text = JSON.stringify(value)
  if (text === undefined || Buffer.byteLength(text) > max) throw Error('Invalid or oversized Redis cache entry')
  return text
}
export function decode(text: string | null) {
  if (text === null || Buffer.byteLength(text) > max) return undefined
  try { return JSON.parse(text) } catch { return undefined }
}
