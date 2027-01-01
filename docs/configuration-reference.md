# MiGao 配置字段

由 `pnpm docs:config` 从框架默认配置生成。只列框架默认值，不读取实例，也不导入第三方插件 schema。目录、优先级和校验见[配置指南](configuration.md)。

生效列给出可靠的应用方式。热读指启用监听后，文件变更约 5 秒通过校验，后续读取使用新值。已创建的连接和任务仍需重启。PM2 表内为生成模板，生成时注入实例路径、进程名、解释器和环境。

## compat.yaml

|字段|默认值|生效|
|---|---|---|
|`yunzai.runtime`|`true`|重启|
|`yunzai.mysWebp`|`true`|重启|
|`yunzai.mysWebpQuality`|`90`|重启|
|`yunzai.legacy.proxyAddress`|`null`|重启|
|`yunzai.legacy.msg_type_count`|`false`|重启|

## core.yaml

|字段|默认值|生效|
|---|---|---|
|`no_handler_tip`|`false`|热读|
|`no_handler_tip_prefix`|`"#"`|热读|
|`slash_to_hash`|`true`|重启|
|`max_old_space_size`|`0`|重启|
|`restart_time`|`0`|重启|
|`restart_cron`|`null`|重启|
|`stop_cron`|`null`|重启|
|`start_cron`|`null`|重启|
|`online_msg_exp`|`1440`|重启|
|`file_to_url_time`|`1`|重启|
|`file_to_url_times`|`null`|重启|
|`file_max_bytes`|`33554432`|重启|
|`file_max_count`|`512`|重启|
|`perf.event_max_pending`|`256`|重启|
|`perf.metrics`|`true`|重启|
|`perf.count_flush_ms`|`1000`|仅旧宿主兼容，新统计忽略|
|`process_isolation.stats`|`false`|重启|
|`process_isolation.adapters`|`false`|重启|

## groups.yaml

|字段|默认值|生效|
|---|---|---|
|`default.onlyReplyAt`|`0`|热读|
|`default.onlyReplyMaster`|`0`|热读|
|`default.botAlias`|`["米糕"]`|热读|
|`default.addLimit`|`0`|热读|
|`default.addPrivate`|`1`|热读|
|`default.addReply`|`1`|热读|
|`default.addAt`|`0`|热读|
|`default.addRecall`|`60`|热读|
|`default.enable`|`null`|热读|
|`default.disable`|`null`|热读|

## logger.yaml

|字段|默认值|生效|
|---|---|---|
|`log_level`|`"info"`|热读|
|`log_length`|`10000`|重启|
|`log_object`|`true`|重启|
|`log_align`|`"  MiGao  "`|重启|
|`log_dedupe`|`0`|重启|
|`log_msg`|`true`|重启|
|`log_msg_length`|`60`|重启|
|`log_rule_length`|`80`|重启|
|`log_retention_days`|`7`|热读|
|`log_channels.framework.console`|`"info"`|热读|
|`log_channels.framework.file`|`"info"`|热读|
|`log_channels.process.console`|`"info"`|热读|
|`log_channels.process.file`|`"info"`|热读|
|`log_channels.stats.console`|`"info"`|热读|
|`log_channels.stats.file`|`"info"`|热读|
|`log_channels.adapter.console`|`"info"`|热读|
|`log_channels.adapter.file`|`"debug"`|热读|
|`log_channels.sdk.console`|`"warn"`|热读|
|`log_channels.sdk.file`|`"debug"`|热读|

## permissions.yaml

|字段|默认值|生效|
|---|---|---|
|`autoFriend`|`1`|热读|
|`autoGroup`|`0`|热读|
|`autoQuit`|`50`|热读|
|`masterQQ`|`["stdin"]`|热读|
|`master`|`["stdin:stdin"]`|热读|
|`whiteGroup`|`null`|热读|
|`whiteUser`|`null`|热读|
|`blackGroup`|`null`|热读|
|`blackUser`|`null`|热读|

## plugins.yaml

|字段|默认值|生效|
|---|---|---|
|`builtin_adapters`|`["stdin","mock"]`|重启|
|`disabled_system`|`[]`|重启|
|`plugin_load_timeout`|`60`|重启|
|`reload_restart_on_error`|`true`|重启|
|`file_watch`|`true`|重启|
|`perf.slow_plugin_ms`|`3000`|重启|
|`perf.once_instance`|`true`|重启|
|`perf.event_index`|`true`|重启|
|`perf.load_concurrency`|`"auto"`|重启|
|`perf.reload_limit`|`5`|重启|
|`perf.reload_window`|`60`|重启|
|`perf.reload_global_limit`|`12`|重启|
|`perf.reload_restart_on_heap_pressure`|`true`|重启|

## pm2.yaml

|字段|默认值|生效|
|---|---|---|
|`apps[].name`|`"MiGao"`|PM2 重载|
|`apps[].script`|`"./app.js"`|PM2 重载|
|`apps[].kill_timeout`|`30000`|PM2 重载|
|`apps[].max_memory_restart`|`"512M"`|PM2 重载|
|`apps[].node_args`|`"--max-semi-space-size=8 --optimize-for-size"`|PM2 重载|
|`apps[].exp_backoff_restart_delay`|`1000`|PM2 重载|
|`apps[].env.app_type`|`"pm2"`|PM2 重载|

