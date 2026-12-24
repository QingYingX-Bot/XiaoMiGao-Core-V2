export type RuntimePaths = Readonly<Record<'root'|'config'|'extensions'|'data'|'cache'|'run'|'logs'|'temp'|'plugins'|'adapters'|'pending'|'redis',string>>
export function runtimePaths(root?: string, env?: NodeJS.ProcessEnv): RuntimePaths
export function pluginData(name: string, paths?: RuntimePaths): string
export function adapterDataPath(paths: RuntimePaths, source: string, instance: string): string
export function adapterRuntimePath(paths: RuntimePaths, source: string, instance: string): string
export function assertDataLayout(paths?: RuntimePaths, options?: {migration?: boolean}): void
