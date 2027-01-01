# MiGao 自用配置指南

安装目录的 `defaults/` 随代码更新。运行目录的 `config/` 保存实例值，已从源码管理中排除。实例可以只写需要覆盖的字段，省略项使用默认值。

## 按用途找文件

|实例内相对路径|用途|
|---|---|
|config/core.yaml|核心开关、消息队列、堆上限、定时控制|
|config/logger.yaml|日志等级、通道分流、格式、截断|
|config/plugins.yaml|内置模块选择、加载超时、文件监听、并发、重载保护|
|config/compat.yaml|云崽兼容开关（runtime）与旧插件读取的 legacy 字段|
|config/groups.yaml|群规则、别名、响应模式|
|config/permissions.yaml|主人、黑白名单、好友和入群策略|
|config/statistics.yaml|采集、媒体、规则、时区、榜单、缓存与日志|
|config/redis.yaml|Redis 地址、认证、库号、自动启动、内存降级|
|config/server.yaml|HTTP、HTTPS、鉴权、跳转|
|config/renderer.yaml|后端选择、并发、队列、初始化期限|
|config/pm2.yaml|运维进程名、脚本、环境、内存重启阈值|
|config/renderers/puppeteer.yaml、shotium.yaml|浏览器、静态渲染、保留策略等|
|config/plugins/名称.yaml|框架 makeConfig 管理的普通插件配置|

内置入口由 `plugins.yaml` 选择。`builtin_adapters` 默认 [stdin, mock]，mock 还需要 `MIGAO_MOCK=1`（`MIGAO_MOCK=stdin` 同时开启标准输入事件注入）。`disabled_system` 默认为空数组（内置系统插件全部启用）。两者均按区分大小写的文件名填写，省略 .js，数组整体替换，修改后重启。独立安装的插件不受内置名单限制。数据目录变量和目录结构见[目录说明](storage-layout.md)。

`config/core.yaml → slash_to_hash` 控制消息开头的 `/` 是否自动转为 `#`（默认开启）。`config/core.yaml → process_isolation.stats` / `process_isolation.adapters` 默认关闭；开启后由 PM2 分别拉起统计宿主和 ICQQ / QQBot 适配器宿主，修改后需要重启实例，详见[架构说明](architecture.md)。`config/compat.yaml → yunzai.runtime` 控制是否为消息挂载 `e.runtime`；`yunzai.mysWebp` / `yunzai.mysWebpQuality` 控制 Mys-plugin 回复中的 PNG 图片是否在发送前转成 WebP（默认开启，质量 90，不修改 Mys-plugin 源码）；`yunzai.legacy` 存放 Mys-plugin 读取的兼容字段（`proxyAddress`、`msg_type_count`），通过 `cfg.bot` 视图继续暴露（例如 Mys 读取 `cfg.bot.proxyAddress`）。

`MIGAO_RUNTIME_DIR` 指定实例工作目录。相对运行目录从启动命令所在目录解析一次，CLI 和直接入口向子进程传递绝对路径。`MIGAO_CONFIG_DIR` 指向完整的配置根。相对路径按实例目录解析。使用自定义目录时，将表内的 config 替换成该目录。离线管理、直接启动、PM2、tune 和插件管理使用同一套路径。已有 PM2 文件保持原样，切换实例路径时请核对 cwd、script、进程名和环境。新生成的 PM2 文件从 defaults/pm2.yaml 取模板。

环境变量统一在 `src/bootstrap/env.js` 解析：当前变量为 `MIGAO_RUNTIME_DIR`、`MIGAO_CONFIG_DIR`、`MIGAO_PLUGINS_DIR`、`MIGAO_PROCESS_NAME`、`MIGAO_SESSION`、`MIGAO_REDIS`、`MIGAO_DATA_DIR`、`MIGAO_RUN_DIR`、`MIGAO_LOG_DIR`、`MIGAO_TEMP_DIR`、`MIGAO_RENDERERS_DIR`、`MIGAO_MOCK` 和 `MIGAO_FORCE_TTY`。旧 `XMG_RUNTIME_DIR`、`XMG_PROCESS_NAME`、`FORCE_TTY`、`MIGAO_MOCK_STDIN` 仅作低优先级回退；`JIULI_*` 不再读取。空字符串视为未设置。`MIGAO_CHILD`、`MIGAO_PID`、`MIGAO_STOPPING_PID`、`MIGAO_INSTALL_ROOT` 由框架内部使用。

