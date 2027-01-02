# MiGao 变更记录

自 1.0.0 起由 MiGao 独立记录；基于 JiuLi 4.5.1 及以前的上游历史见 [CHANGELOG.JL.md](CHANGELOG.JL.md)。

## [未发布]

- 命令统计改为按最终成功完成的规则命令计数：无前缀别名（如 `jrzz`、`jrys`、`鹿`）也计入，使用 `插件/方法` 作为安全标签；权限不足、返回 false、执行失败、上下文钩子和定时任务不计入。历史无前缀记录查询时自动按同一规则归并。
- 修复 Shotium 适配层对 PNG 请求透传 `quality` 导致渲染报错并回退 Puppeteer 的问题；PNG 忽略 `quality`，JPEG/WebP 保持透传。
- 增加 Mys-plugin 回复图片兼容转换：仅对 `Mys-plugin` 来源的 PNG 图片在发送前转成 WebP，可通过 `config/compat.yaml → yunzai.mysWebp` 关闭。
- 移除 `JiuLi*` 类名/类型别名、`jiuli` 配置特殊分支及 `JIULI_*` 环境变量回退；兼容范围收敛为 Mys-plugin 实际使用的旧路径与事件接口。
- ICQQ 适配器新增 `#ICQQ` / `#icq` / `#icqq 统计` 状态块（版本、协议版本/设备、连接状态、运行时长与收发统计），并新增 `#ICQQ帮助` / `#icqq help`。
- 适配器命令权限收敛：ICQQ 的 `#QQ账号`、`#QQ配置`、`#ICQQ`、`#ICQQ帮助`、`#Bot上线` 与 QQBot 的 `#QQBot`、`#QQBot帮助`、`#QQBot账号`、`#QQBot配置`、`#QQBot测试` 及管理命令全部跟随各自 `permission`（默认 `master`，即仅主人）；普通用户只保留 `#米糕绑定` / `#米糕接受绑定`（含群绑定）绑定流程。新增 QQBot 状态总览 `#QQBot`。
- 适配器命令整理：ICQQ 与 QQBot 的 `#QQ账号`/`#QQBot账号` 改为脱敏摘要（QQ 号、AppID 遮挡，带启用/在线状态），新增只读 `#QQ配置`/`#QQBot配置`；移除 `#QQ设置`、`#QQ签名`、`#QQBot设置<账号>:<凭据>` 等聊天内凭据指令（凭据只在 `node migao.mjs` CLI 配置）；`#QQBot自动审批` 权限跟随 `permission`。
- QQBot 官机合并转发自动降级：`node` 节点合并为文本消息，超长按自然边界拆分且不截断；超过 5 条被动回复时改发完整 `.txt` 文件，文件失败回退前 4 段并明确提示。
- 群绑定：目标群内没有在线普通 QQ 机器人时记住该官方群不可绑定，后续隐藏“绑定本群”按钮与群绑定提示；手动重试成功会清除该状态。
- 重构 `#诊断`：按运行环境/服务状态/账号与适配器/插件与性能/日志与最近收发分组输出；Puppeteer 与 Shotium 分别显示浏览器/Worker 状态，不再把 Chromium 未启动误写到 Shotium 上。
- 界面显示名调整：适配器插件名 `QQBotAdapter` / `ICQQAdapter` 改为 `QQBot适配器` / `QQ适配器`；平台分布与状态页适配器显示统一为 `QQ` / `QQBot`（日志前缀与内部存储标识保持不变）。
- 跨适配器账号与群路由：新增 `Bot.accounts`、`Bot.cachedGroupMembership`、`Bot.groupMembership`、`Bot.findAccountsInGroup`、`Bot.routeGroupMessage`、`Bot.shouldSkipDuplicateGroupMessage`；QQBot 与 ICQQ 同群消息按当前在线和群缓存动态选择主处理账号，另一适配器跳过重复归档与分发。
- QQBot 插件新增 `#米糕绑定群<群号>`（ICQQ 群内一次性探针自动确认）与 `#米糕绑定<QQ号>` / `#米糕接受绑定 <确认码>` 用户绑定；统计层按正式绑定归并身份与水群榜，新增 `#水群去重` 标记历史跨适配器重复消息。
- 新增独立 ICQQ 适配器插件（`plugins/ICQQ-Plugin`，独立仓库）：群聊/好友消息、戳一戳、Markdown/按钮、媒体上传、统计解析与跨适配器路由接入。
- ICQQ 适配器完善：icqq `log4js` 日志统一桥接到 `sdk:ICQQ:<uin>`；账号与签名配置改由本机 `node migao.mjs icqq doctor|status|login|sign|remove` 管理（隐藏输入、原子写、`0600`），聊天指令只读并引导本机命令；断线 5 秒自动重连并新增 `#Bot上线` 手动重试；文件发送补齐 `fid` 与投递统计；实测个人 QQ 号 Markdown/按钮被平台 `-70` 拒绝，默认保持关闭。
- 日志按通道分目录输出：`framework`/`stats` 写入 `runtime/logs/debug/`，适配器业务日志写入 `runtime/logs/adapters/`，SDK 原始事件写入 `runtime/logs/sdk/`；`config/logger.yaml → log_channels` 可分别设置终端与文件等级。新增 `log_retention_days`（默认 7 天）自动清理过期按日日志；`log_dedupe` 默认关闭（0）。
- 新增可选的统计采集起点 `statistics.start_at`，保留原有消息分发与帮助功能。主帮助保留独立水群榜单，仅将统计查询合并为水群统计、水群查询、命令统计和水群机器人四类，兼容原命令与权限。
- 修正命令调用人数跨会话重复计算、回复投递的来源插件缺失及嵌套媒体保留路径和查询参数的问题。

