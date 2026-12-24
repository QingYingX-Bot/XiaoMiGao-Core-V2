# MiGao 配置字段

由 `pnpm docs:config` 从框架默认配置生成。只列框架默认值，不读取实例，也不导入第三方插件 schema。目录、迁移和优先级见[配置指南](../configuration.md)。

生效列给出可靠的应用方式。热读指启用监听后，文件变更约 5 秒通过校验，后续读取使用新值。已创建的连接和任务仍需重启。PM2 表内为生成模板，生成时注入实例路径、进程名、解释器和环境。

## adapters/milky.yaml

|字段|默认值|生效|
|---|---|---|
|`enable`|`false`|重启|
|`host`|`"127.0.0.1"`|重启|
|`port`|`3000`|重启|
|`prefix`|`""`|重启|
|`access_token`|`""`|重启|
|`connection`|`"ws"`|重启|
|`webhook.path`|`"/milky"`|重启|
|`ws.heartbeat`|`30`|重启|
|`ws.reconnect_interval`|`10`|重启|
|`http_timeout`|`15`|重启|

## adapters/satori.yaml

|字段|默认值|生效|
|---|---|---|
|`enable`|`false`|重启|
|`http_endpoint`|`"http://127.0.0.1:5140/satori/v1"`|重启|
|`ws_endpoint`|`"ws://127.0.0.1:5140/satori/v1/events"`|重启|
|`token`|`""`|重启|
|`platform`|`"satori"`|重启|
|`timeout`|`60000`|重启|
|`heartbeat_interval`|`10000`|重启|

## compat.yaml

|字段|默认值|生效|
|---|---|---|
|`enabled`|`false`|重启|
|`timeout_ms`|`15000`|重启|
|`intercept`|`true`|重启|
|`ecosystems.koishi.enabled`|`false`|重启|
|`ecosystems.koishi.plugins`|`[]`|重启|
|`ecosystems.koishi.config`|`{}`|重启|
|`ecosystems.gscore.enabled`|`false`|重启|
|`ecosystems.gscore.python`|`""`|重启|
|`ecosystems.gscore.env`|`{}`|重启|
|`ecosystems.astrbot.enabled`|`false`|重启|
|`ecosystems.astrbot.python`|`""`|重启|
|`ecosystems.astrbot.env`|`{}`|重启|

## core.yaml

|字段|默认值|生效|
|---|---|---|
|`no_handler_tip`|`false`|热读|
|`no_handler_tip_prefix`|`"#"`|热读|
|`max_old_space_size`|`0`|重启|
|`update_time`|`0`|重启|
|`restart_time`|`0`|重启|
|`update_cron`|`null`|重启|
|`restart_cron`|`null`|重启|
|`stop_cron`|`null`|重启|
|`start_cron`|`null`|重启|
|`cache_group_member`|`true`|重启|
|`online_msg_exp`|`1440`|重启|
|`file_to_url_time`|`1`|重启|
|`file_to_url_times`|`null`|重启|
|`msg_type_count`|`false`|仅旧宿主兼容，新统计忽略|
|`/→#`|`true`|重启|
|`proxyAddress`|`null`|重启|
|`file_max_bytes`|`33554432`|重启|
|`file_max_count`|`512`|重启|
|`compat.spoof_yunzai`|`false`|重启|
|`compat.globals`|`true`|重启|
|`compat.game_aliases`|`false`|重启|
|`compat.ecosystem_preload`|`false`|重启|
|`compat.runtime`|`true`|重启|
|`perf.event_max_pending`|`256`|重启|
|`perf.metrics`|`true`|重启|
|`perf.count_flush_ms`|`1000`|仅旧宿主兼容，新统计忽略|

## groups.yaml

|字段|默认值|生效|
|---|---|---|
|`default.groupCD`|`500`|热读|
|`default.singleCD`|`2000`|热读|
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
|`log_style`|`"default"`|重启|
|`log_dedupe`|`10`|重启|
|`log_msg`|`true`|重启|
|`log_msg_length`|`60`|重启|
|`log_rule_length`|`80`|重启|

## permissions.yaml

|字段|默认值|生效|
|---|---|---|
|`autoFriend`|`1`|热读|
|`autoGroup`|`0`|热读|
|`autoQuit`|`50`|热读|
|`masterQQ`|`["stdin"]`|热读|
|`master`|`["stdin:stdin"]`|热读|
|`disablePrivate`|`false`|热读|
|`disableMsg`|`"私聊功能已禁用，仅支持发送cookie，抽卡记录链接，记录日志文件"`|热读|
|`disableAdopt`|`["stoken"]`|热读|
|`whiteGroup`|`null`|热读|
|`whiteUser`|`null`|热读|
|`blackGroup`|`null`|热读|
|`blackUser`|`null`|热读|

## plugins.yaml

|字段|默认值|生效|
|---|---|---|
|`builtin_adapters`|`["stdin","mock"]`|重启|
|`disabled_system`|`["add","mys-ck-compat"]`|重启|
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
|`cache.private_cooldown_ttl`|`10`|重启|
|`cache.keyword_context_ttl`|`2592000`|重启|

## renderer.yaml

|字段|默认值|生效|
|---|---|---|
|`name`|`null`|重启|
|`concurrency`|`2`|重启|
|`max_pending`|`64`|重启|
|`init_timeout_ms`|`10000`|重启|

## renderers/puppeteer.yaml

|字段|默认值|生效|
|---|---|---|
|`chromiumPath`|`null`|重启|
|`puppeteerWS`|`null`|重启|
|`headless`|`"new"`|重启|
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
|`timezone`|`"Asia/Shanghai"`|已有库执行重算|
|`database.batch_size`|`100`|重启|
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
|`ranking.avatar_hosts`|`[]`|重启|
|`ranking.format`|`"image"`|重启|
|`cache.enabled`|`true`|重启|
|`cache.overview_ttl`|`15`|重启|
|`cache.ranking_ttl`|`600`|重启|
|`logging.private_content`|`true`|重启|

## storage.yaml

|字段|默认值|生效|
|---|---|---|
|`dialect`|`"sqlite"`|由使用该配置的插件决定|
|`storage`|`"data/db/data.db"`|由使用该配置的插件决定|
|`logging`|`false`|由使用该配置的插件决定|
