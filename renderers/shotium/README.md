# MiGao Shotium 后端

使用项目锁定的 @pixel.js/shotium 0.15.0。框架通过 IPC 管理专用 Worker，静态 HTML 优先使用 Shotium，脚本模板使用 Puppeteer。

## 运行目录

运行根固定为本目录的 `runtime/`，不受启动 cwd 影响。实例名称和实例 cwd 摘要共同确定实例目录，每个后端对象使用独立 session，避免多个进程争用原生缓存。

```
runtime/<实例名>-<实例摘要>/
  sessions/<会话ID>/
    cache/
    tmp/
    html/
  logs/
  output/
```

Worker 的 cwd、TMPDIR、TMP、TEMP 均指向该目录下对应位置。缓存默认启用，在同一 Worker 重建时复用。正常关闭默认删除整个 session，因此不跨框架重启保留缓存。异常强杀可能留下 session，确认对应实例已停止后可以人工清理。日志每天一个文件，每文件最多约 1 MiB，启动时清理超过保留天数的日志。调试输出仅显式启用时写入 output，需要操作者按需清理。

PNG 为无损格式，Shotium 不接受 `quality`；适配层会自动忽略 PNG 请求中的 `quality`，仅对 JPEG/WebP 透传。

用户设置位于实例 `config/renderers/shotium.yaml`。默认设置见 `defaults/renderers/shotium.yaml`。默认 `scale: 2`，渲染请求里的 `scale` 优先；`cache.enabled` 控制引擎 HTTP 磁盘缓存，`html.retain` 保留 session 供排查，`debug.enabled` 保存最终图片。`worker.max_restarts` 和 `restart_window` 控制懒启动重建频率。原生 SDK 与二进制继续由项目根依赖和锁文件管理。

## 模板与生命周期

中间 HTML 写入 session/html，注入原输出位置的 base URL，保持原来相对图片、CSS、字体引用的解析基准。原模板自己的 base 元素仍需遵循 HTML 规则。默认每次请求结束删除 HTML，图片以 Buffer 返回。

Worker 的待处理请求按进程对象归属，旧进程退出不会结算新进程请求。一次请求超时会回收该 Worker，其余在途请求收到明确错误。达到重建限制时由统一调度器尝试其他可用后端。健康状态展示 Worker、待处理请求、运行目录和原生引擎状态。

runtime 被 Git 和发布脚本明确排除。安装后端所在目录必须允许当前运行用户创建 runtime。文本模式仍可在渲染不可用时运行。

## 测试残留整理

正常关闭清理 session，日志和实例根目录按上述规则保留。项目真实渲染回归现在会在 Worker 全部停止后清理自己创建的隔离实例根目录，避免临时 cwd 的不同哈希不断积累日志目录；不会跨实例删除目录。异常中断的测试仍可能留下残留，需确认停止后再整理。历史日志已归档到 `/qy/Bot/tmp/shotium-runtime-archive-20261222T223904Z/`，清单见其中 manifest.json。详见[当前验收](../../docs/acceptance.md)。

停止时，即使 IPC 通知失败也会尝试终止所属 Worker。确认退出后才会按保留策略清理 session。若退出未确认，错误会带上保留的会话路径。请先核对进程归属，避免删除其他实例或仍在使用的缓存。
