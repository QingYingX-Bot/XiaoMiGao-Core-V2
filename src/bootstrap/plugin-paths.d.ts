export function pluginRoot(runtimeRoot?: string, env?: Record<string, string | undefined>): string
export function frameworkDependencyHint(directory: string, installRoot: string): string
export function pluginResources(name: string, template?: string, runtimeRoot?: string): { directory: string; url: string; template: string | undefined }
