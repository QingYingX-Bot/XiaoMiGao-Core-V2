#!/usr/bin/env node
/** 构建后生成 lib/ 云崽兼容转发文件（pnpm build 调用，也可单独运行） */
import { fileURLToPath } from 'node:url'
import { writeCompatForwards } from '../../src/bootstrap/build.js'

writeCompatForwards(fileURLToPath(new URL('../../', import.meta.url)))
