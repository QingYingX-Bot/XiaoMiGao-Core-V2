# MiGao 自用配置指南

安装目录的 `defaults/` 随代码更新。运行目录的 `config/` 保存实例值，已从源码管理中排除。实例可以只写需要覆盖的字段。旧实例迁移保留显式值，包括恰好等于默认值的设置。

## 按用途找文件

|实例内相对路径|用途|旧来源|
|---|---|---|
|config/core.yaml|核心开关、消息队列、统计、堆上限、定时控制|bot、migao、jiuli|
|config/logger.yaml|日志等级、格式、截断|bot 的 log_*|
|config/plugins.yaml|内置模块选择、加载超时、文件监听、并发、重载保护|bot 与 migao 的插件设置|
|config/compat.yaml|云崽插件兼容开关（game_aliases / ecosystem_preload / runtime）|compat|
|config/groups.yaml|群规则、别名、冷却|group|
|config/permissions.yaml|主人、黑白名单、好友和入群策略|other|
|config/statistics.yaml|采集、媒体、规则、时区、榜单、缓存与日志|独立配置|
|config/storage.yaml|预留 SQL 字段及 cfg.db 兼容读取。Redis、Level 和自管插件数据库各自配置|db|
|config/redis.yaml|Redis 地址、认证、库号、自动启动、内存降级|redis 与 migao.redis_fallback|
|config/server.yaml|HTTP、HTTPS、鉴权、跳转|server|
|config/renderer.yaml|后端选择、并发、队列、初始化期限|renderer|
|config/pm2.yaml|运维进程名、脚本、环境、内存重启阈值|原位保留|
|config/adapters/milky.yaml、satori.yaml|对应适配器参数|milky、satori|
|config/renderers/puppeteer.yaml、shotium.yaml|浏览器、静态渲染、保留策略等|原位保留，旧 bot 浏览器设置转入 Puppeteer|
|config/plugins/名称.yaml|框架 makeConfig 管理的普通插件配置|按需写入，独立插件自管文件不自动移动|

内置入口由 `plugins.yaml` 选择。`builtin_adapters` 默认 [stdin, mock]，mock 还需要 `MIGAO_MOCK=1`。`disabled_system` 默认 [add, mys-ck-compat]。两者均按区分大小写的文件名填写，省略 .js，数组整体替换，修改后重启。独立安装的插件不受内置名单限制。数据目录变量和旧版升级见[离线迁移指南](storage-layout.md)。

`config/compat.yaml → yunzai.ecosystem_preload` 与 `package.json` 的 `#miao` 映射用于外部安装的 `plugins/miao-plugin`；未安装 miao-plugin 时预加载会被忽略。

`MIGAO_RUNTIME_DIR` 指定实例工作目录。相对运行目录从启动命令所在目录解析一次，CLI 和直接入口向子进程传递绝对路径。`MIGAO_CONFIG_DIR` 指向完整的配置根，优先于旧变量 `JIULI_CONFIG_DIR`。相对路径按实例目录解析。使用自定义目录时，将表内的 config 替换成该目录。离线管理、直接启动、PM2、tune 和插件管理使用同一套路径。已有 PM2 文件保持原样，切换实例路径时请核对 cwd、script、进程名和环境。新生成的 PM2 文件从 defaults/pm2.yaml 取模板。

## 读取和生效

1. 同名默认文件先读，实例覆盖在后。对象递归合并，数组整体替换，false、0、空数组和允许为空的 null 不丢失。插件配置使用插件自己声明的默认值和校验器，框架只合并和保存。
2. 业务读取沿用 cfg.bot、cfg.getPerf()、cfg.getOther() 等接口。群规则按 default、机器人:default、群、机器人:群的顺序覆盖。主人标识仅按首个冒号拆分。系统主人命令一次写入 master 和 masterQQ。账号绑定由插件维护，框架只读取通用主人权限。
3. 默认插件并发 auto，按 CPU 并行度计算，上限 8。当前自用实例显式保留 4。Redis 模板 DB 9，降级开关位于 redis.yaml。降级到内存时重启会丢数据。
4. 核心文件监听忽略初次扫描，新增、修改和删除防抖约 5 秒。解析或已定义的字段校验失败保留上一份有效配置。启动开关、连接、渲染器和任务建议重启应用。需要独立轮询配置的插件应在自己的资源范围内监听和清理。管理权限在成功重读后的下一次指令生效，连接参数变化后由插件同步账号。
5. [字段表](v2/configuration-reference.md)由 `pnpm docs:config` 生成，使用 `pnpm docs:check` 检查漂移。字段表只包含框架默认配置，插件字段由插件文档说明。

