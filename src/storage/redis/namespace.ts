export type Segment = string | number
export type Key = Segment | readonly Segment[]
export function segment(value: Segment): string {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !String(value).trim())
    throw Error('Invalid Redis key segment')
  return encodeURIComponent(String(value))
}
export function keyOf(scope: string, key: Key) {
  const parts = Array.isArray(key) ? key : [key]
  if (!parts.length) throw Error('Empty Redis key')
  const result = scope + ':' + parts.map(segment).join(':')
  if (Buffer.byteLength(result) > 1024) throw Error('Redis key too long')
  return result
}
export function namespace(config: any) {
  const {prefix='migao',instance='main',version='v1'} = config.namespace ?? {}
  const parts = [prefix,instance,version]
  if (!parts.every(part=>typeof part==='string' && /^[a-zA-Z0-9_-]{1,64}$/.test(part))) throw Error('Invalid Redis namespace')
  return parts.join(':')
}
