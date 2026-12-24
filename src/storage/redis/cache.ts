import { keyOf, type Key } from './namespace.js'
import { encode, decode } from './codec.js'

export interface CacheClient {
  get(key: string): Promise<string | null>
  getDel(key: string): Promise<string | null>
  set(key:string, value:string, options:{EX:number, NX?:true}):Promise<string | null>
  del(key:string): Promise<number>
  ttl(key:string): Promise<number>
}

function seconds(ttl: number) {
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 2147483647) throw Error('Invalid cache TTL')
  return ttl
}

export function scopedCache(client:CacheClient, prefix:string) {
  const name = (key:Key) => keyOf(prefix,key)
  return Object.freeze({
    async get(key:Key) { return decode(await client.get(name(key))) },
    async take(key:Key) { return decode(await client.getDel(name(key))) },
    async set(key:Key,value:unknown,{ttl}:{ttl:number}) {
      return await client.set(name(key),encode(value),{EX:seconds(ttl)}) === 'OK'
    },
    async acquire(key:Key,ttl:number) {
      return await client.set(name(key),'1',{NX:true,EX:seconds(ttl)}) === 'OK'
    },
    delete: (key:Key) => client.del(name(key)),
    ttl: (key:Key) => client.ttl(name(key))
  })
}
