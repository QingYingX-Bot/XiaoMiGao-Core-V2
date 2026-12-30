# MiGao 扩展开发契约

这里说明框架扩展接口。新代码从 `migao` 或 `migao/core` 导入；兼容范围仅保留 Mys-plugin 实际使用的旧接口，不提供 `JiuLi*` 别名或旧 `jiuli` 包名。

```js
import { MiGaoPlugin } from 'migao'
export default class Example extends MiGaoPlugin {
  constructor() {
    super({ name: 'example', event: 'message', rule: [{ reg: '^#example$', fnc: 'respond' }] })
  }
  async init() {
    // 资源必须有 owner；注册后初始化失败或卸载仍会执行清理。
    const timer = setInterval(() => {}, 60000)
    this.resources.defer('timer', () => clearInterval(timer))
  }
  async respond(e) { await e.reply('MiGao'); return true }
}
```

类和 DSL 模板位于 src/cli/templates/，可用 `node migao.mjs create <名称>` 生成。`{{ClassName}}` 是模板占位符，不应改成固定类名。生成器规范化名称、建立指向本机框架的依赖链接并验证解析；已有依赖不覆盖，失败时输出修复提示。CLI 与加载器共用 `MIGAO_PLUGINS_DIR`，相对路径以实例目录为基准。init 完成后才发布规则；返回 `return` 跳过该实例。onUnload 负责扩展自身的收尾，随后关闭 resources。不要在 init 前注册无法撤销的模块顶层副作用。

同一扩展 key 的变更串行，卸载等待所属工作。init 创建的资源通过每事件实例的 resources 访问，不要为每条消息重新建连接。长期任务响应 resources.signal；无法终止的第三方 Promise 只会被记录超时，框架不能强行取消 JS。

事件包含来源账号、场景、会话、消息段和路由字段。使用 e.reply 保持回复账号与会话绑定；不要从原始 raw 自行覆盖用户或权限。owner/admin 规则仅适用于相应群身份。未知发送结果不自动重发。

规则返回 false 才继续；accept 返回字符串 return 终止后续处理；beforeMessage 返回 false 拦截。处理结果错误会标记失败并保留下一事件继续运行。

定时任务由扩展 owner 管理。其他扩展加载时不会重建已有 job；skip 防止该任务重叠。makeConfig 可绑定 resources，多 owner 共享同一配置，最后 owner 退出才 flush 和关闭。

持久 Map 的 set/delete/clear 都是异步操作，必须 await；写失败要向调用方报告。不要直接更改 map.db 或存入后又原地修改普通对象来绕过持久化接口。

渲染调用统一服务，由服务管理并发、模板路径排队和后端释放。静态模板可用 Shotium；需要脚本时用 Puppeteer。不要关闭配置提供的外部浏览器；自行创建的页面、连接和浏览器需登记释放。

热重载恢复旧类不等于回滚外部状态。模块缓存与第三方副作用的边界、错误恢复和幂等计数对账见 [框架契约](runtime-contracts.md)。

## 插件清单（package.json → migao）

插件可在自己的 `package.json` 中声明 `migao` 字段，框架读取清单但不导入插件代码即可发现管理命令、配置和统计解析入口：

| 字段 | 说明 |
|---|---|
| `adminCommand` / `adminEntry` | 本地管理子命令名与入口模块（目前仅支持 `./cli.mjs`）；`node migao.mjs <adminCommand>` 转发到该入口 |
| `adapter.source` | 适配器数据源标识，用于 `data/adapters/<source>`、`runtime/run/adapters/<source>` 和统计事件来源匹配 |
| `config.path` | 实例配置相对路径（不含 `.yaml`），如 `adapters/<source>`；同一路径只能由一个插件声明 |
| `config.schema` | 配置校验模块路径，相对插件目录 |
| `config.export` | 归一化/校验导出名，默认 `normalizeConfig` |
| `config.summaryExport` | 脱敏摘要导出名，默认 `summarizeConfig` |
| `config.defaultsExport` | 默认值导出名，默认 `defaults` |
| `statisticsParser` | 统计解析模块，导出 `normalizeRaw(raw, meta, sdk, account)` 与 `parsePayload(payload)`；需同时声明 `adapter.source` |

插件卸载或删除后，框架不再读取其配置和统计解析入口；已落盘的数据保留在 `data/adapters/<source>` 下。

## 生命周期约束