- 修复回复图片时发送归档把二进制展开成巨型 JSON 导致的日志延迟。出站媒体仅保存元数据；DEBUG 下慢回复附适配器、统计及其他耗时。渲染计数改用“该模板今日第 N 次”。

- 上游同步至 JiuLi 4.5.4。其词条重放修复仅涉及 MiGao 已移除的插件，不恢复该插件。
- 统计报表使用独立只读线程；批量暂存支持逐条恢复，日志计数异常不再阻断正常入库。可选自动备份默认关闭。

### 新增

- `#状态` 完整重构为扁平监控报表：机器人账号（昵称(QQ号)、状态、联系人、今日/累计统计）、框架消息趋势、CPU/内存/Swap/核心/温度/降额、磁盘与 IO、网络趋势、Redis 与 SQLite 健康、渲染缓存/队列、Node 事件循环、消息处理耗时、进程和系统信息。新增后台 5 秒采样器与 5 分钟趋势缓存，异常集中提示；状态渲染失败回落完整文字摘要。
- 统计图片中的机器人账号显示统一为 `昵称(QQ号)`（无昵称时显示 QQ 号），仅影响展示，查询和统计仍按账号标识匹配。
- `#水群统计` 专注群发言；私聊概览并入 `#消息统计`，兼容旧总统计命令。增加本人消息与命令查询、分群及全局命令排行、全局收发与机器人账号对比。
- 渲染结果行展示今日模板、插件、全局请求变化和缓存命中计数，排除探针。
- `#帮助` 改为固定 740px 宽帮助图（2 列 × 340px，卡片间距 12px，外边距 24px），按身份过滤公开/主人分组，失败回落文字；`#水群帮助` 使用同一套帮助数据与模板。
- `#状态` 改为 `systeminformation` 状态面板（系统/主机/CPU/内存/Swap/磁盘/网络/Redis/进程 Top 6），TTL 10 秒，Shotium/Puppeteer 渲染，失败回落文字。
- 新增 `#命令统计 [QQ号|OpenID|@成员] [周期]`（默认本人本月，普通成员查他人仅限本群）：统计最终命中的命令调用次数、插件分布、调用趋势与失败/无权限/未识别数量。
- 新增 `#渲染统计 [日|周|月|年|总] [N|all]` 与 `#渲染重启`：记录模板、插件、后端、格式、耗时、字节与失败归因。
- `message_processing` 增加 `command_text` 与查询索引（SQLite schema v4）；新增 `render_events` 渲染明细表（SQLite schema v5）；渲染明细增加机器人标识与索引（v6）；新增 `messages.duplicate_of` 字段与索引用于跨适配器重复消息（v7）。
- 渲染日志拆分 `HTML 已生成` / `渲染完成` / `发送` 阶段，记录排队、模板、后端、布局、光栅、编码耗时；Shotium Worker 返回引擎统计。
- 慢插件统计排除 `reply` 发送耗时，避免图片上传慢误报为插件慢。