## redis.yaml

|字段|默认值|生效|
|---|---|---|
|`redis_fallback`|`true`|重启|
|`path`|`"redis-server"`|重启|
|`host`|`"127.0.0.1"`|重启|
|`port`|`6379`|重启|
|`username`|`null`|重启|
|`password`|`null`|重启|
|`db`|`9`|重启|
|`auto_start`|`false`|重启|
|`namespace.prefix`|`"migao"`|重启|
|`namespace.instance`|`"main"`|重启|
|`namespace.version`|`"v1"`|重启|
|`legacy_cache_read`|`true`|重启|
|`cache.restart_notice_ttl`|`600`|重启|
|`cache.lifecycle_state_ttl`|`86400`|重启|

## renderer.yaml

|字段|默认值|生效|
|---|---|---|
|`name`|`null`|重启|
|`concurrency`|`2`|重启|
|`max_pending`|`64`|重启|
|`init_timeout_ms`|`10000`|重启|
|`cache.enabled`|`true`|重启|
|`cache.ttl_ms`|`300000`|重启|
|`cache.max_entries`|`50`|重启|
|`cache.max_bytes`|`67108864`|重启|
|`cache.disk.enabled`|`false`|重启|
|`cache.disk.max_entries`|`200`|重启|

## renderers/puppeteer.yaml

|字段|默认值|生效|
|---|---|---|
|`chromiumPath`|`null`|重启|
|`puppeteerWS`|`null`|重启|
|`headless`|`"new"`|重启|
|`scale`|`2`|重启|
|`args`|`["--disable-gpu","--disable-setuid-sandbox","--no-sandbox","--no-zygote"]`|重启|
|`puppeteerTimeout`|`null`|重启|
|`pageGotoParams.timeout`|`120000`|重启|
|`restartNum`|`100`|重启|
|`idleTime`|`30`|重启|
|`userDataDir`|`null`|重启|

## renderers/shotium.yaml

|字段|默认值|生效|
|---|---|---|
|`enabled`|`true`|重启|
|`timeout`|`15000`|重启|
|`scale`|`2`|重启|
|`cache.enabled`|`true`|重启|
|`log.enabled`|`true`|重启|
|`log.retention_days`|`7`|重启|
|`html.retain`|`false`|重启|
|`debug.enabled`|`false`|重启|
|`worker.max_restarts`|`3`|重启|
|`worker.restart_window`|`60000`|重启|

## server.yaml

|字段|默认值|生效|
|---|---|---|
|`url`|`"http://localhost:1721"`|重启|
|`port`|`1721`|重启|
|`redirect`|`"https://github.com/QingYingX-Bot/XiaoMiGao-Core-V2"`|重启|
|`auth`|`null`|重启|
|`trust_local_network`|`true`|重启|
|`public`|`["/File"]`|重启|
|`allow_remote`|`false`|重启|
|`https`|`null`|重启|

## statistics.yaml

|字段|默认值|生效|
|---|---|---|
|`enabled`|`true`|重启|
|`start_at`|`""`|重启|
|`timezone`|`"Asia/Shanghai"`|已有库执行重算|
|`database.batch_size`|`100`|重启|
|`database.backup_hours`|`0`|重启|
|`database.busy_timeout_ms`|`5000`|重启|
|`capture.group`|`true`|重启|
|`capture.private`|`true`|重启|
|`capture.guild_channel`|`true`|重启|
|`capture.guild_direct`|`true`|重启|
|`capture.outgoing`|`true`|重启|
|`capture.notices`|`true`|重启|
|`media.mode`|`"selective"`|重启|
|`media.types`|`["image","gif","voice"]`|重启|
|`media.concurrency`|`2`|重启|
|`media.max_file_mb`|`16`|重启|
|`media.max_total_mb`|`4096`|重启|
|`media.min_free_mb`|`1024`|重启|
|`media.hosts`|`["multimedia.nt.qq.com.cn","multimedia.nt.qq.com","gchat.qpic.cn","c2cpicdw.qpic.cn"]`|重启|
|`identity.group_refresh_hours`|`24`|重启|
|`policy.include_commands`|`true`|已有库执行重算|
|`policy.include_bots`|`false`|已有库执行重算|
|`policy.include_self`|`false`|已有库执行重算|
|`policy.include_recalled`|`true`|已有库执行重算|
|`policy.hide_left_members`|`true`|已有库执行重算|
|`policy.include_blacklisted`|`false`|已有库执行重算|
|`ranking.max_rows`|`10`|重启|
|`ranking.trend_days`|`7`|重启|
|`ranking.avatar`|`true`|重启|
|`ranking.avatar_hosts`|`["q1.qlogo.cn","q2.qlogo.cn","q3.qlogo.cn","q4.qlogo.cn","q.qlogo.cn"]`|重启|
|`ranking.avatar_cache_days`|`7`|重启|
|`ranking.format`|`"image"`|重启|
|`cache.enabled`|`true`|重启|
|`cache.overview_ttl`|`15`|重启|
|`cache.ranking_ttl`|`600`|重启|
|`logging.private_content`|`true`|重启|
