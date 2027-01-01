# MiGao 框架契约与恢复说明

本文件描述当前框架运行契约。框架当前验收见[统一验收](acceptance.md)。平台适配器、账号登录和业务插件的验收由各自仓库维护，不放入框架仓库。

## 安装目录与实例目录

源码、依赖和编译操作固定在安装目录；实例 cwd 由 `MIGAO_RUNTIME_DIR` 指定。配置、数据、日志、临时文件相对实例目录。`MIGAO_PROCESS_NAME` 指定 PM2 名称。CLI 安装、编译不再依赖实例目录里是否存在 package.json 或 node_modules。

`MIGAO_CONFIG_DIR`、`MIGAO_PLUGINS_DIR`、`MIGAO_RENDERERS_DIR` 分别覆盖配置、扩展和后端代码目录。环境变量统一由 `src/bootstrap/env.js` 解析，新的 MIGAO 值优先，旧 XMG 变量仅作低优先级回退；`JIULI_*` 不再读取。默认后端代码来自实例 renderers（如果存在），否则来自安装目录；后端配置统一写入实例 `config/renderers/<name>.yaml`。内置后端按同名路径从 defaults/renderers 读取默认值。

配置目录与合并规则见[配置指南](configuration.md)。文件读操作不创建配置，初始化开启监听。add/change/unlink 经防抖后重读，解析或校验失败保留有效快照，删除实例覆盖恢复默认。

## 核心服务与旧门面

|职责|实现|兼容入口|
|---|---|---|
|连接尝试状态|src/core/accounts/connections.ts|core/events.ts|
|账号、事件队列和发送|core/runtime-context.ts|Bot.context / migao 导出|
|扩展变更串行化|src/core/mutation-queue.ts|PluginsLoader|
|统计键与可靠提交|src/storage/statistics.ts、count-store.ts|loader.pushCount / core/count-store.ts|
|内存存储与 Level|src/storage/memory.ts、level.ts|core/redis.ts / util.getMap|
|渲染队列与后端契约|src/render/service.ts、contracts.ts、Renderer.ts|core/render（lib/render/index.js、lib/render/Renderer.js）|
|生命周期与清理|core/lifecycle.ts、resource-scope.ts|Bot.shutdown|

旧 `jiuli` 包名、`JiuLi*` 类名/类型别名和 `JIULI_*` 环境变量回退已移除；`MiGaoPlugin`/`MiGaoBot`/`MiGaoEvent` 为唯一名称。Bot 仅保留 Mys-plugin 与现有适配器需要的 HTTP、文件和会话对象门面；不是为拆文件而重新实现旧协议。已有 Yz 统计键及 Xmg 幂等标记前缀保留，防止更名引起数据割裂或重复重放。

## 账号、事件与发送

AccountRef 为 `{ source, instance, id }`，三个字段都是非空字符串，原始账号 ID 不转换成数字。注册句柄绑定 driver 和身份，重复注册拒绝；注销幂等、移除资源归属、等待该账号已进入的事件和发送后关闭 driver，旧句柄不会转投新账号。

EventEnvelope 包含 type(message/notice/request)、scene(private/group/channel)、conversation、sender；可选 action、subtype、id、message、receivedAt(毫秒)、permissions 和 raw。原始 raw 不覆盖框架身份。permissions.owner/admin 只接受注册 driver 提供的布尔真值，不读取 raw 中自报的权限。owner/admin 规则不在私聊中自动放行；权限拒绝回复纳入等待。

按账号+场景+会话串行，跨会话并行。在途上限 perf.event_max_pending 默认 256，包含排队事件。去重使用账号、会话、type、action、subtype、id，保留 60 秒、最多 4096 项。分发失败移除去重标记，允许来源显式重试。notice/request 具有完整路由字段，分层通知从最具体子类型到根类型。Bot.em 的消息/通知/请求进入兼容队列；直接 EventEmitter.emit 仍是低层接口，不承诺队列语义。

SendRequest 指定 scene、target、message[]。driver.capabilities 声明消息段类型。框架返回 sent/failed/unsupported/unknown；无法确认投递不自动重发。主动发送和事件回复均进入排空跟踪。副本保护输入数组和消息段第一层；任意自定义深层对象由 driver/调用方保持不可变。