### 变更

- 统计头像默认白名单改为 QQ 头像域名（`q1.qlogo.cn`、`q2.qlogo.cn`、`q3.qlogo.cn`、`q4.qlogo.cn`、`q.qlogo.cn`），仍可通过 `statistics.ranking.avatar_hosts` 自定义，空数组表示不限制公网 HTTPS 域名。
- 状态页磁盘面板在只展示前 4 个挂载点时标注总数；移除无效的 `ambiguous` 状态分支和未使用导入；`#插件加载/#插件速度/#插件耗时` 改为整词匹配。
- 文档同步：验收基线 SQLite 结构版本 v6、README 可见性权限说明、统计文档接口列表与重复链接。
- 环境变量统一由 `src/bootstrap/env.js` 解析：`MIGAO_*` 优先，旧 `XMG_*` / `JIULI_*` 低优先级回退；`MIGAO_MOCK_STDIN` 合并为 `MIGAO_MOCK=stdin`，`FORCE_TTY` 改为 `MIGAO_FORCE_TTY`。
- 移除旧配置/旧数据迁移工具（`config migrate`、`data check`、`data migrate`）及插件清单的 `config.legacy` / `dataMigration` 字段；旧平铺配置与旧 `jiuli.yaml` 不再读取，`cfg.jiuli` 固定为空对象。
- `/→#` 消息前缀转换迁入核心配置 `core.yaml → slash_to_hash`（默认开启），不再作为云崽兼容字段由 `compat.yaml` 提供。
- 统一页脚品牌为 `Created By MiGao v<版本号>`（版本号读取 `package.json`），替换原有 `Created By MiGao · Based on JiuLi`；新增 `MIGAO_NAME` / `migaoVersion` / `migaoFooter` 公共导出。
- 命令统一要求 `#` 前缀，移除 JiuLi 帮助/菜单别名，并清理统计与榜单旧别名。
- 修复 `#状态pro` 双栏末行多余底线、`#水群机器人` 周期别名、Redis DB 识别及状态头像白名单配置读取。
- 状态卡片去掉最后一行多余底部分隔线，并移除页脚上方多余横线，避免卡片底部与页脚之间出现额外线条。
- 机器人账号卡片去除重复的在线状态/累计统计：累计仅在今日数据不同时作为指标副行显示。
- 状态报表改为轻量面板分组，提升层级辨识度；修复 QQBot 占位头像或低清 0/0 地址导致机器人账号头像不显示，按 QQ 号回退 qlogo。
- 拆分 `#状态` 与 `#状态pro`：`#状态` 使用 1000px 宽运行摘要，`#状态pro` 保留 1120px 完整监控；两者共用采样器，均仅主人可用。
- 状态报表重排为紧凑面板网格：`#状态` 账号/框架、磁盘/(网络+健康) 成组；`#状态pro` 资源/进程、磁盘/网络成组，其余关键区块全宽；收紧字号与图表高度，避免卡片大小不一和大块空白。
- 修正状态图内存使用率口径：按 `total - available` 计算实际占用，缓存单独显示，避免 Linux 可回收缓存触发误报；CPU 热降频改为每轮读取传感器并显示累计降频次数/时长。

