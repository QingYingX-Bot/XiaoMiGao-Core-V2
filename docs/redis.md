# MiGao Redis 缓存与历史计数

`defaults/redis.yaml` 提供默认值，实例只需在 `config/redis.yaml` 覆盖所需字段。重启后生效。现有连接地址、凭据、DB 选择和内存降级规则沿用原配置。共享 Redis 时每个实例应设置独立且稳定的 `namespace.instance`，不要使用 PID。默认值如下。

```yaml
namespace:
  prefix: migao
  instance: main
  version: v1
legacy_cache_read: true
```

独立 Adapter 宿主与 Stats 宿主使用内置轻量 RESP 客户端（覆盖 `GET/SET/DEL/GETDEL/TTL/SET NX EX` 等缓存命令以及 AUTH/SELECT/重连），避免每个子进程重复加载完整 `node-redis`；Core 继续使用完整 `node-redis`。

命名空间各段只允许字母、数字、下划线和短横线，最长 64 个字符。业务标识逐段编码，冒号写为 %3A。缓存条目为 JSON，限制 10 KiB，必须设置正整数秒的有效期。带过期时间的原子占用使用 SET NX EX，单次消费使用 GETDEL。真实 Redis 需支持 GETDEL，内存降级使用同一调用约定，重启会丢失缓存。

|默认前缀 migao:main:v1: 后的路径|默认有效期|配置或来源|
|---|---|---|
|framework:notification:login:账号|当前 24 小时|core.online_msg_exp，单位分钟。仅有主人的非 stdin 账号|
|framework:lifecycle:restart-notice|600 秒|cache.restart_notice_ttl|
|framework:lifecycle:state|86400 秒|cache.lifecycle_state_ttl，仅在软关机状态下执行重启时记录|
|adapters:名称:实例:字段|由插件决定|插件通过 Bot.storage.adapter 使用|

## 插件调用

```js
const cache = Bot.storage.plugin('my-plugin')
await cache.set(['context', botId, userId], { groupId }, { ttl: 600 })
const saved = await cache.get(['context', botId, userId])
```

`Bot.storage.framework()`、`adapter(name,id)`、`plugin(name)` 都支持 get、set、take、delete、ttl 和 acquire。`Bot.storage.cache` 指向框架缓存，`Bot.storage.cooldown` 用于框架限频。缺失或损坏的 JSON 读取为 undefined。连接异常会向调用方报告，业务应按用途处理。审核缓存写入失败只记诊断。

## 过渡和回退

- 只在默认命名空间且允许 legacy_cache_read 时提供通用旧键读取，插件可以按自己的旧键格式读取尚未过期的值。不会为旧键续期，旧缓存窗口结束后可关闭过渡读取。
- 旧 Yz:group_id 和 Yz:disablePrivate 缺少账号归属，等待原 TTL 自然到期。不自动消费无实例归属的 Yz:restart。回退前核对是否存在未消费的重启通知。
- Yz:count、Xmg:count:batch 与历史 pending 保留，当前宿主停用旧统计写入和自动重放。新统计以 SQLite 为准。默认缓存键前缀为 migao:main:v1:statistics:v2，后接 overview 或 rank、进程随机标识和查询摘要。概览 15 秒，排行 600 秒，查询检查全局、账号和群范围的修订号。可确定群的变更不会使同账号其他群榜失效，账号级资料可能影响该账号的全部群。媒体完成不刷新排行。范围超过 8192 项时清理本地版本表并全局失效。Bot.statistics.health() 的 cache 字段包含命中、未命中、拒绝和错误数。缓存失效时回查 SQLite。
- 不会批量移动或删除生产键。核对只需在目标 DB 按命名空间分页 SCAN，并抽查 TTL。改变命名空间将使旧缓存不可见，恢复原配置并重启即可读取尚未过期的缓存。
