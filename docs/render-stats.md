# 渲染统计

## 命令

- `#渲染统计 [日|周|月|年|总] [N|all]`（仅主人）
  - 统计范围默认今天
  - 支持 `近7天`、`本周`、`本月`、`今年`、`总`
  - 默认展示前 10 个模板，`N` 指定数量，`all` 最多 200
- `#渲染重启`（仅主人）
  - 重启当前已加载的渲染后端（Shotium Worker / Puppeteer 浏览器）
  - 清空内存/磁盘渲染缓存与 Shotium 兼容性回退记录
  - 不会重启框架进程

## 记录内容

渲染统计写入 `statistics.sqlite` 的 `render_events` 表（自 schema v6 引入，当前结构版本 v7）：

| 字段 | 说明 |
|---|---|
| `template_key` | 渲染入口，如 `system/help` |
| `plugin_key` | 来源插件名，如 `帮助` |
| `source` | `plugin` / `framework` |
| `backend` | `shotium` / `puppeteer` |
| `format` | `png` / `jpeg` / `webp` |
| `ok` / `error_code` | 成功状态与失败归因 |
| `pages` / `split` | 输出页数与是否分片 |
| `cache_hit` | 是否命中应用层渲染缓存 |
| `input_bytes` / `output_bytes` | 输入 HTML 与输出图片字节 |
| `duration_ms` | 总耗时（含排队） |
| `queue_ms` | 并发队列等待 |
| `prepare_ms` | 模板生成 HTML |
| `backend_ms` | 后端渲染耗时 |
| `encode_ms` | Shotium 编码耗时（后端提供时记录） |

只记录渲染元数据，不保存页面内容或图片。`#渲染统计` 卡片的底部摘要会展示缓存命中次数与命中率。

## 渲染缓存

`config/renderer.yaml` 控制应用层渲染缓存：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `cache.enabled` | `true` | 是否启用渲染结果缓存 |
| `cache.ttl_ms` | `300000` | 缓存有效期（毫秒） |
| `cache.max_bytes` | `67108864` | 内存图片总字节上限，多页合计，超限单条不入内存 |
| `cache.max_entries` | `50` | 内存 LRU 最大条数 |
| `cache.disk.enabled` | `false` | 是否写入磁盘缓存（`runtime/cache/render`） |
| `cache.disk.max_entries` | `200` | 磁盘缓存最大条数 |

缓存键由模板名、模板路径、渲染后的 HTML、输出格式/质量/`scale`、选择器、视口、分页等选项计算内容哈希；HTML 内容变化（包括模板修改、统计数据或内联头像变化）会自动换 key。HTML 不变而外部资源更新时，可在渲染参数传入新的 resourceVersion。命中缓存时跳过模板落盘与渲染后端，直接返回图片并记录 `cache_hit=1`。

## 清晰度与后端

- `config/renderers/shotium.yaml` 与 `config/renderers/puppeteer.yaml` 默认 `scale: 2`，静态模板和 Puppeteer 回退均按 2 倍设备像素比输出；插件或调用方可在渲染数据中传 `scale` 覆盖。
- 默认仍保持模板原有的 PNG 输出；如需更小体积可自行改为 `imgType: 'webp'` 并设置 `quality`。
- 静态模板优先 Shotium，含 `<script>` 的模板使用 Puppeteer。
- 模板包含 `<iframe>` / `<frame>` / `<object>` / `<embed>`，或 Shotium 渲染报错、子资源加载失败时，自动尝试 Puppeteer；成功回退后会记住该模板并优先走 Puppeteer。Shotium Worker 进程级故障（停止/重启限制等）不会把模板永久标记为不兼容。

## 日志

渲染完成只输出一行 MARK，保留模板、后端、尺寸、格式、体积、总耗时以及非零排队耗时。缓存命中只标注一次，失败在 ERROR 行展示。

```text
MARK [Render] 渲染完成 · system/help · shotium · 1480×4298 · PNG 1.45MB · 总 555ms · 排队 1ms · 该模板今日第 6 次 · 插件[帮助] 9 次 · 全局 32 次
MARK [Render] 渲染完成 · system/help · 缓存命中 · shotium · 1480×4298 · PNG 1.45MB · 总 5ms · 该模板今日第 7 次 · 插件[帮助] 10 次 · 全局 33 次 · 全局命中 3 次
```

和 `#渲染统计 日` 一样，按框架实例统计当天的非探针请求，日志不按账号拆分；运行时有账号上下文的请求另记 bot_id，供多机器人对比，无归属记录和历史记录不强行分配。模板按模板键、插件按来源插件键分别聚合；失败和缓存命中也算请求，多页只算一次。缓存命中时附全局今日缓存命中数。未指定来源时，插件键取模板路径第一段。

统计异步写入，不阻塞图片返回；统计停用、写入失败或超过 500ms 未返回时只打印原始结果，不猜计数。慢插件阈值按插件处理耗时（不含回复发送）判断。
