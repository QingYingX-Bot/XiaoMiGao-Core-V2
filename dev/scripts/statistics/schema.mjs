import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import {changes} from '../../../lib/storage/sqlite/migrations.js'
const sql=new DatabaseSync(':memory:')
for (const change of changes)sql.exec(change)
const labels='账号 会话 用户 分域身份 群成员 资料变更 消息 脱敏快照 分段 附件 提及 引用 特征 分发记录 发送尝试 通知 成员历史 覆盖区间 成员日报 会话日报 账号日报 维度日报 规则版本 汇总版本 重算任务 结构变更 采集进度 接收尝试 解析切换暂存 旧版派生明细 旧版每日重复投递基数 渲染事件'.split(' ')
const tables=sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY rowid").all()
if(tables.length!==labels.length)throw Error('Update table descriptions')
const lines=['# 专用 SQLite 字典','',
'版本 '+changes.length+'，共 '+tables.length+' 张表。由 dev/scripts/statistics/schema.mjs 从实际迁移链生成。平台 ID 用文本，业务时间戳用毫秒，day 按激活时区分日。','',
'消息主表和脱敏快照用于回放。接收尝试和发送尝试分别保存重复投递及请求结果。派生明细与汇总随规则重算。legacy_duplicates 只保存本项目第一版库已知的每日历史重复数，原始接收时间无法恢复。','',
'资料、身份绑定、媒体元数据由平台按权限提供。空值表示未取得或未计算。mentioned_count、replied_count、member_count_snapshot、interaction_count、join_count、leave_count、covered_seconds、online_seconds、language_json、pending_count、dropped_count 为预留字段。覆盖提示和当前队列状态分别来自区间记录及运行服务。','']
for (const [i,{name}] of tables.entries()){
 lines.push('## '+name+' · '+labels[i],'')
 for(const {name:key} of sql.prepare('pragma index_list('+name+')').all().filter(x=>x.unique)){
 lines.push('唯一键 '+sql.prepare('pragma index_info('+key+')').all().map(x=>x.name).join(' + ')+(key==='one_active'?'（仅 active 行）':''),'')
 }
 lines.push('|字段|类型|约束|','|---|---|---|')
 const refs=sql.prepare('pragma foreign_key_list('+name+')').all()
 for(const x of sql.prepare('pragma table_info('+name+')').all()){
 const fk=refs.find(a=>a.from===x.name)
 lines.push('|'+x.name+'|'+x.type+'|'+[x.pk?'主键':x.notnull?'必填':'可空',fk?'→ '+fk.table+'.'+fk.to:''].join(' ').trim()+'|')
 }
 lines.push('')
}
sql.close()
const file=new URL('../../../docs/statistics-schema.md',import.meta.url)
if(process.argv.includes('--check')){
 if(fs.readFileSync(file,'utf8')!==lines.join('\n'))throw Error('SQLite dictionary is outdated')
}else fs.writeFileSync(file,lines.join('\n'))
