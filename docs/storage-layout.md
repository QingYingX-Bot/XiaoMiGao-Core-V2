# 项目和实例目录

查找启动逻辑从 `migao.mjs` 和 `app.js` 开始。维护实现时看 `src/`，核对实际账号时看 `config/`，排查落盘数据时先按所有者进入 `data/`。

|位置|职责|
|---|---|
|`src/core`、`src/render`、`src/storage`、`src/statistics`、`src/types`|框架源码和类型；`src/core/accounts` 管连接注册，`src/core/listeners` 是内置事件监听|
|`src/bootstrap`、`src/build`、`src/cli`|手写 JS（不参与 tsc，运行期直接引用）：实例路径/配置布局/实例锁，构建转发与浏览器发现，CLI 命令/调优/模板|
|`plugins/other/`|旧云崽路径别名：仅 `update.js` 转发到 `plugins/system/update.js`；加载器跳过，不作为插件扫描|
|`lib/`|TypeScript 编译输出，加构建生成的 4 个旧云崽路径转发（`config/config.js`、`common/common.js`、`renderer/loader.js`、`plugins/config.js`）。重建用 `pnpm build`，无需修改产物|
|`plugins/`、`renderers/`|扫描的插件与渲染后端。外部插件独立安装，浏览器和 Shotium 运行文件分别留在各自的 runtime|
|`src/cli/`|配置、插件管理及离线数据维护。`templates/` 供 CLI 创建插件，用户生成的个人插件仍放在 `plugins/example/`|
|`defaults/`、`config/`|版本化默认值和本机覆盖分别维护|
|`dev/scripts/`、`dev/tests/`|开发工具与框架回归。独立插件的测试留在其仓库|

## 运行期间的变化

|阶段|行为|
|---|---|
|首次启动|按需编译 lib，创建 `runtime/{logs,run,temp,cache}`、runtime/temp/html 和持久数据目录，补缺失配置。日志按日期生成|
|运行中|`runtime/run/instance.pid` 标记框架进程。适配器可在 `runtime/run/adapters/<source>/<instance>/` 创建自己的管理文件，HTML 和调试数据分别进入 runtime/temp/html、runtime/temp/view-data。两个渲染器继续使用各自 runtime|
|终端附件|每次写入检查本程序生成的附件，保留至多 100 个、128 MiB、7 天，其他文件不动。stdin 凭据关键词、多行和超长输入在分发前拒绝|
|正常停止|关闭账号数据库和监听器，移除管理文件及实例标记。保留日志、未清理临时文件和空父目录。不要在运行中递归删除 runtime|
|旧版升级|停机并备份原 logs、temp，在目标不存在时搬到 runtime 下同名目录。配置自定义路径的实例继续使用原覆盖值。旧 run 先检查进程，禁止复制套接字|

路径检查拒绝数据、日志、临时、缓存、管理目录之间或与配置和插件目录之间的重叠。PM2 新配置写入绝对路径，已有配置不会自动改写。`MIGAO_RUNTIME_DIR` 表示整个实例根，不能直接指向它下面的 runtime 子目录。

## 本地文件归属

`runtimePaths()` 按实例工作目录解析。框架注入 `Bot.host.paths`，普通插件通过 `this.dataDir` 或 `pluginData(name)` 获取各自的路径。`MIGAO_DATA_DIR`、`MIGAO_RUN_DIR`、`MIGAO_LOG_DIR`、`MIGAO_TEMP_DIR` 分别覆盖 data、runtime/run、runtime/logs、runtime/temp。管理命令和进程需使用同一组变量。迁移工具在安装根目录运行，分离部署应显式传入绝对 `MIGAO_RUNTIME_DIR`。

|旧位置（相对 data）|当前位置（相对 data）|约束|
|---|---|---|
|`stdin/`|`adapters/stdin/`|迁移原样保留 history 并设为 0600。后续写入按顺序替换，过滤常见凭据关键词和多行输入，最多 500 条。新附件进入 `runtime/temp/files/stdin/`，旧附件保留。不要向终端机器人输入凭据|
|`framework/count-batches/`|`framework/statistics/pending/`|保留旧待确认内容，当前统计服务不自动重放|
|`framework/redis/`|保持原位|仅框架拉起本地 Redis 时使用，外部 Redis 的数据目录由其自身管理|
|`messageJson/`、`plugins/system/mys-ck.json`|`plugins/keywords/`、`plugins/mys-compat/mys-ck.json`|内置可选功能。默认不加载。外部旧 Cookie 交换路径保留|