- 安装目录与运行目录分离时，CLI 创建的扩展依赖指向框架安装目录；默认 example 目录和 `--dir` 形式都会生成依赖清单。请在生成目录安装声明的依赖，不要假定 `../..` 就是框架包。
- 扩展调用期间仅登记当前实际执行者的工作。不要在自己的处理函数中等待卸载或重载自身，框架会明确拒绝这种互等操作；由外部控制流程在处理完成后发起变更。
- 卸载会先停止新分发，再等待在途工作；超时或清理失败仍继续尝试释放已登记资源，并保留隔离状态。回调应响应 `resources.signal`，`onUnload` 应能安全收尾；任意第三方后台工作不会被框架强制取消。
- 持久化 Map 的父项被删除、替换或清空后，旧嵌套引用不可再写入；重新从当前父项取得引用。失效写入明确报错，不会悄悄恢复旧数据。
- `getRenderer(name)` 保留后端属性、方法接收者及同步返回值；render 进入框架队列，其他异步方法进入排空跟踪，服务停止后方法调用被拒绝。

最新验收范围和证据见 [当前验收](acceptance.md)，详细契约见 [运行契约](runtime-contracts.md)。

渲染后端工厂返回的对象不符合契约时，加载器会先调用 dispose（或 stop）清理，再跳过该后端；清理失败会记录错误，继续加载其他后端。

自定义插件目录同时用于原生 resDir、render 和 e.runtime.render。resDir 保留末尾路径分隔符，支持既有文件名拼接用法。模板文件用绝对本机路径定位，HTML 中的 pluResPath / _res_path 使用编码后的 file URL，以支持空格和外部目录。无效后端清理最多等待 2 秒，超时记错并继续；期限不能强制终止第三方后台任务。多个模板 Markdown 或模板与普通 Markdown 混排应拆成独立消息，本地构造器会在上传前拒绝。

补充边界：模板 Markdown 的扁平、嵌套 data 和 SDK 格式统一校验。渲染后端导入及初始化共享默认 10 秒期限，工厂第二参数 {signal} 可用于取消；超时返回的对象仍须能够清理。相关边界由框架回归覆盖，详见[运行契约](runtime-contracts.md)。

## 跨适配器账号与群路由

- `Bot.accounts({ adapter?, online? })` 返回宿主内账号快照（`id`、`adapter`、`adapterId`、`online`、`name`），不依赖 `Bot.uin` 的随机回落。
- `Bot.cachedGroupMembership(accountId, groupId)` 只读适配器缓存，返回 `in` / `out` / `unknown`；`Bot.groupMembership(accountId, groupId, { verify })` 可调用适配器实时探测；`Bot.findAccountsInGroup(groupId, { adapter?, online?, verify? })` 返回在群账号。
- `Bot.routeGroupMessage({ accountId, adapter, groupId })` 按当前在线和群缓存动态计算主处理账号，不持久化 handler：ICQQ 在线且在群时优先 ICQQ；ICQQ 离线、退群或状态未知时回退 QQBot。
- `Bot.shouldSkipDuplicateGroupMessage({ accountId, groupId, bypass? })` 是上述路由的兼容判断；其他适配器的同群消息应跳过统计归档和分发。`bypass` 用于绑定、官方专属等例外命令。

## 配置更新

普通插件使用 makeConfig 时，配置位于实例 config/plugins/ 目录。启用监听后，新增、修改、删除文件都会从原始默认值和当前覆盖重新构建。配置对象引用保持不变，嵌套值可能替换。保留字段及适配器独立监听见[配置指南](configuration.md)。

未声明 permission 或显式声明 all 的规则公开。管理规则使用 master、owner 或 admin。未知权限值不再向普通用户放行。

## 配置与延迟执行

`util.debounce(fn, time)` 默认延迟 5000 毫秒，调用上下文的 `[util.debounceTime]` 可覆盖该值，0 表示下一个定时器周期。连续调用合并到最后一组参数，运行中的任务依次执行。用 `flush()` 等待待处理工作，用 `cancel()` 取消尚未执行的批次。普通插件文件重读等待 5000 毫秒，保存使用 0，资源释放时取消待读取并刷新待保存内容。需要独立配置轮询的插件应在自己的资源范围内实现，并在卸载时清理。

新缓存通过 [Bot.storage](redis.md) 按插件和账号划分。测试使用 dev/tests/fixtures 构造最小输入。CLI 模板在 src/cli/templates，生成结果位于运行实例的插件目录，源码仓库不再提供自动加载的演示插件。