- 修复标准输入提示符 `> ` 与日志输出共用终端行、导致后续日志前出现 `> ` 前缀的问题；写日志前会擦除提示符并在写完后恢复。
- 日志场景标签区分身份颜色（主人红 / 群主黄 / 管理员绿）；QQBot 群资料刷新日志从 `INFO` 降为 `DEBUG`，避免启动或缓存刷新时刷屏。
- 通过 `src/storage/sqlite/node-sqlite.ts` 加载内置 SQLite 时过滤 `SQLite is an experimental feature` 警告，其他 Node 警告保持原样。
- Puppeteer 后端适配 `scale`（`deviceScaleFactor`），默认 `scale: 2`，与 Shotium 清晰度保持一致。
- `#渲染统计` 卡片与文字摘要增加缓存命中次数和命中率展示。
- 重构 `#状态` / `#命令统计` / `#渲染统计` 模板：参考椰奶状态页的信息层级，改为无卡片扁平报表布局（账号概览、硬件环形仪表、磁盘、网络与 Redis、系统信息、进程/排行/分布）。
- 精简消息和命令日志：`DEBUG [Stats]` 展示收发及群成员计数变化，插件完成行展示今日命令总数和当前命令调用次数；普通聊天不再输出内部状态。
- 渲染清晰度与日志：`ShotiumBackend` 透传 `scale`，默认 `scale: 2`；渲染完成日志改为 `MARK` 并显示格式、尺寸、体积与耗时，`HTML 已生成` 日志改用模板 key 不再打印完整路径。
- 渲染缓存：按模板内容与输出选项做内容哈希，支持内存 LRU 与可选磁盘缓存（`renderer.yaml → cache`）；命中缓存跳过后端渲染并记录 `cache_hit`。
- Shotium 兼容性：渲染后 HTML 含 `<script>` 或 `<iframe>`/`<frame>`/`<object>`/`<embed>` 时自动使用 Puppeteer；Shotium 报错或子资源失败时自动尝试 Puppeteer 并记住不兼容模板（Worker 进程级故障不永久记忆）。
- 移除独立 `#统计` 命令，消息统计查询并入水群统计体系；`#状态` 收紧为仅主人。
- 权限收紧：`#插件列表`、`#更新日志`、`#水群可见性`、`#水群刷新昵称`、`#水群清理缓存`、`#开机`、`#撤回` 改为仅主人；`#更新` 保留规则无权限并在内部判主人，避免拦截 `#更新xxx` 插件指令。
- 启动上线提示精简为文本：版本 + `#帮助` + 常用命令。
- `sendLog.js` 去掉 lodash/moment，改为日志尾部读取与原生日期工具；保持 `#日志` / `#错误日志` 行为不变。
- `update.js` 扁平化 `updateAll`，移除 `update_time` / `update_cron` 自动与定时更新，保留 Mys 复用方法面与原有命令语法。
- `status.js` 去掉 moment；`#状态` 图片失败回落原文字概要。
- 旧生态兼容目录清理：仅保留最小 `plugins/other/update.js` 与 `lib/` 转发，`plugins/compat` / `src/ecosystems` 不再保留。

## [1.0.0] - 2026-12-25

### 新增

- 自用布局：拆分默认配置、实例配置、数据目录、运行目录、日志目录和临时目录，提供旧布局迁移与恢复工具。
- 消息归档、SQLite 统计、动态重算、备份校验和水群榜能力。
- 统一 Puppeteer 与 Shotium 渲染服务，管理队列、后端选择、模板缓存和进程清理。
- 非统计 Redis 存储按实例和插件划分命名空间，支持有效期、原子占用和单次消费。
- 本地类型检查、框架回归与文档检查。
- `config/compat.yaml` 增加云崽插件兼容开关：`yunzai.game_aliases`、`yunzai.ecosystem_preload`、`yunzai.runtime`。

