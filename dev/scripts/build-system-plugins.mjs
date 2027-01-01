#!/usr/bin/env node
/** 编译内置 system 插件：src/plugins/system/*.ts|mts → plugins/system/*.js|mjs */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanSystemPlugins } from '../../src/build/build.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
cleanSystemPlugins(root)
const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
execFileSync(process.execPath, [tsc, '-p', path.join(root, 'tsconfig.system.json')], {
  cwd: root,
  stdio: 'inherit',
})
