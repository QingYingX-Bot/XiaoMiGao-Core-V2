import type { RenderCacheOptions } from './cache.js'

export interface RendererOptions { concurrency?: number; maxPending?: number; initTimeoutMs?: number; cache?: RenderCacheOptions }
/** A backend owns only resources it creates. Remote browsers must be disconnected, not closed. */
export interface RenderBackend {
  id: string
  type: string
  capabilities?: readonly string[]
  support_script?: boolean
  render(name: string, data: any): Promise<any> | any
  dispose?(): Promise<unknown> | unknown
  stop?(browser?: any): Promise<unknown> | unknown
  browser?: any
  browserInit?(): Promise<any>
  restart?(force?: boolean): Promise<any>
  status?(): unknown
  info?: string
  lastStats?: any
}
