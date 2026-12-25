# 统计故障处理

1. 在线主人使用 #水群健康，离线使用 node migao.mjs stats status。核对最近任务、磁盘可用空间和写入错误。检查 data/framework/statistics/recovery/ 是否有待处理文件。磁盘不足时优先停止媒体下载并扩容，避免删除未知文件。
2. 采集、处理及发送记录先写脱敏的 recovery/*.json，再交给工作线程。批事务失败时逐条重试。成功提交才清理，下一次可写打开按请求 ID 幂等回放。未处理的接收记录会标明中断或恢复，避免重启后自动重发回复。损坏的暂存文件留待核对。留存文件仍包含消息正文。存储与应急目录同时不可写、硬退出前尚未提交的内容可能丢失。pending/ 属于旧 Redis 计数，切勿混用。
3. #水群备份 或 node migao.mjs stats backup 使用 SQLite 备份接口，输出 backups/ 下的独立数据库。备份完整性校验使用 immutable=1 只读打开，不在备份旁生成 WAL 或 SHM。另行备份 media/、recovery/、实例配置与对应代码版本。不要只复制正在运行的 sqlite 主文件。
4. 恢复时停机，保全整个原目录及 WAL、SHM。在独立目录核验副本，使用匹配代码及配置，将备份放入干净的 statistics/ 下命名为 statistics.sqlite，恢复属主和 0600 权限。不得混入旧 WAL、SHM。同步匹配的媒体和经核对的恢复队列。保留原 pending/。离线 verify 通过后再单实例上线。恢复旧备份可能丢失备份时间之后的消息。
5. Redis 不可用时统计查询回到 SQLite。请勿通过清空 DB9 或导入旧水群榜来修复统计差异。

## 版本 2 升级与只读检查

- 首次可写打开第一版库前使用 VACUUM INTO 生成 backups/before-v2-*.sqlite，校验后在事务中升级。发现摘要不符或实际表、索引与迁移链不一致时拒绝继续。该备份只包含数据库。升级前为备份、WAL、重算暂存和历史派生结果预留额外空间。
- 停机后 stats status 和 stats verify [--deep] 获取现有数据目录锁并使用只读数据库，跳过升级、任务修改、恢复回放和目录创建。存在未合并 WAL 或回滚日志时会拒绝读取。请在完整副本上用匹配的 SQLite 版本恢复日志，避免直接删除。
- stats backup、rebuild、reparse、rollback 属于写维护。定期核对 status 的 databaseBytes、freeBytes、generations 及 backups、media、recovery 的实际容量。媒体限额不包括数据库、旧版本和备份。未启用自动清除历史，空间不足应先扩容或将已验证的备份复制到受控的外置存储。
- 媒体单次下载失败后再尝试一次。服务启动时按策略重试最近最多 128 个未完成的下载，链接过期或脱敏后无法重用时保留元数据。默认仅允许配置中的精确主机名，实际 QQ 附件主机包括 multimedia.nt.qq.com.cn。
