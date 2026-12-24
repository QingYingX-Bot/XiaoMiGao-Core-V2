# MiGao

MiGao 是一个**个人自用项目**，目标是让本机机器人框架稳定运行。项目不承诺通用插件兼容、公开发行或多环境长期支持，也不使用 GitHub Actions 自动发布。

当前仓库是 [QingYingX-Bot/XiaoMiGao-Core-V2](https://github.com/QingYingX-Bot/XiaoMiGao-Core-V2)，产品名、CLI 和原生包名为 **MiGao / migao**，默认机器人别名为 **米糕**。仓库地址和已有数据键不会因更名自动改变。

## 基于 JiuLi 的更新

- 品牌和入口统一为 MiGao、`migao`、`migao.mjs` 和默认别名“米糕”，默认跳转地址改为当前 fork。
- 新实例默认使用 Redis DB9，已有实例配置保持不变。
- 重构启动、停止、信号处理、PM2 生命周期、资源归属和扩展卸载流程。
- 拆分默认配置、实例配置、数据目录、运行目录、日志目录和临时目录，提供旧布局迁移与恢复工具。
- 重构非统计 Redis 存储，按实例和插件划分命名空间，支持有效期、原子占用和单次消费。
- 增加消息归档、SQLite 统计、动态重算、备份校验和水群榜能力。
- 统一 Puppeteer 与 Shotium 渲染服务，管理队列、后端选择、模板缓存和进程清理。
- 改进日志场景显示、长标识缩短、引用预览和敏感输入过滤。
- 保留 `jiuli` 导入别名和必要的旧配置读取入口，不继续扩大通用兼容范围。
- 增加本地类型检查、框架回归、文档检查和本地交付打包流程。
- 版本号独立为 `1.0.0`，移除云崽版本伪装；云崽兼容层迁至 `plugins/compat/yunzai`。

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
mkdir -p /qy/Bot/instances/migao-dev/plugins
export MIGAO_RUNTIME_DIR=/qy/Bot/instances/migao-dev
export MIGAO_PROCESS_NAME=MiGao-dev
export MIGAO_REDIS=memory
node /qy/Bot/XiaoMiGao-Core-V2/migao.mjs init
node /qy/Bot/XiaoMiGao-Core-V2/migao.mjs start
```

多实例必须分别配置运行目录、进程名称、HTTP 端口和 Redis 数据库。`MIGAO_CONFIG_DIR`、`MIGAO_PLUGINS_DIR` 可以覆盖配置和扩展目录。旧 `XMG_*`、`JIULI_*` 变量保留为低优先级回退。

## 配置与数据

配置以 `defaults/` 为基础，实例 `config/` 按同名路径覆盖。旧实例先备份，再执行：

```bash
node migao.mjs config migrate --dry
node migao.mjs config migrate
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

旧数据升级前先停机，执行 `node migao.mjs data migrate` 预演，确认后再执行 `node migao.mjs data migrate --apply`。详细说明见[目录与恢复](docs/storage-layout.md)。

## 插件与适配器

框架只负责插件生命周期、账号注册、事件分发、能力协商、发送结果、配置、存储、统计、日志和渲染服务。具体平台协议、登录、账号状态、消息转换和平台管理能力由独立插件提供。

插件通过 `plugins/` 加载，支持 `MiGaoPlugin` 类、`definePlugin` DSL 和旧插件入口。扩展可以声明本地管理命令、配置 schema、数据迁移和统计解析器。插件代码和依赖独立维护，不写入框架仓库。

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

详细契约见[扩展开发指南](docs/plugin-guide.md)。

## 生态兼容（可选）

仓库附带 Koishi / GsCore（早苗）/ AstrBot 的兼容宿主，源码位于 `src/ecosystems/`，插件入口为 `plugins/compat/`。默认关闭，配置见 `defaults/compat.yaml`（实例可覆盖 `config/compat.yaml`）。启用前在 `plugins/compat` 独立安装依赖（`pnpm install --ignore-workspace --ignore-scripts`），Python 生态需要本机 Python 3。使用说明见[生态兼容使用手册](docs/compat-ecosystems.md)。

## 渲染

渲染服务统一管理请求队列、后端选择、模板缓存和停止清理。

- Puppeteer 支持页面脚本，可配置 `chromiumPath` 或 `puppeteerWS`。
- Shotium 在独立 Worker 中渲染静态 HTML/CSS，支持 PNG、JPEG、WebP 和长图分片。
- 含脚本模板不会静默降级到静态后端。
- 外部浏览器只断开连接，框架创建的浏览器才会关闭。
- 渲染运行目录和临时文件不进入 Git 和发布包。

## 消息归档、统计与水群榜

框架提供独立的 SQLite 消息归档和统计服务，平台事件由适配器归一化后写入。默认保存群聊和私聊消息，日志和归档开关彼此独立。

统计服务支持消息明细、类型特征、引用关系、日汇总、动态重算、备份校验和恢复。水群榜使用接收时间按 UTC+8 分日，按当前账号和原始成员标识汇总所有群的消息，私聊和机器人出站不计入人类群榜。

普通成员可以查询跨群榜单、个人统计、活跃群和可见性记录。主人可以执行重算、重解析、备份、校验、恢复可见性和清理头像缓存。

详见[消息归档](docs/statistics.md)、[水群榜口径](docs/message-ranking.md)和[统计恢复](docs/statistics-recovery.md)。

## 日志与隐私

日志支持默认箭头风格和徽章风格。接收、插件完成、过慢提示和发送日志共用场景显示规则，长标识显示首尾，真实号码保持完整。

默认私聊日志显示正文，可通过 `config/statistics.yaml` 的 `logging.private_content` 关闭。主人验证码、常见凭据、敏感设置口令和带签名媒体链接会进入脱敏流程。普通聊天中自行输入的个人信息仍可能进入日志，请限制日志和终端访问。

## 开发、验证与本地交付

```bash
npm run build
npm run typecheck
npm test
npm run docs:check
npm run package:release /absolute/path/to/new-release-directory
```

`npm test` 只运行框架类型检查、框架测试和框架文档检查。真实服务测试通过环境变量启用，未启用时明确显示 skipped。

生态兼容层测试单独运行：`npm run test:compat`（需先在 `plugins/compat` 安装依赖，GsCore 回归还需要 Python 的 `async_timeout`），完整链路为 `npm run test:compat:integration`。

本地交付脚本直接向空目录编译，不修改工作区 `lib/`，不推送也不部署。发布目录不包含 `dev/`、实例配置、运行数据或渲染器 runtime。部署时使用：

```bash
pnpm install --prod --frozen-lockfile --ignore-scripts
```

项目不使用 GitHub Actions，不自动发布。停止实例并备份配置、数据和匹配的源码与锁文件后再升级。

## 来源与许可

本项目基于 [HL-z7/JiuLi](https://github.com/HL-z7/JiuLi) 重构。

- JiuLi 原作者：HL-z7，提交署名 huli1314256。
- JiuLi 上游生态：TRSS-Yunzai、Yunzai。
- 上游作者和贡献者：TimeRainStarSky、Yoimiya-Kokomi、Le-niao 等。
- 其他贡献者：JiuLi、TRSS-Yunzai、Yunzai 生态的贡献者。

保留原项目和上游作者的著作权声明、历史变更记录与 [GPL-3.0 许可证](LICENSE)。MiGao 的更名和重构不改变原作者及上游归属。Shotium 等第三方依赖遵循各自许可证。
