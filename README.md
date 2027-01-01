# MiGao

个人自用的 QQ 机器人框架，基于 [HL-z7/JiuLi](https://github.com/HL-z7/JiuLi) 重构。

仓库：[QingYingX-Bot/XiaoMiGao-Core-V2](https://github.com/QingYingX-Bot/XiaoMiGao-Core-V2)

仅用于自用实例，不承诺通用插件兼容、多环境支持或公开发行。

## 运行要求

- Node.js 22.15+
- pnpm 9.15.9
- Linux，需要 `/usr/bin/flock`
- Redis 默认使用 DB9；内存模式仅适合测试

## 快速开始

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
node migao.mjs config check
node migao.mjs init
node migao.mjs start
```

常用命令：

```bash
node migao.mjs status
node migao.mjs log
node migao.mjs rs
node migao.mjs rs --all
node migao.mjs stop
node migao.mjs start --fg
```

配置修改后执行：

```bash
node migao.mjs config check
```

## 目录

| 路径 | 用途 |
| --- | --- |
| `config/` | 实例配置 |
| `data/` | 运行数据与缓存 |
| `runtime/` | 日志、临时文件和运行时状态 |
| `plugins/` | 插件目录 |
| `defaults/` | 默认配置模板 |
| `docs/` | 详细文档 |

插件与适配器独立维护，不写入框架仓库。

## 开发与验证

```bash
pnpm build
pnpm typecheck
npm test
npm run docs:check
```

## 许可

基于 HL-z7/JiuLi 重构，保留上游归属与 GPL-3.0 许可。详见 [LICENSE](LICENSE)、[CHANGELOG.md](CHANGELOG.md)、[CHANGELOG.JL.md](CHANGELOG.JL.md)。
