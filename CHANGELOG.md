# MiGao 变更记录

自 1.0.0 起由 MiGao 独立记录；基于 JiuLi 4.5.1 及以前的上游历史见 [CHANGELOG.JL.md](CHANGELOG.JL.md)。

## [未发布]

### 新增

- `#水群统计` 增加私聊概览（今日/本月/累计收發与私聊用户），`#水群总统计` 改为机器人全局统计（全部群聊 + 私聊总览 + 群聊水群排行）。
- `#帮助` 改为固定 740px 宽帮助图（2 列 × 340px，卡片间距 12px，外边距 24px），按身份过滤公开/主人分组，失败回落文字；`#水群帮助` 使用同一套帮助数据与模板。
- `#状态` 改为 `systeminformation` 状态面板（系统/主机/CPU/内存/Swap/磁盘/网络/Redis/进程 Top 6），TTL 10 秒，Shotium/Puppeteer 渲染，失败回落文字。
- 新增 `#命令统计 [日|周|月|年|总] [N|all]`：统计最终命中的命令调用次数、插件分布、调用趋势与失败/无权限/未识别数量。
- 新增 `#渲染统计 [日|周|月|年|总] [N|all]` 与 `#渲染重启`：记录模板、插件、后端、格式、耗时、字节与失败归因。
- `message_processing` 增加 `command_text` 与查询索引（SQLite schema v4）；新增 `render_events` 渲染明细表（SQLite schema v5）。
- 渲染日志拆分 `HTML 已生成` / `渲染完成` / `发送` 阶段，记录排队、模板、后端、布局、光栅、编码耗时；Shotium Worker 返回引擎统计。
- 慢插件统计排除 `reply` 发送耗时，避免图片上传慢误报为插件慢。

### 变更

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
