import { statisticsStart } from '../../statistics/start.js'

/** Validate fields owned by the framework; extension-specific keys remain forward compatible. */
export function validateConfig(name: string, value: any, file: string) {
  if (['core','plugins','logger'].includes(name)) {
    validateConfig('bot',value,file)
    validateConfig('migao',value,file)
  }
  if (name === 'groups') name = 'group'
  const bad = (key: string) => { throw new Error(`Invalid ${key}: ${file}`) }
  const id = (v: unknown) => typeof v === 'string' ? !!v.trim() : Number.isSafeInteger(v)
  const list = (key: string, v: any, nullable = false) => {
    if (v === undefined || (v === null && nullable)) return
    if (!Array.isArray(v) || !v.every(id)) bad(key)
  }
  if (name === 'plugins') {
    for (const key of ['builtin_adapters','disabled_system']) {
      const names = value[key]
      if (names !== undefined && (!Array.isArray(names) ||
          !names.every((n: unknown) => typeof n === 'string' && /^[A-Za-z0-9_-]+$/.test(n)))) bad(key)
    }
  }
  if (name === 'permissions') {
    for (const key of ['master','masterQQ']) if (!id(value[key])) list(key,value[key])
    if (value.master !== undefined) {
      for (const entry of [value.master].flat()) {
        if (typeof entry !== 'string' || !/^[^:\s]+:[^:\s]+(?::[^:\s]+)*$/.test(entry)) bad('master')
      }
    }
    for (const key of ['whiteGroup','blackGroup','whiteUser','blackUser']) list(key,value[key],true)
    for (const key of ['masters','masterQQs']) if (Object.hasOwn(value,key)) bad(key)

  }
  const logLevels = ['trace','debug','info','command','mark','warn','error','fatal','off']
  if (value.log_level !== undefined && ['bot','logger'].includes(name) &&
      !logLevels.includes(value.log_level)) bad('log_level')
  if (value.log_channels !== undefined && ['bot','logger'].includes(name)) {
    if (!value.log_channels || typeof value.log_channels !== 'object' || Array.isArray(value.log_channels)) bad('log_channels')
    const logChannels = value.log_channels as Record<string, any>
    for (const [channel, conf] of Object.entries(logChannels)) {
      if (!['framework','process','stats','adapter','sdk'].includes(channel)) bad('log_channels')
      if (conf === false || conf === 'off') continue
      if (!conf || typeof conf !== 'object' || Array.isArray(conf)) bad(`log_channels.${channel}`)
      for (const [key, level] of Object.entries(conf)) {
        if (!['console','file'].includes(key)) bad(`log_channels.${channel}.${key}`)
        if (level !== false && level !== 'off' && (typeof level !== 'string' || !logLevels.includes(level)))
          bad(`log_channels.${channel}.${key}`)
      }
    }
  }
  const integer = (object: any, key: string, min = 0, max = Number.MAX_SAFE_INTEGER) => {
    const n = object?.[key]
    if (n !== undefined && (!Number.isSafeInteger(n) || n < min || n > max)) bad(key)
  }
  const boolean = (object: any, key: string) => { if (object?.[key] !== undefined && typeof object[key] !== 'boolean') bad(key) }
  const object = (v: any, key: string) => { if (v !== undefined && v !== null && (typeof v !== 'object' || Array.isArray(v))) bad(key) }
  if (name === 'statistics') {
    try { statisticsStart(value.start_at) } catch { bad('start_at') }
    boolean(value,'enabled')
    for (const key of ['database','media','ranking','policy','logging','capture','cache','identity']) {
      if(value[key]===null) bad(key)
      object(value[key],key)
    }
    for(const key of ['capture','policy','logging']) for(const field of Object.keys(value[key]||{})) boolean(value[key],field)
    integer(value.database,'backup_hours',0,720)
    integer(value.database,'batch_size',1,5000)
    integer(value.database,'busy_timeout_ms',1,30000)
    integer(value.media,'concurrency',1,8)
    integer(value.media,'max_file_mb',1,128)
    integer(value.media,'max_total_mb',1,1048576)
    integer(value.media,'min_free_mb',1,1048576)
    integer(value.identity,'group_refresh_hours',1,720)
    integer(value.ranking,'max_rows',1,100)
    integer(value.ranking,'trend_days',1,365)
    boolean(value.ranking,'avatar')
    if(value.ranking?.avatar_hosts!==undefined&&(!Array.isArray(value.ranking.avatar_hosts)||value.ranking.avatar_hosts.some((x:unknown)=>typeof x!=='string'||!x)))bad('ranking.avatar_hosts')
    integer(value.ranking,'avatar_cache_days',1,365)
    boolean(value.cache,'enabled')
    for (const k of ['overview_ttl','ranking_ttl'])integer(value.cache,k,1,86400)
    if(value.ranking?.format!==undefined&&!['image','text'].includes(value.ranking.format))bad('ranking.format')
    if(value.media?.mode!==undefined&&!['metadata','selective','full'].includes(value.media.mode))bad('media.mode')
    for(const k of ['types','hosts']){list(k,value.media?.[k]);if(value.media?.[k]?.some((x:unknown)=>typeof x!=='string'))bad('media.'+k)}
    if(value.timezone!==undefined)try{new Intl.DateTimeFormat('en',{timeZone:value.timezone})}catch{bad('timezone')}
  }
  if (name === 'logger') {
    for (const key of ['log_msg','log_object']) boolean(value,key)
    integer(value,'log_dedupe')
    if (value.log_retention_days !== undefined) {
      const days = value.log_retention_days
      if (!(days === false || String(days).toLowerCase() === 'off' || (Number.isSafeInteger(days) && days >= 0 && days <= 3650)))
        bad('log_retention_days')
    }
  }
  if (name === 'renderers/puppeteer') {
    if (value.puppeteerTimeout !== null) integer(value,'puppeteerTimeout')
    for (const key of ['idleTime','restartNum']) integer(value,key)
    if (value.args !== undefined && (!Array.isArray(value.args) || value.args.some((v:unknown)=>typeof v!=='string'))) bad('args')
    for (const key of ['chromiumPath','puppeteerWS','userDataDir']) if (value[key] != null && typeof value[key] !== 'string') bad(key)
    object(value.pageGotoParams,'pageGotoParams')
    integer(value.pageGotoParams,'timeout')
    if (value.scale !== undefined && (typeof value.scale !== 'number' || !Number.isFinite(value.scale) || value.scale < 0.01 || value.scale > 8))
      bad('Puppeteer scale')
  }
  if (name === 'renderers/shotium') {
    for (const key of ['cache','html','debug','log','worker']) object(value[key],key)
    for (const v of [value.timeout,value.worker?.max_restarts,value.worker?.restart_window,value.log?.retention_days])
      if (!Number.isSafeInteger(v) || v < 1) bad('Shotium limit')
    for (const v of [value.enabled,value.cache?.enabled,value.html?.retain,value.debug?.enabled,value.log?.enabled])
      if (typeof v !== 'boolean') bad('Shotium switch')
    if (value.scale !== undefined && (typeof value.scale !== 'number' || !Number.isFinite(value.scale) || value.scale < 0.01 || value.scale > 8))
      bad('Shotium scale')
  }
  if (name === 'redis') {
    boolean(value,'legacy_cache_read')
    for (const key of ['namespace','cache']) {
      if (value[key] === null) bad(key)
      object(value[key],key)
    }
    for (const key of ['prefix','instance','version']) {
      const part = value.namespace?.[key]
      if (part !== undefined && (typeof part !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(part))) bad('namespace.'+key)
    }
    for (const key of ['restart_notice_ttl','lifecycle_state_ttl'])
      integer(value.cache,key,1,2147483647)
    boolean(value,'redis_fallback'); boolean(value,'auto_start'); integer(value,'port',1,65535); integer(value,'db',0); if(value.host !== undefined && (typeof value.host !== 'string'||!value.host))bad('host') }
  if (name === 'server') {
    integer(value,'port',0,65535)
    object(value.https,'https')
    integer(value.https,'port',0,65535)
    object(value.auth,'auth')
    boolean(value,'allow_remote')
    boolean(value,'trust_local_network')
    if (value.public !== undefined && (!Array.isArray(value.public) ||
        value.public.some((route:unknown)=>typeof route !== 'string' || !route))) bad('public') }
  if (name === 'bot') {
    for(const key of ['file_watch','reload_restart_on_error','slash_to_hash'])boolean(value,key)
    for(const key of ['plugin_load_timeout','file_max_bytes','file_max_count'])integer(value,key,1)
    for(const key of ['max_old_space_size','log_length','log_msg_length','log_rule_length','online_msg_exp'])integer(value,key)
  }
  if (name === 'core') {
    object(value.process_isolation, 'process_isolation')
    if (value.process_isolation) {
      boolean(value.process_isolation, 'stats')
      boolean(value.process_isolation, 'adapters')
    }
  }
  if (name === 'migao') {
    for (const key of ['once_instance','event_index','metrics','reload_restart_on_heap_pressure']) boolean(value.perf,key)
    if (value.perf === null) bad('perf')
    object(value.perf,'perf');boolean(value,'redis_fallback')
    integer(value.perf,'event_max_pending',1)
    if(value.perf?.load_concurrency !== 'auto')integer(value.perf,'load_concurrency',1)
    for(const key of ['count_flush_ms','slow_plugin_ms','reload_limit','reload_window','reload_global_limit'])integer(value.perf,key)
  }
  if (name === 'compat') {
    if (value.yunzai === null) bad('compat.yunzai')
    object(value.yunzai,'compat.yunzai')
    boolean(value.yunzai,'runtime')
    boolean(value.yunzai,'mysWebp')
    integer(value.yunzai,'mysWebpQuality',1,100)
    if (value.yunzai?.legacy === null) bad('compat.yunzai.legacy')
    object(value.yunzai?.legacy,'compat.yunzai.legacy')
    const legacy = value.yunzai?.legacy ?? {}
    boolean(legacy,'msg_type_count')
    if (legacy.proxyAddress !== undefined && legacy.proxyAddress !== null && typeof legacy.proxyAddress !== 'string') bad('compat.yunzai.legacy.proxyAddress')
  }
  if(name === 'renderer'){
    integer(value,'init_timeout_ms',1,2147483647); integer(value,'concurrency',1);integer(value,'max_pending',1)
    if (value.cache === null) bad('cache')
    object(value.cache,'cache')
    boolean(value.cache,'enabled')
    integer(value.cache,'ttl_ms',1000,86400000)
    integer(value.cache,'max_bytes',1,Number.MAX_SAFE_INTEGER)
    integer(value.cache,'max_entries',1,10000)
    if (value.cache?.disk === null) bad('cache.disk')
    object(value.cache?.disk,'cache.disk')
    boolean(value.cache?.disk,'enabled')
    integer(value.cache?.disk,'max_entries',1,100000)
  }
  if(name === 'group')for(const group of Object.values(value) as any[]){if (!group) bad('group');object(group,'group');for(const key of ['enable','disable','botAlias'])list(key,group[key],true)}
}
