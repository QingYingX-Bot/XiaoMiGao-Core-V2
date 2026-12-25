# 渲染统计

## 命令

- `#渲染统计 [日|周|月|年|总] [N|all]`（仅主人）
  - 统计范围默认今天
  - 支持 `近7天`、`本周`、`本月`、`今年`、`总`
  - 默认展示前 10 个模板，`N` 指定数量，`all` 最多 200
- `#渲染重启`（仅主人）
  - 重启当前已加载的渲染后端（Shotium Worker / Puppeteer 浏览器）
  - 不会重启框架进程

## 记录内容

渲染统计写入 `statistics.sqlite` 的 `render_events` 表（schema v5）：

| 字段 | 说明 |
|---|---|
| `template_key` | 渲染入口，如 `system/help` |
| `plugin_key` | 来源插件名，如 `帮助` |
| `source` | `plugin` / `framework` |
| `backend` | `shotium` / `puppeteer` |
| `format` | `png` / `jpeg` / `webp` |
| `ok` / `error_code` | 成功状态与失败归因 |
| `pages` / `split` | 输出页数与是否分片 |
| `input_bytes` / `output_bytes` | 输入 HTML 与输出图片字节 |
| `duration_ms` | 总耗时（含排队） |
| `queue_ms` | 并发队列等待 |
| `prepare_ms` | 模板生成 HTML |
| `backend_ms` | 后端渲染耗时 |
| `encode_ms` | Shotium 编码耗时（后端提供时记录） |

只记录渲染元数据，不保存页面内容或图片。

## 日志

渲染链路日志拆分为三个阶段：

```text
DEBUG [Render] HTML 已生成 · ...help.html → ... · 16ms
DEBUG [Render] 渲染完成 · system/help · shotium · 740×1997 · PNG 568.5KB · 总 191ms（排队 0ms · 模板 16ms · 后端 175ms · 布局 ... · 光栅 ... · 编码 ...）
INFO  [Msg] 发 ▶ 好友 ... · 图片 568.5KB · 由 帮助 · 发送 6973ms
INFO  [Plugin] 完成 帮助 · 处理 191ms · 发送 6973ms · 总计 7164ms
```

慢插件阈值按插件处理耗时（不含 `reply` 发送耗时）判断。
