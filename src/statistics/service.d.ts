export type Range =
  | 'today'
  | 'yesterday'
  | 'week'
  | 'month'
  | 'lastMonth'
  | 'year'
  | 'total'
  | `${number}-${number}-${number}`
  | number
export interface Query {
  account?: string
  group?: string
  user?: string
  type?: string
  scene?: 'group' | 'private' | 'guild_channel' | 'guild_direct'
  range?: Range
  mode?:
    | 'members'
    | 'trend'
    | 'bot'
    | 'groups'
    | 'summary'
    | 'list'
    | 'info'
    | 'botDetail'
    | 'activity'
    | 'detail'
    | 'distribution'
  limit?: number
}
export interface StatsConfig {
  enabled: boolean
  timezone: string
  capture: Record<'group' | 'private' | 'guild_channel' | 'guild_direct' | 'outgoing' | 'notices', boolean>
  database: { batch_size: number; busy_timeout_ms: number }
  identity: { group_refresh_hours: number }
  logging: { private_content: boolean }
  policy: Record<
    | 'include_commands'
    | 'include_bots'
    | 'include_self'
    | 'include_recalled'
    | 'include_blacklisted'
    | 'hide_left_members',
    boolean
  >
  ranking: { format: 'image' | 'text'; avatar: boolean; max_rows: number; trend_days: number }
  media: {
    mode: 'selective' | 'metadata' | 'full'
    hosts: string[]
    types: string[]
    max_file_mb: number
    max_total_mb: number
    min_free_mb: number
    concurrency: number
  }
  cache: { enabled: boolean; overview_ttl: number; ranking_ttl: number }
}
export interface Ranking {
  from: string
  to: string
  scope: string
  partial?: boolean
  name?: string
  members?: number
  role?: string
  rows: Array<{
    name: string
    n?: number
    platform_id?: string
    position?: number
    total?: number
    active?: number
    avatar?: string
    chars?: number
    days?: number
    lastAt?: number
    rn?: number
    images?: number
    sent?: number
  }>
  info?: { groups: number; users: number; firstDay: string | null }
  hourly?: boolean
  botTotals?: { n: number; chars: number; days: number }
  totals?: {
    n: number | null
    chars: number | null
    days: number
    active: number
    groups: number
    lastAt: number | null
    name?: string
    avatar?: string
    streak?: number
  }
  types?: { type: string; n: number }[]
  groups?: { name: string; n: number; avatar?: string }[]
  summary?: { groups: number; users: number; messages: number; sent: number }
}
export interface Rebuild {
  group?: string
  from?: string
  to?: string
  rollback?: boolean
  reparse?: boolean
}
export interface Overview {
  identities: number
  groupUsers: number
  privateUsers: number
  recv: number
  send: number
  recvAll: number
  sendAll: number
  users: number
  groups: number
}
export interface StatsMeta {
  requireDispatch?: boolean
  app: string
  bot: string
  self?: string
  nickname?: string
  adapter?: string
  sdk?: string
}
export interface StatsEvent {
  normalized: true
  source?: string
  type: 'message' | 'notice' | 'profile' | 'connection' | 'audit'
  id?: string
  sequence?: string | number
  scene?: 'private' | 'group' | 'channel' | 'guild_channel' | 'guild_direct'
  conversation?: string
  conversationName?: string
  conversationAvatar?: string
  timestamp?: string | number
  request?: string
  requireDispatch?: boolean
  out?: boolean
  origin?: string
  eventType?: string
  action?: string
  account?: Record<string, unknown>
  meta?: Record<string, unknown>
  sender?: Record<string, unknown>
  member?: Record<string, unknown>
  message?: Record<string, unknown>
  profile?: Record<string, unknown>
  audit?: Record<string, unknown>
  raw?: unknown
  [key: string]: unknown
}

export class Statistics {
  constructor(paths?: { pending: string; config: string }, cache?: unknown, config?: StatsConfig, parsers?: Array<{ source: string; file: string }>)
  config: StatsConfig
  start(): Promise<void>
  close(): Promise<void>
  health(): Promise<{
    attachments?: Array<{ status: string; n: number }>
    offline?: boolean
    generation?: number
    messages?: number
    recovery?: number
    writeErrors?: number
    queue?: number
  }>
  admit(id: number): Promise<string | undefined>
  process(data: {
    id: number
    result: string
    reason?: string
    plugin?: string
    command?: string
    master?: boolean
    ms?: number
  }): Promise<unknown>
  overview(options?: Query): Promise<Overview>
  waterAdmin(options: {
    account: string
    group: string
    user?: string
    profiles?: Array<{ user: string; card?: string; nickname?: string }>
  }): Promise<number>
  rank(options: {
    mode: 'water'
    account: string
    group?: string
    user?: string
    rankFor?: string
    from?: string
    to?: string
    view?: 'rank' | 'active' | 'visibility' | 'history' | 'scope'
    granularity?: 'hour' | 'day' | 'total'
    senderKind?: 'self'
    ranges?: Array<{ from: string; to: string }>
    topN?: number
  }): Promise<unknown>
  rank(options?: Query): Promise<Ranking>
  group(options?: Query): Promise<Ranking>
  member(options?: Query): Promise<Ranking>
  trend(options?: Query): Promise<Ranking>
  bot(options?: Query): Promise<Ranking>
  rebuild(
    options?: Rebuild,
  ): Promise<{ generation: number; processed: number; timezone: string; policy: StatsConfig['policy'] }>
  capture(
    meta: StatsMeta & { source?: string },
    event: StatsEvent,
  ): Promise<{ id: number; duplicate?: boolean } | undefined>
  delivery(
    meta: StatsMeta & {
      source?: string
      scene: Query['scene']
      target: string
      origin: string
      replyTo?: string
      ms?: number
      plugin?: string
    },
    results: Array<{ status: string; id?: string; audit_id?: string; apiCode?: number }>,
    msg: unknown,
    parts?: unknown[],
  ): Promise<void>
  call(op: 'backup'): Promise<string>
  call(
    op: 'verify',
    options?: { deep?: boolean },
  ): Promise<{ ok: boolean; messages: number; checks: Record<string, number> }>
}
