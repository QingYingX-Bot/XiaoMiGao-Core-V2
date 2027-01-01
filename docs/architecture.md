# MiGao 框架结构

[项目目录与数据归属](storage-layout.md)列出了手写模块、生成文件和运行时数据。安装目录保存代码、依赖和默认模板，实例目录保存配置、数据、日志、临时文件及扩展。CLI 编译安装目录、启动绝对 app.js 路径，并把实例目录传给运行入口。

```mermaid
flowchart TD
  CLI[MiGao CLI / app.js] --> Life[Lifecycle / ResourceScope]
  Life --> Config[配置与验证]
  Life --> Storage[Redis / Memory / Level / SQLite]
  Life --> HTTP[HTTP / WS / 文件服务]
  Life --> Render[Renderer service]
  Render --> PP[Puppeteer]
  Render --> SH[Shotium owned worker]
  Life --> Extensions[扩展加载器 / MutationQueue]
  Life --> Connections[ConnectionRegistry]
  Connections --> Runtime[RuntimeContext / 账号与会话队列]
  Runtime --> Extensions
  Extensions --> Storage
  Extensions --> Render
  Legacy[旧 Bot / lib 门面] --> Runtime
  Legacy --> Storage
  Legacy --> Render
```

连接按尝试记录 loading/ready/failed/timedOut/stopped；账号身份独立使用 source/instance/id。事件和发送在 RuntimeContext 中跟踪，插件资源按 key 和 generation 归属。进程退出先暂停入口，再排空和逆序清理。

源码职责：src/core/accounts 管连接，src/core/mutation-queue.ts 管变更队列，src/storage 管提交与存储，src/render 管渲染（服务、后端契约与模板引擎）。src/core 保留生命周期、配置、事件运行时（含内置监听 src/core/listeners）、网络与旧门面；旧云崽物理路径仅在构建时生成 4 个 lib 转发（config/config.js、common/common.js、renderer/loader.js、plugins/config.js）。src/index.ts 和 core/index.ts 导出同一服务。

框架不实现具体平台的业务协议。适配器插件负责登录、平台事件和发送协议，虚拟账号用于验证框架契约。

详见[运行契约](runtime-contracts.md)和[当前验收](acceptance.md)。

## 可选进程分离

`config/core.yaml` 的 `process_isolation.stats` 与 `process_isolation.adapters` 默认均为 `false`。开启后，PM2 配置会生成 `MiGao-Stats`、`MiGao-ICQQ`、`MiGao-QQBot` 辅助进程，由 `host.js` 启动：

- Core 保留插件分发、渲染、HTTP/WS 与命令处理，只持有适配器的虚拟账号、联系人快照和 IPC 代理。
- 统计宿主独占 SQLite 工作线程，Core 与适配器宿主通过远程统计客户端写入和查询。
- ICQQ / QQBot 宿主独占平台 SDK、登录状态、账号数据库和事件队列；Core 重启不会重新登录平台账号。
- 适配器宿主按快照同步账号、好友、群与绑定身份，事件带 ACK 队列，Core 短暂离线时保留待分发事件。
- Core 通过能力 RPC 调用媒体上传、文件托管、身份探测、群成员列表和平台 Bot 方法；跨适配器查询仍由 Core 统一汇总。

运行 `node migao.mjs rs` 只重启 Core；`node migao.mjs rs --all` 按“辅助进程先、Core 后”的顺序重启全部进程；`node migao.mjs stop` 会清理当前实例的全部受管进程。IPC 套接字与令牌位于 `runtime/run/hosts/`，权限为 `0600`。

## 职责补充

`src/bootstrap/instance-config.js` 是 CLI 与直接启动共享的 PM2 配置生成器，不在导入时写盘。它只生成缺失文件，安装根与实例 cwd 显式传入。

账号的接收许可与驱动可用状态分离：优雅注销拒绝新工作并等待已接收事件及回复，强制断开立即禁止投递。连接初始化接收 AbortSignal；提前停止与迟到取得资源分别回收，驱动关闭必须幂等。

扩展执行归属以实际回调为单位；卸载失败保留隔离状态。Level 在执行嵌套写入时校验引用仍属于当前父项；渲染服务在全部后端加载完成后才发布 ready，模板缓存容量独立于文件监听开关。

项目直接通过源码更新，不使用 GitHub Actions 或发布包。当前验收与恢复边界见 [验收汇总](acceptance.md)。

## 开发与运行边界

启动与路径层在 src/bootstrap，构建转发与浏览器发现在 src/build，CLI 命令、调优和模板归入 src/cli。开发工作区使用 dev/scripts 和 dev/tests。框架在 Redis 初始化后提供 Bot.storage，具体见[非统计缓存契约](redis.md)。适配器活动账号持有的数据库句柄由插件管理，断开时在事件排空和驱动关闭后释放。

## 消息归档链路

核心在 Redis 后、接收业务事件前初始化 Bot.statistics。适配器账号层提交归一化事件，统计服务脱敏，SQLite 工作线程负责写入和汇总。加载器回填分发结果，适配器登记发送结果。水群榜和状态命令通过服务查询。停机时先释放消息来源，再排空统计写入。详见[消息统计](statistics.md)。

Linux 实例通过运行记录、进程启动标识及路径核对身份。使用 node migao.mjs doctor 检查本地与守护 PM2 版本。stop 对已停止的实例可重复执行，身份不一致时拒绝操作。内部守护和 PM2 负责拉起子进程，外部管理模式由外部管理器负责重启。不要在共享 PM2 上自动执行 update。