`runtime/logs/` 保存运行日志。`runtime/temp/` 保存 HTML 等临时输出。备份应覆盖配置和整个持久数据目录。不要将临时文件或 IPC 通道混入账号备份。

## 离线升级和恢复

1. 先停止所有读写目标目录的进程，包括外部直接使用数据文件的程序。备份两个项目、依赖锁、配置和数据。新旧管理目录检查无法替代人工停机。
2. 在安装目录运行 `node migao.mjs data migrate` 预演。确认目标后执行 `node migao.mjs data migrate --apply`。路径覆盖只决定所选数据根，不能用来跨盘搬家。
3. 迁移拒绝软链接、特殊文件、未知插件布局和同名目标。先在同盘私有目录复制、核对内容，再移动副本内的目录。插件可以通过通用迁移钩子声明自己的旧布局。仅清除已迁出的空父目录和空 db、plugins/system，其他未管理文件保留。切换前复查源和管理目录，第二次重命名失败时回退。
4. 日志给出 `.migao-data-backup-*/data` 原件路径。将它放到私有备份区。再次预演应无移动项，再执行 `node migao.mjs config check`。插件管理命令可以检查自己的旧布局和迁移锁。
5. 异常断电时先停机，核对 `data.migration-lock`、原件、stage 和当前目录。确认完整副本并恢复后再处理残锁。回退时保留新数据快照，恢复匹配版本的代码、配置与整个旧数据目录。若新版本已经收发消息，先对账待确认批次、身份和回复序号，避免覆盖新增记录。


## Z77～Z84 运行与恢复边界

- 本机 Linux 通过 util-linux 的 `/usr/bin/flock` 对 run 和 data 目录的文件描述符持有排他锁。进程退出后内核释放互斥，instance.pid 用于识别和保守检查。同一台机器的其他应用若不遵守该协议，仍须手动停机。不要在运行中替换或移动被锁定的目录。
- 启动与迁移复用数据布局检查。迁移锁、残留 stage 或中断后缺失原件都会阻止继续。迁移还会拒绝正被占用的数据目录，禁止仅凭时间删除未知文件。
- data、run、logs、temp 和 cache 不得覆盖实例或安装根的 src、lib、defaults、dev、docs、resources、renderers、node_modules、.git、.github。已存在的符号链接按真实路径检查。
- 账号断开关闭六个正式库。需要从旧 UIN 库导入时，按顺序申请归属，单次复制成功或失败后关闭归属库和旧库。原始目录保留。
- 终端历史在 readline 历史事件、分发及落盘时过滤。只识别常见凭据格式，不能保证隐藏终端回显，请勿直接向 stdin 发送秘密。
- 构建摘要对 src、lib、tsconfig.json 生成内容摘要。重新检出时无需保留时间戳；摘要用于发现构建漂移。

## 更新、迁移及文件响应（Z85～Z89）

- 框架更新定位到安装仓库，独立插件定位到配置的插件目录。更新拒绝有改动的工作区、游离 HEAD 和非快进历史。强制更新二次确认后创建 migao-recovery/ 下的本地分支，不执行硬重置。忽略文件中的配置和数据不包含在恢复分支中，更新前应单独备份。
- 依赖清单变化时在对应仓库先安装依赖。源码版编译并检查产物（含 `lib/` 兼容转发文件）。任一仓库更新失败时不执行本次自动重启。已快进的仓库保留在新版本，核对 Git 记录、恢复分支和本地数据后再决定修复或恢复。
- 配置与插件目录也参与可写根目录和受保护路径检查，见[配置说明](configuration.md)。
- HTTP 托管文件不存在时返回 404。到期或用完次数后释放文件内容，保留约 60 秒的过期标记并返回 410，标记清除后返回 404。同名新文件会替换旧标记。无需预置错误图片。

## 专用统计目录

在实例 data/framework/statistics/ 下使用 statistics.sqlite 及 WAL、SHM 文件。media/ 存媒体，avatars/ 存可再生成的七天头像缓存，backups/ 存数据库备份，recovery/ 存新统计应急记录。pending/ 只保留历史计数。目录按需生成。明文正文和备份均应限制访问，详见[恢复指南](statistics-recovery.md)。