原生指标区分接收、处理、忽略、拒绝、失败、发送尝试及四种发送结果；旧 Yz 收发计数只统计消息，通知/请求不增加消息数量。成功回复计数、日/月/年/累计桶保留；日期在入桶时确定，不因晚 flush 改变。服务器默认时区 Asia/Shanghai，可用 TZ 明确覆盖。

## 生命周期和扩展

启动：配置/目录 → Redis → HTTP/WS → 渲染注册 → 扩展 → 内置监听/连接 → ready → online。无账号仍可 ready。必要阶段失败逆序回滚；可选后端失败不阻止文本运行。

停止拒绝新事件，排空已接收事件、主动发送、扩展任务，再逆序清理资源。CleanupIssue[] 保留 owner/resource/error，health 仅展示归属与资源名。startup drain 2 秒，框架清理总预算 25 秒，父进程/PM2 等待 30 秒。嵌套清理继承父级 deadline，不能重新领取完整预算。超时限制等待，不能强制取消任意 JS Promise；扩展必须响应 AbortSignal。

HTTP 在途请求有 1 秒排空窗口；持续回收已空闲连接，超时强制关闭并记录失败。WS 终止本实例连接。正常清理退出 0，失败退出 1，重启意图为 255。PM2 命令失败必须非零；不再创建延迟保存后台 helper。端口冲突不处理无关 PID。

同 key 的加载、卸载和重载共享可重入异步队列。卸载先阻止新调度，等待所属在途工作，再调用 onUnload 和资源清理。其他扩展的任务不重新调度。模块加载上下文带 generation，旧代异步回调不能把资源登记到新代。重载失败重建旧类，状态区分 restored/failed；不能回滚模块顶层已经造成的外部副作用。

makeConfig 的最后 owner 关闭时先 flush，再关闭 watcher；新 owner 等待旧实例关闭，避免读取旧值后覆盖刚保存的数据。资源接口不替第三方自行创建但未登记的连接、计时器和后台进程兜底。

## Redis、内存和 Level

新实例 Redis 默认数据库为 9，已有配置不会被覆盖。真实 Redis 失败只有本机地址且 redis_fallback 开启时才允许降级。远程地址失败不会静默切换内存。health 使用 isReady 表达可用状态。`redis.auto_start` 默认 false；显式启用时只能启动本机子进程，使用实例 data/framework/redis、绑定回环并开启 AOF。运行时不安装系统包。

内存存储是明确的子集，不是完整 Redis。支持实现中列出的字符串、hash、集合、有序集合、列表、TTL 及顺序 pipeline；未实现命令（包括 duplicate）明确失败。它不提供持久化、完整事务、Lua 或集群语义。生产可靠统计使用真实 Redis。

计数批次先写临时文件、fsync、原子改名，改名成功后立即从内存缓冲扣除同批增量，再在支持目录 fsync 的平台同步目录；目录同步失败仍保留已落盘批次，后续不会为同一增量生成第二个 UUID。批次绑定不含密码的 backend identity；不同 Redis 目标或内存降级不能消费它。提交使用同一 UUID 幂等，响应丢失时保留文件。Redis 幂等标记有效 7 天，自动重试窗口 6 天。真实 Redis 的可靠性仍依赖其自身持久化设置。

Level 同路径复用句柄，set/delete/clear 串行；close 等待全部已进入写操作（包括某个写失败后的其他操作）。深层 Map 编解码递归保留结构，写失败回滚内存值。旧目录仅在全部写入成功后改名为 `.migrated-<时间戳>`，归档不自动删除。

### 待确认批次人工恢复

1. 停止该实例，备份整个批次目录和相应 Redis 数据，禁止两个实例消费同一批次目录。
2. 执行 `node migao.mjs data journal`。此工具只读，列出 id、backend、时间和增量。
3. 后端不一致时恢复连接原目标，不把旧批次发送到内存或其他数据库。未绑定 backend 的旧版批次需要先依据旧配置确认原目标；人工在备份后补齐 identity，保留 UUID 和 items。
4. 超过 6 天时，核查原 Redis 的 `Xmg:count:batch:<id>` 标记及相关计数/备份。标记存在表示已提交；缺失可能是过期，不能据此认定未提交。
5. 经对账确认已提交的文件移入实例外的已确认归档；确认未提交的增量由管理员明确补记并归档原批次。无法确认则保持阻塞，不能重生成 UUID、改时间或删除文件后盲目重放。

