# MiGao

MiGao 是一个**个人自用项目**，目标是让本机机器人框架稳定运行。项目不承诺通用插件兼容、公开发行或多环境长期支持，也不使用 GitHub Actions 自动发布。

当前仓库是 [QingYingX-Bot/XiaoMiGao-Core-V2](https://github.com/QingYingX-Bot/XiaoMiGao-Core-V2)，产品名、CLI 和原生包名为 **MiGao / migao**，默认机器人别名为 **米糕**。仓库地址和已有数据键不会因更名自动改变。

## 当前版本要点

- 品牌和入口统一为 MiGao、`migao`、`migao.mjs` 和默认别名“米糕”，默认跳转地址改为当前 fork。
- 新实例默认使用 Redis DB9，已有实例配置保持不变。
- 重构启动、停止、信号处理、PM2 生命周期、资源归属和扩展卸载流程。
- 拆分默认配置、实例配置、数据目录、运行目录、日志目录和临时目录。
- 重构非统计 Redis 存储，按实例和插件划分命名空间，支持有效期、原子占用和单次消费。
- 增加消息归档、SQLite 统计、动态重算、备份校验和水群榜能力。
- 统一 Puppeteer 与 Shotium 渲染服务，管理队列、后端选择、模板缓存和进程清理。
- 改进日志场景显示、长标识缩短、引用预览和敏感输入过滤。
- 不再提供 `jiuli` 包别名、`JiuLi*` 类名/类型别名或 `JIULI_*` 环境变量回退；兼容范围收敛为 Mys-plugin 实际使用的旧路径和事件接口。
- 增加本地类型检查、框架回归和文档检查。
- 版本号独立为 `1.0.0`，移除云崽版本伪装；旧云崽兼容收缩为构建生成的 4 个 `lib/` 最小路径转发和 `plugins/other/update.js`。

变更记录见 [CHANGELOG.md](CHANGELOG.md)，上游 JiuLi 历史见 [CHANGELOG.JL.md](CHANGELOG.JL.md)。

## 环境要求

- Node.js 22.15 或更高版本。
- pnpm 9.15.9，与仓库锁文件一致。
- Linux 本地文件系统，并要求可执行的 `/usr/bin/flock`。
- 新实例默认 Redis `db: 9`。需要跨重启持久化时配置真实 Redis，内存模式仅适合测试和明确接受数据丢失的场景。
- 纯文本运行不需要浏览器。截图可配置 Puppeteer 或可选的 Shotium 后端。

```bash
git clone https://github.com/QingYingX-Bot/XiaoMiGao-Core-V2.git
cd XiaoMiGao-Core-V2
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm typecheck
```

首次运行或更换实例目录后执行 `node migao.mjs config check`。PM2 目标脚本应指向本安装目录的 `app.js`。主人配置位于 `config/permissions.yaml`，核心设置位于 `config/core.yaml`。

## 启动与停止

```bash
node migao.mjs init
node migao.mjs start --fg  # 前台运行
node migao.mjs start      # PM2 后台运行
node migao.mjs status
node migao.mjs log
node migao.mjs rs
node migao.mjs stop
```

`node app.js external` 用于外部进程管理器。前台模式使用 Ctrl+C 停止，Ctrl+D 或管道 EOF 只断开标准输入。不要同时使用两个进程管理器守护同一实例。

仅启动空框架时，可以使用独立运行目录：

```bash
mkdir -p /path/to/instances/migao-dev/plugins
export MIGAO_RUNTIME_DIR=/path/to/instances/migao-dev
export MIGAO_PROCESS_NAME=MiGao-dev
export MIGAO_REDIS=memory
node /path/to/XiaoMiGao-Core-V2/migao.mjs init
node /path/to/XiaoMiGao-Core-V2/migao.mjs start
```

多实例必须分别配置运行目录、进程名称、HTTP 端口和 Redis 数据库。`MIGAO_CONFIG_DIR`、`MIGAO_PLUGINS_DIR` 可以覆盖配置和扩展目录。旧 `XMG_*` 变量保留为低优先级回退；`JIULI_*` 不再读取。

## 配置与数据

配置以 `defaults/` 为基础，实例 `config/` 按同名路径覆盖。修改后可离线校验：

```bash
node migao.mjs config check
```

|位置|用途|
|---|---|
|`defaults/`|随源码分发的框架默认模板|
|实例 `config/`|用户配置，核心文件为 `core.yaml`|
|实例 `config/pm2.yaml`|CLI 生成的实例 PM2 配置|
|实例 `data/framework/`|框架持久数据|
|实例 `data/plugins/`|插件数据|
|实例 `data/adapters/`|适配器数据|
|实例 `runtime/run/`|PID、锁和管理套接字|
|实例 `runtime/logs/`|运行日志|
|实例 `runtime/temp/`|渲染临时文件|
|实例 `plugins/`|扩展目录|

数据目录结构、文件归属与恢复约定见[目录说明](docs/storage-layout.md)。

## 插件与适配器

框架只负责插件生命周期、账号注册、事件分发、能力协商、发送结果、配置、存储、统计、日志和渲染服务。具体平台协议、登录、账号状态、消息转换和平台管理能力由独立插件提供。

插件通过 `plugins/` 加载，支持 `MiGaoPlugin` 类、`definePlugin` DSL 和旧插件入口。扩展可以声明本地管理命令、配置 schema 和统计解析器。插件代码和依赖独立维护，不写入框架仓库。

```js
import { MiGaoPlugin } from 'migao'

export default class Example extends MiGaoPlugin {
  constructor() {
    super({ name: '示例', event: 'message', rule: [{ reg: '^#示例$', fnc: 'reply' }] })
  }
  async reply(e) {
    await e.reply('MiGao')
  }
}
```

当前实例使用两个独立仓库适配器：`plugins/QQBot-Plugin`（QQ 官方机器人）与 `plugins/ICQQ-Plugin`（QQ 号机器人）。同群消息通过 `Bot.routeGroupMessage` 动态选择主处理账号（ICQQ 在线且在群时优先，离线/退群/未知时回退 QQBot），另一适配器跳过重复归档与分发；正式绑定群与用户会在统计和水群榜中合并。

详细契约见[扩展开发指南](docs/plugin-guide.md)。

## 渲染

渲染服务统一管理请求队列、后端选择、模板缓存和停止清理。

- Puppeteer 支持页面脚本，可配置 `chromiumPath` 或 `puppeteerWS`。
- Shotium 在独立 Worker 中渲染静态 HTML/CSS，支持 PNG、JPEG、WebP 和长图分片。
- 含脚本模板不会静默降级到静态后端。
- 外部浏览器只断开连接，框架创建的浏览器才会关闭。
- 渲染运行目录和临时文件不进入 Git。

## 消息归档、统计与水群榜

框架提供独立的 SQLite 消息归档和统计服务，平台事件由适配器归一化后写入。默认保存群聊和私聊消息，日志和归档开关彼此独立。

统计服务支持消息明细、类型特征、引用关系、日汇总、动态重算、备份校验和恢复。水群榜使用接收时间按 UTC+8 分日，按当前账号和原始成员标识汇总所有群的消息，私聊和机器人出站不计入人类群榜。正式绑定的群与用户按数字标识合并，同一消息只统计一次；未绑定群不猜测。

普通成员可以查询跨群榜单、个人统计和活跃群。主人可以查看可见性记录，并执行重算、重解析、备份、校验、恢复可见性和清理头像缓存。

详见[消息归档](docs/statistics.md)、[水群榜口径](docs/message-ranking.md)和[统计恢复](docs/statistics-recovery.md)。

## 安全与本地接口

- 本地停止接口只接受回环地址的 `POST /exit` 且需携带 `x-migao-exit: 1`；`node app.js stop` 已按此发送。
- 未配置 `server.auth` 时默认只放行本机/内网直连；带 `X-Forwarded-For` 等转发头按公网处理。带 `Origin` 的 WebSocket 连接不享受本机/内网免鉴权，协议端需配置相同的 `server.auth` 令牌。`public` 路径按完整路径段匹配，不要放入协议端 WebSocket 路径。
- 主人身份按本机 `permissions.yaml` 重新计算，事件自报的 `isMaster` 不生效；私聊中 `owner` / `admin` 规则不会放行。

## 日志与隐私

日志支持默认箭头风格和徽章风格。接收、插件完成、过慢提示和发送日志共用场景显示规则，长标识显示首尾，真实号码保持完整。日志按 `framework` / `stats` / `adapter` / `sdk` 通道分目录保存（`runtime/logs/`），默认保留最近 7 天；`log_dedupe` 默认关闭。

默认私聊日志显示正文，可通过 `config/statistics.yaml` 的 `logging.private_content` 关闭。主人验证码、常见凭据、敏感设置口令和带签名媒体链接会进入脱敏流程。普通聊天中自行输入的个人信息仍可能进入日志，请限制日志和终端访问。

## 开发与验证

```bash
npm run build
npm run typecheck
npm test
npm run docs:check
```

`npm test` 只运行框架类型检查、框架测试和框架文档检查。真实服务测试默认跳过，可用环境变量启用：`MIGAO_TEST_PM2=1`（隔离 PM2）、`MIGAO_TEST_REDIS=<redis-server 路径>`、`MIGAO_TEST_BROWSER=<chrome 路径>`、`MIGAO_TEST_SHOTIUM=1`。未启用时明确显示 skipped。

`npm run bench:stats` 用合成数据跑统计库索引基准，不打开实例数据库。

项目不使用 GitHub Actions 或发布包，直接通过源码更新。停止实例并备份配置、数据和匹配的源码与锁文件后再升级。

## 来源与许可

本项目基于 [HL-z7/JiuLi](https://github.com/HL-z7/JiuLi) 重构。

- JiuLi 原作者：HL-z7，提交署名 huli1314256。
- JiuLi 上游生态：TRSS-Yunzai、Yunzai。
- 上游作者和贡献者：TimeRainStarSky、Yoimiya-Kokomi、Le-niao 等。
- 其他贡献者：JiuLi、TRSS-Yunzai、Yunzai 生态的贡献者。

保留原项目和上游作者的著作权声明、历史变更记录与 [GPL-3.0 许可证](LICENSE)。MiGao 的更名和重构不改变原作者及上游归属。Shotium 等第三方依赖遵循各自许可证。