### 变更

- 品牌和入口统一为 MiGao、`migao`、`migao.mjs` 和默认别名“米糕”，默认跳转地址改为当前 fork。
- 版本号独立为 `1.0.0`，不再沿用上游 JiuLi 的版本号。
- 云崽兼容转发层从 `src/compat` 迁移到 `plugins/compat/yunzai`，旧包名（`jiuli` / `md5` / `node-fetch` / `oicq`）改为指向新目录。
- 以 `-s ours` 记录上游 JiuLi `master`（4.5.3）Git 历史关系，源码树保持本地实现（安全修复已手工移植）。
- 源码结构归位：构建转发与浏览器发现移到 `src/build`，调优移到 `src/cli/tune.js`，附件移到 `src/core/attachments.js`，内置事件监听移到 `src/core/listeners/`，变更队列移到 `src/core/mutation-queue.ts`，连接注册移到 `src/core/accounts/connections.ts`，模板引擎并入 `src/render/Renderer.ts`。
- 文档去掉遗留 `docs/v2/` 层级：默认配置字段移到 `docs/configuration-reference.md`（生成脚本同步），运行契约移到 `docs/runtime-contracts.md`，并更新全部链接与历史说明。
- 框架测试文件按主题重命名（原 `audit*` / `kt-*` / `zNN` / `*-zNNN` 编号文件名），测试内容不变。
- 修复 Puppeteer 渲染后端仍导入已删除 `src/compat/renderer/Renderer.js` 导致后端无法加载的问题。
- 恢复 `plugins/other/` 云崽旧路径别名（转发到 `plugins/system/`，加载器跳过），旧插件 `../../other/update.js` 等导入可用；原 `plugins/compat/yunzai/other` 移除。
- 构建时在 `lib/` 下生成云崽兼容转发文件（`plugins/compat/yunzai` → `lib/`），旧插件硬编码的 `../../lib/config/config.js`、`../../lib/puppeteer/puppeteer.js` 等物理路径恢复可用；转发缺失或过期时判定构建不完整。
- 重构启动、停止、信号处理、PM2 生命周期、资源归属和扩展卸载流程。
- 改进日志场景显示、长标识缩短、引用预览和敏感输入过滤。
- QQBot 插件解耦，继续由独立私有仓库 `plugins/QQBot-Plugin` 维护。

### 移除

- 删除云崽版本伪装配置 `compat.spoof_yunzai`、`framework_version` / `3.1.3` 回退逻辑，以及无代码读取的 `compat.globals`。
- 删除 `src/compat` 目录（实现全部迁至 `plugins/compat/yunzai`，不保留转发壳）。
- 移除 Koishi / GsCore / AstrBot 生态兼容层及其配置、测试、文档；仅保留云崽兼容层 `plugins/compat/yunzai`。
- 删除预编译发布包校验（`migaoBuild` / `verifyRelease`），框架只按源码构建并使用常规依赖安装。
- 移除 miao/genshin 生态钩子（`#miao` 映射、`ecosystem_preload`/`game_aliases`、loader 预载与别名改写、Runtime 的 genshin 懒加载与 miao 渲染资源）；`core.yaml` 中仅旧插件读取的 `proxyAddress`、`msg_type_count`、`/→#` 迁到 `compat.yaml → yunzai.legacy` 并经 `cfg.bot` 视图继续暴露；`plugins/system/install.js` 建议列表只保留 `ICQQ-Plugin`。
- 旧云崽兼容收缩：删除 `plugins/compat`（含 `modules/{jiuli,md5,node-fetch,oicq}`）、`jiuli`/`md5`/`node-fetch`/`oicq` link 依赖、`plugins/other` 其余 4 个别名与 `lib/*` 转发；构建只生成 4 个 `lib` 转发（`config/config.js`、`common/common.js`、`renderer/loader.js`、`plugins/config.js`），保留 `plugins/other/update.js`。
- 移除未使用的旧协议适配器（ComWeChat/GSUIDCore/OPQBot/Milky/Satori/OneBotv11）及 `defaults/adapters/`、`defaults/storage.yaml`、`plugins/system/mys-ck-compat.js`；依赖去掉 `sequelize` 与 `sqlite3`（含 pnpm sqlite3 override 与镜像配置）。
- 清理历史验证日志 `docs/v2/validation`、根目录冗余 `migao` 包装脚本；依赖移除框架未引用的 `@zxing/library`、`image-size`、`jsqr`、`strip-ansi`、`log4js`、`fluent-ffmpeg`、`es-toolkit`、`https-proxy-agent`；`deps.ts` 只保留外部命令探测与提示。