## 读取和生效

1. 同名默认文件先读，实例覆盖在后。对象递归合并，数组整体替换，false、0、空数组和允许为空的 null 不丢失。插件配置使用插件自己声明的默认值和校验器，框架只合并和保存。
2. 业务读取沿用 cfg.bot、cfg.getPerf()、cfg.getOther() 等接口。群规则按 default、机器人:default、群、机器人:群的顺序覆盖。主人标识仅按首个冒号拆分，主人权限按当前事件所属机器人账号计算；适配器绑定真实号码后，框架仍会用保留的原始平台 ID 匹配已有主人项。系统主人命令一次写入 master 和 masterQQ。账号绑定由插件维护，框架只读取通用主人权限。
3. 默认插件并发 auto，按 CPU 并行度计算，上限 8。当前自用实例显式保留 4。Redis 模板 DB 9，降级开关位于 redis.yaml。降级到内存时重启会丢数据。
4. 核心文件监听忽略初次扫描，新增、修改和删除防抖约 5 秒。解析或已定义的字段校验失败保留上一份有效配置。启动开关、连接、渲染器和任务建议重启应用。需要独立轮询配置的插件应在自己的资源范围内监听和清理。管理权限在成功重读后的下一次指令生效，连接参数变化后由插件同步账号。
5. 日志按通道分目录保存，由 `config/logger.yaml → log_channels` 控制。`framework`、`process`、`stats`、`adapter`、`sdk` 可分别设置 `console` 和 `file` 等级，值可为 `trace` 到 `fatal`、`off` 或 `false`。Core 的框架日志写入 `runtime/logs/debug/framework.日期.log`，独立适配器宿主的生命周期/IPC/配置日志写入 `runtime/logs/process/icqq.日期.log`、`process/qqbot.日期.log`，统计进程与统计计数写入 `runtime/logs/debug/stats.日期.log`，适配器业务日志写入 `runtime/logs/adapters/适配器-账号.日期.log`，SDK 协议和原始事件写入 `runtime/logs/sdk/适配器-账号.日期.log`；不再生成顶层 `migao.*`、`command.*`、`error.log`。`log_level: off` 会关闭全部日志，终端显示由各通道的 `console` 独立决定。`log_retention_days` 默认 `7`，保留当天及前 6 天，启动、跨天或配置热更新时清理更早的按日日志；设为 `0`、`false` 或 `off` 可关闭清理。通道配置和 `log_level` 在 Core 进程支持热读；Adapter / Stats 子进程不再监听完整配置文件，修改后需重启对应子进程生效。ICQQ/QQBot 适配器不再需要单独打开 SDK DEBUG：ICQQ SDK 等级根据 `log_channels.sdk` 的有效等级自动推导，原始消息快照仅在 SDK DEBUG 文件/终端可用时生成；QQBot 收到的原始 SDK 事件和发送请求同样写入 `sdk` 通道。
6. [字段表](configuration-reference.md)由 `pnpm docs:config` 生成，使用 `pnpm docs:check` 检查漂移。字段表只包含框架默认配置，插件字段由插件文档说明。

## 离线检查

先安装依赖并构建。以下命令不会启动机器人，也不发起平台登录。

```sh
node migao.mjs config list
node migao.mjs config check
node migao.mjs config show
node migao.mjs config diff
```

list 列出框架已知路径。check 检查 YAML 对象及受管字段和账号结构，不能验证外部服务连通性、账号权限或任意插件自定义字段。show 与 diff 提供脱敏摘要，后者只列有差异的分区。插件配置由插件提供的脱敏摘要函数输出。

框架不提供旧配置/旧数据迁移工具，也不再提供 `cfg.jiuli` 专用兼容视图；`jiuli.yaml` 不属于标准配置分区。

## 校验和运行边界