## 渲染

服务默认并发 2、最多 64 个待处理请求，renderer.yaml 的 concurrency/max_pending 可调整；指定后端优先，失败可继续尝试其他满足能力的后端。每模板输出路径串行，避免 HTML 覆盖串图。请求浅拷贝后传入后端。

Puppeteer 支持脚本，配置外部端点时仅 disconnect；自建浏览器才 close。移除了通过 MAC/Redis 静默共享浏览器的隐式行为。Shotium 使用可选依赖 @pixel.js/shotium 0.15.0，在专用 Node 子进程运行；支持静态模板、PNG/JPEG/WebP、分片、`scale`（默认 2），PNG 请求会自动忽略 `quality`（仅 JPEG/WebP 透传），有超时和自有子进程回收。含 script 模板不回落到静态后端；模板含 iframe/object/embed 或 Shotium 报错、子资源失败时自动回退 Puppeteer，并记住模板（Worker 进程级故障除外）。应用层渲染缓存按渲染内容与输出选项哈希，支持内存 LRU 与可选磁盘缓存，见 [渲染统计](render-stats.md)。协议依据 [Shotium SDK](https://github.com/sj817/shotium/blob/main/apps/typescript/README.zh.md)，另有真实引擎验证。

关闭服务拒绝新请求并等待工作，遍历后端释放，最后关闭模板 watcher。任意自定义后端也须满足 RenderBackend 契约；健康状态中的已加载不等于浏览器已启动，首次渲染才实际启动引擎。


## 进程分离与 IPC

`process_isolation` 是可选运行模式，默认关闭。Core 在启动阶段创建 `AdapterHub`，通过 Unix 域套接字连接 `runtime/run/hosts/adapters/<source>/ipc.sock`；统计宿主使用 `runtime/run/hosts/stats/ipc.sock`。令牌文件与套接字权限均为 `0600`，握手校验角色与随机令牌，协议只承载本地 JSON-safe 数据（Buffer、Map、Set、Error、BigInt 与循环引用由协议层编码）。

适配器宿主负责平台连接、事件规范化与轻量 Redis 缓存访问，事件先进入内存队列，Core 接收并进入会话队列后即回 `eventAck` 出队，插件执行完成与否不阻塞确认和后续事件；连接断开时未确认事件保留，重连后重放，Core 按事件 ID 去重。宿主定期或由连接、掉线、配置变更触发账号快照，Core 据此更新虚拟账号、好友、群和身份映射。`RemoteAdapterProxy` 提供 `sendMsg`、`getChatHistory`、`getInfo`、`pickMember`、`groupMembership`、`statusSnapshots` 等虚拟对象能力；跨适配器媒体上传、身份写入和 Bot 方法通过 Core 路由到目标宿主。

统计宿主拥有唯一的 `Statistics` 实例和 SQLite 工作线程；Core 与适配器宿主只保留远程客户端，客户端断线时按 1 秒退避重连，写入失败不会阻塞平台收发。远程查询会把 Core 汇总的身份别名带入统计宿主，供水群榜和身份归并使用。

Core 关闭时先停止接收事件，再关闭 `AdapterHub`；适配器宿主在 Core 重启期间继续运行。`node migao.mjs rs` 只重载 Core，`rs --all` 才重启辅助宿主；`stop` 删除当前实例的 Core 与全部受管辅助进程。PM2 配置由 `ensurePm2Config` 在开启对应开关时生成，已有文件不覆盖。

## 升级和回退

项目直接通过源码更新，不使用 GitHub Actions、发布包或远程发布脚本：`git pull` 后执行 `pnpm install --frozen-lockfile --ignore-scripts` 与 `pnpm build`，再重启实例。构建会重新 `tsc` 并生成 `lib/` 下的云崽兼容转发文件。

停止实例后备份匹配源码、锁文件、配置和数据；恢复源码快照时不得覆盖用户数据或参考 tmp/JiuLi。Level 归档是只读回退材料；数据库已经接受新写入后，不能简单用旧目录替换新库。计数批次先按上述流程对账。新平台适配应在本框架基线上另行实施。


## 补充契约

- CLI 和直接入口使用同一个 `src/bootstrap/instance-config.js` 生成缺失的 PM2 配置，使用安装目录绝对脚本路径、实例 cwd、实例进程名；既有文件不覆盖。历史手写或旧模板配置需要按实例核对 script/cwd/name。
- CLI 类式/DSL 模板的 `migao` link 指向安装目录，包括默认 example 目录；在生成目录安装其依赖后使用。绝对扩展目录的入口和子文件检查统一从该目录解析。
- 连接驱动 `load(signal)` 可响应 AbortSignal；停止时立即 abort 并调用 stop/dispose，即使 load 不结束也会尝试释放资源。初始化期间提前关闭后若发生迟到完成，再执行一次释放，因此驱动关闭必须幂等。超时仍报告，不能把未响应取消的第三方任务宣称为已终止。
- `account.unregister()` 拒绝新接收和主动发送，但允许预算内已接收事件及其回复完成，再关闭驱动。排空期间保留账号占位，防止同一标识提前注册替代实例。连接实际失效时使用 `unregister({force:true})`，在途回复明确失败，不转投其他账号。
- 扩展仅跟踪实际执行的上下文、钩子、accept、规则和定时任务；已被卸载的候选快照不再执行。处理函数内同步发起自身 unload/change 会明确拒绝，避免互相等待；应由外部控制流程在处理完成后执行变更。
- 扩展排空超时仍尝试清理已登记资源，并保留 failed/隔离状态；onUnload 或资源清理失败同样向调用方报告，不误报正常卸载。隔离状态下禁止直接重新加载，建议检查原因后重启。未响应取消的任意 JS 回调无法被强制停止。
- Level 嵌套 Map 在执行写入时验证父项和嵌套归属；父项删除、替换、清空或嵌套项脱离后，旧引用写入报 `Detached Map reference`，不能恢复旧数据库键。
- 模板缓存独立限制为最多 256 项，与 file_watch 开关无关；关闭监听时不承诺自动感知文件修改。渲染加载完成才置 ready，并发首请求共享加载结果。
- getRenderer(name) 保留后端属性及方法接收者、同步返回约定；render 仍进入服务调度，其他异步方法纳入排空，停止后拒绝方法调用。直接使用裸后端属于底层接口，由调用方承担生命周期管理。
- HTTP 排空超时依然强制关闭连接并移除框架监听。Puppeteer 自动重启共享在途 Promise，关闭期间禁止重新创建；真实截图超时、崩溃恢复、初始化中停止由独立实例验证。
- 项目直接通过源码更新，不使用 GitHub Actions 或发布包。回归由本地测试命令执行。

## 渲染运行目录

Shotium 的独立 Worker 在后端代码目录的 runtime 内运行，按实例和 session 隔离。HTTP 缓存、系统临时目录和 HTML 都位于 session，默认正常关闭删除整个 session。中间 HTML 使用原位置的 base URL 保持相对资源解析，Puppeteer 输出路径保持兼容。缓存启用状态和 Worker 运行信息进入后端 health。运行目录不进入 Git。

渲染后端动态导入与工厂调用共享每后端默认 10 秒初始化预算（RendererLoader 构造参数 initTimeoutMs 优先，其次为 config/renderer.yaml 的 init_timeout_ms）；工厂可通过第二参数 {signal} 响应停止和超时。迟到导入不调用工厂，迟到对象尝试清理；异步超时不能中断同步 JS 或撤销模块顶层副作用。相关边界由框架回归覆盖。

所有后端对象清理共用 dispose 优先、否则 stop(browser)/stop() 的选择规则和 2 秒等待预算；停止后交接及迟到对象遵循同一规则。已注册的同一对象免于重复清理，空 browser 调用无参 stop()。见[当前验收](acceptance.md)。