### 移除（系统插件）

- 删除无用的内置系统插件：`add.js`（词条/消息管理）、`install.js`（#安装插件）、`version.js`（#版本，信息已并入 #状态/#诊断）、`disablePrivate.js`（旧云崽 ck 私聊白名单）、`botOperate.js`（ICQQ 验证/上下线，ICQQ 接入阶段再恢复）。
- `plugins.yaml → disabled_system` 默认改为空数组；移除 `permissions.yaml` 的 `disablePrivate`/`disableMsg`/`disableAdopt` 与 `redis.yaml cache` 的 `private_cooldown_ttl`/`keyword_context_ttl`。

### 重构（系统插件合并）

- 合并 `friend.js`/`invite.js`/`quit.js` 为 `plugins/system/access.js`（`AutoFriend` / `Invite` / `AutoQuit`）。
- 合并 `restart.js`/`reload.js`/`recallReply.js` 为 `plugins/system/ops.js`（`Start` / `Restart` / `Reload` / `RecallReply`），`update.js` 改引该文件。
- 把 `diagnose.js` 并入 `plugins/system/status.js`（`Status` + `Diagnose` 两个导出类）。

### 重构（水群榜迁入 system）

- `plugins/message-stats` 平铺迁入 `plugins/system`：入口 `plugins/system/message-stats.js`，辅助模块 `plugins/system/message-stats/*.mjs`（含 `classic/`），模板 `plugins/system/resources/ranking.html`；删除旧目录，测试与 `docs/message-ranking.md`、`plugins/README.md` 同步。

### 重构（JS/TS 统一）

- 运行期手写 JS 转为 TypeScript 并编译到 `lib/`：`src/statistics/*`、`src/storage/sqlite/*`、`src/core/{privacy,attachments}.ts`、`src/core/listeners/*`；删除手写 `src/statistics/service.d.ts`，补充 `src/bootstrap/plugin-manifests.d.ts`。
- CLI、开发脚本与测试改为引用 `lib/` 产物；`src/core/events.ts` 从 `lib/core/listeners/` 加载内置监听。仅剩余 `src/bootstrap`、`src/build`、`src/cli` 为构建前手写 JS。

### 文档

- 文档与入口一致性：`node migao` 提示和示例统一为 `node migao.mjs`；README 去本机绝对路径；去掉测试编号/阶段措辞（Z 编号、四批、U～Y、本轮）；补充真实服务测试环境变量说明。

### 修复

- 同步上游 JiuLi 4.5.2 / 4.5.3 安全修复：鉴权路径与 WebSocket Origin、主人身份与验证码绑定、OneBot 连接绑定、`#添加` 路径穿越与媒体下载限制、本地退出接口收紧。
- 离线统计 CLI 加载插件声明的统计解析器。
- 保留 `jiuli` 导入别名和必要的旧配置读取入口，不继续扩大通用兼容范围。
