#!/usr/bin/env node
/** 构建前清空 lib/，避免已删除或改名源码的旧产物残留 */
import { fileURLToPath } from 'node:url'
import { cleanLib } from '../../src/build/build.js'

cleanLib(fileURLToPath(new URL('../../', import.meta.url)))
