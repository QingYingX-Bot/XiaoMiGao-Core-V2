import {buildDigest} from '../../src/bootstrap/build.js'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../../', import.meta.url))
const destination = path.resolve(process.argv[2] || 'temp_lib_content')
if (fs.existsSync(destination)) throw new Error('Release destination must not exist')
// Emit directly into an empty release tree, preserving the working build.
fs.mkdirSync(destination, { recursive: true })
execFileSync(process.execPath,[path.join(root,'node_modules/typescript/bin/tsc'),'--outDir',path.join(destination,'lib')],{cwd:root,stdio:'inherit'})
const known = new Set(execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {cwd:root}).toString().split('\0'))
function include(file) {
 const relative=path.relative(root,file).split(path.sep).join('/')
 if(/^renderers\/(shotium|puppeteer)\/runtime(\/|$)/.test(relative))return false
 if(relative.split('/').some(p=>['node_modules','.git'].includes(p)))return false
 return fs.statSync(file).isDirectory() || known.has(relative)
}
// Keep package metadata and its matching lock. Install --prod to omit development packages.
const entries = ['app.js','migao','migao.mjs','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc','.puppeteerrc.cjs','tsconfig.json','src','defaults','resources','renderers','docs','README.md','LICENSE']
for (const name of entries) {
 const source = path.join(root,name)
 if (!fs.existsSync(source)) continue
 fs.mkdirSync(path.dirname(path.join(destination,name)), {recursive:true})
 fs.cpSync(source,path.join(destination,name),{recursive:true,filter:include,preserveTimestamps:true})
}
for (const name of ['system','adapter','message-stats','compat']) {
 const source=path.join(root,'plugins',name)
 if(fs.existsSync(source))fs.cpSync(source,path.join(destination,'plugins',name),{recursive:true,filter:include})
}
fs.writeFileSync(path.join(destination,'.gitignore'),'node_modules/\n/runtime/\nlogs/\nrun/\ndata/\ntemp/\n/config/\n/.migao-config-backup-*/\n/.migao-data-backup-*/\n/data.migration-lock/\n/renderers/shotium/runtime/\n/renderers/puppeteer/runtime/\n')
const metadata = JSON.parse(fs.readFileSync(path.join(destination,'package.json'),'utf8'))
for (const key of ['test','test:framework','docs:config','docs:check','package:release'])
  delete metadata.scripts[key]
metadata.migaoBuild = buildDigest(destination)
fs.writeFileSync(path.join(destination,'package.json'), JSON.stringify(metadata,null,2)+'\n')
for (const file of ['dev','examples','scripts','tests','runtime','config','data','renderers/shotium/runtime','renderers/puppeteer/runtime'])
  if (fs.existsSync(path.join(destination,file))) throw Error('Unexpected release content: '+file)
for (const file of ['src/storage/sqlite/water.js','plugins/message-stats/resources/avatar.mjs','plugins/message-stats/resources/range.mjs','src/storage/sqlite/checks.js','src/storage/sqlite/migrations.js','plugins/message-stats/index.js','plugins/message-stats/resources/ranking.html','plugins/message-stats/resources/views.mjs',...['atoms','tokens','components','templates','bot-rank','bot-detail','bot-card','bot-help'].map(x=>'plugins/message-stats/resources/classic/'+x+'.mjs'),'src/statistics/service.js','src/storage/sqlite/worker.js','src/cli/statistics.mjs','defaults/statistics.yaml','src/cli/config.mjs','src/cli/plugin-admin.mjs','src/cli/maintenance/migrate-data.mjs','src/cli/templates/plugin-class/index.js','src/cli/templates/plugin-dsl/index.js','lib/storage/redis/index.js','src/ecosystems/index.js','plugins/compat/index.js','defaults/compat.yaml'])
  if (!fs.existsSync(path.join(destination,file))) throw Error('Missing release module: '+file)
console.log(destination)