## 离线检查和迁移

先安装依赖并构建。以下命令不会启动机器人，也不发起平台登录。

```sh
node migao.mjs config list
node migao.mjs config check
node migao.mjs config show
node migao.mjs config diff
```

list 列出框架已知路径。check 检查 YAML 对象及受管字段和账号结构，不能验证外部服务连通性、账号权限或任意插件自定义字段。show 与 diff 提供脱敏摘要，后者只列有差异的分区。插件配置由插件提供的脱敏摘要函数输出。

旧版升级先停止实例，备份旧配置、插件配置、依赖锁和对应源码，再在同一实例环境执行以下命令。已迁移的实例无需重复执行。

```sh
node migao.mjs config migrate --dry
# 核对目标路径后再执行写入
node migao.mjs config migrate
node migao.mjs config check
```

预演与正式迁移在拆分前检查旧 YAML 对象和 perf 等字段，再逐来源校验拆分结果，最后检查合并后的目标。空旧文件、null 根、数组根和非法 perf 都会中止迁移。旧 other.yaml 中的 masters、masterQQs 会转换为 master、masterQQ。两套授权不一致时先人工核对，迁移不会任选一套。当前 permissions.yaml 拒绝复数字段。

迁移读取旧 config/config 目录或旧平铺配置根，jiuli 先于 migao 合并。同时发现两种旧布局时拒绝迁移。冲突目标默认拒绝覆盖，内容相同的目标也先验证再归档。Puppeteer 已配置的浏览器字段优先，null 或空字符串才从旧设置补值，明确设置的超时 0 保留。原件移到配置根同级的 .migao-config-backup-* 私有目录，写入后逐份重读，普通写入错误回滚。遇到断电、权限故障或混用多套目录时先核对原件和目标，禁止并发迁移。自管插件的历史 YAML 和代码目录内的旧渲染器 config.yaml 需要单独核对。

回退时先停实例并另存现有配置。将迁移前完整备份配合旧代码、原目录结构和匹配的锁文件恢复。迁移器的原件目录只包含移动过的文件。不要把该目录、账号配置或 PM2 环境提交入库。

## 校验和运行边界

- Redis 库号、端口、并发等数值字段不可显式填 null。省略字段可使用默认值。DB 0 和禁用计时器用的 0 仍按相应字段范围处理。Puppeteer 的 puppeteerTimeout 允许留空。
- 主人和名单项须为非空标识或安全整数。日志等级支持 trace、debug、info、command、mark、warn、error、fatal、off。无效变更不会替换上一份已验证的快照。
- 普通插件通过 makeConfig 创建配置后，在启用监听时响应 add、change、unlink，连续变更在最后一次事件后约 5 秒重读。每次从初始默认值、当前文件、插件强制项依次合并。删除字段或文件会恢复相应默认值，旧的自定义字段不会残留。插件应读取返回的配置对象，不要长久缓存其中的嵌套引用。
- 当前实例保留旧模板中三条示例群规则。新实例的模板只含 default。迁移不会自动删除与示例相同的显式规则。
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



### 实例目录校验（Z88）

配置根、插件根、data、run、logs、temp 和 cache 必须彼此独立，不得包含或覆盖源码、默认配置、开发和渲染目录。CLI 在执行配置迁移、安装与启动命令前解析这些路径。新 PM2 文件固定绝对插件目录，现有文件不自动改写。显式覆盖值与当前实例不一致时先核对环境变量。内置安装和更新命令同样使用实例插件目录。
