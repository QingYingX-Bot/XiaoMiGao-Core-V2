import { namespace, segment, type Segment } from './namespace.js'
import { scopedCache, type CacheClient } from './cache.js'
import { decode } from './codec.js'

export function createStorage(client:CacheClient, config:any = {}) {
  const prefix = namespace(config)
  const scope = (...parts:Segment[]) => scopedCache(client,[prefix,...parts.map(segment)].join(':'))
  const framework = scope('framework')
  const legacy = prefix === 'migao:main:v1' && config.legacy_cache_read !== false
  const ttl = Object.freeze({
    restart_notice_ttl:600, lifecycle_state_ttl:86400, private_cooldown_ttl:10,
    keyword_context_ttl:2592000, ...config.cache
  })
  return Object.freeze({
    ttl, statistics: scope('statistics','v2'), cache: framework, cooldown: scope('framework','cooldown'),
    framework: () => framework,
    plugin: (name:string) => scope('plugins',name),
    adapter: (name:string,id:Segment) => scope('adapters',name,id),
    // Only read expiring legacy caches. Never renew them or touch statistics.
    async loginNotice(id:Segment, seconds:number) {
      if (legacy && await client.ttl('Yz:loginMsg:'+id) >= 0) return false
      return framework.acquire(['notification','login',id],seconds)
    },
    async legacyGet(keys:string[]) {
      if (!legacy) return
      for (const key of Array.isArray(keys) ? keys : []) {
        if (!key || await client.ttl(key) < 0) continue
        const value = decode(await client.get(key))
        if (value !== undefined) return value
      }
    }
  })
}