- Redis 库号、端口、并发等数值字段不可显式填 null。省略字段可使用默认值。DB 0 和禁用计时器用的 0 仍按相应字段范围处理。Puppeteer 的 puppeteerTimeout 允许留空。
- 主人和名单项须为非空标识或安全整数。日志等级支持 trace、debug、info、command、mark、warn、error、fatal、off。无效变更不会替换上一份已验证的快照。
- 普通插件通过 makeConfig 创建配置后，在启用监听时响应 add、change、unlink，连续变更在最后一次事件后约 5 秒重读。每次从初始默认值、当前文件、插件强制项依次合并。删除字段或文件会恢复相应默认值，旧的自定义字段不会残留。插件应读取返回的配置对象，不要长久缓存其中的嵌套引用。
- 新实例的模板只含 default。实例中显式写入的示例群规则不会被自动删除。
- 已有 PM2 文件按 MIGAO_PROCESS_NAME 选择唯一应用，脚本真实路径须为本次安装的 app.js。显式解释器须为可执行的 node 或 nodejs，检查工作目录、实例名和配置根，旧 XMG 运行目录与进程名也不能冲突。使用 `node migao.mjs config check` 诊断。没有文件时仍允许首次初始化生成。
- `node migao.mjs tune` 与 `tune --revert` 支持 JSON 和 YAML。多应用 PM2 备份按进程名区分，回退只修改目标的堆参数和内存阈值。新调优在各份 `.tune-bak` 旁生成 `.sha256` 校验文件。还原时完整目标先恢复。仅剩校验文件或校验失败时保留异常目标，命令返回非零状态。找回正确原件后再执行回退。旧备份无校验文件时仍可读取，无法判断其原始完整性。当前目标完全没有备份和校验记录时保留旧默认值回退行为，清除目标堆上限并恢复默认阈值。不要同时删除备份及其校验文件。core 和 Puppeteer 的调优文件属于整个实例，分离实例应各用自己的配置根。

## 安全与本地接口

- 未配置 `server.auth` 时，默认只信任直连的本机回环和 `trust_local_network` 允许的内网地址；带 `X-Forwarded-For`、`X-Real-IP`、`Forwarded`、`CF-Connecting-IP` 的请求按公网处理并拒绝，除非设置 `allow_remote: true`。
- `public` 路径按完整路径段匹配；协议端 WebSocket 路径不要加入 `public`。带 `Origin` 的 WebSocket 连接不享受本机/内网免鉴权，协议端需配置与 `server.auth` 相同的令牌。
- 本地停止接口只接受回环地址的 `POST /exit`，并需携带 `x-migao-exit: 1`；`node app.js stop` 已按此发送。
- 主人身份按本机 `permissions.yaml` 重新计算，事件自报的 `isMaster` 不生效；私聊中 `owner` / `admin` 规则不会放行。

## 浏览器选择与目录


外部端点优先。启动本地浏览器时依次尝试显式路径、安装目录下的 `renderers/puppeteer/runtime/chrome/chrome-headless-shell`、系统候选以及 Puppeteer 缓存。安装检测和自动选择共用 `src/build/browser-discovery.cjs`。自动发现检查可执行权限、链接和脚本开头 16 KiB 内常见的 Snap 调用。显式指定 Snap 只警告。自定义启动器仍需自行验证。

项目内的 Chrome Headless Shell 需要完整的同版本资源目录。更换主机时可直接使用系统安装或另设路径。默认临时用户目录交给 Puppeteer 管理，实例不再递归删除共享的 temp/puppeteer。显式 userDataDir 由操作者负责维护。

## 缓存和路径覆盖

非统计存储的 namespace、cache 和 legacy_cache_read 见[Redis 约定](redis.md)。[统计](statistics.md)使用独立 SQLite，历史键保留。默认运行文件位于实例 runtime 下，路径选择、停机维护与恢复见[目录说明](storage-layout.md)。内置模块名单修改后需要重启，已加载实例不会被配置监听直接卸载。



### 实例目录校验

配置根、插件根、data、run、logs、temp 和 cache 必须彼此独立，不得包含或覆盖源码、默认配置、开发和渲染目录。CLI 在执行配置检查、安装与启动命令前解析这些路径。新 PM2 文件固定绝对插件目录，现有文件不自动改写。显式覆盖值与当前实例不一致时先核对环境变量。内置安装和更新命令同样使用实例插件目录。
