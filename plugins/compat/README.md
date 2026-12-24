# 云崽兼容层（plugins/compat/yunzai）

这里只保留云崽（TRSS-Yunzai）插件兼容转发层，原 `src/compat` 已迁入 `plugins/compat/yunzai/`。

## 目录

```
plugins/compat/
  yunzai/
    common/       common 工具转发
    config/       配置、日志、Redis、初始化转发
    listener/     事件监听器转发
    modules/      旧包名模块：jiuli / md5 / node-fetch / oicq
    other/        安装、重启、日志、更新、版本转发
    plugins/      插件基类、配置、handler、loader、runtime 转发
    puppeteer/    云崽 puppeteer 接口转发
    renderer/     art-template 渲染器转发
    util.js       工具集合转发
```

根 `package.json` 通过 link 依赖引用 `plugins/compat/yunzai/modules/{jiuli,md5,node-fetch,oicq}`。
本目录根下没有 `index.js`，不会被当作生态兼容插件加载；`yunzai/` 由适配器、系统插件和旧云崽插件按路径引用。

## 配置

`defaults/compat.yaml`（实例可覆盖 `config/compat.yaml`）：

```yaml
yunzai:
  game_aliases: false      # 启用 #星铁 / #绝区零 等游戏别名
  ecosystem_preload: false # 启动前预加载 miao/genshin 生态模块
  runtime: true            # 为消息挂载 e.runtime
```

> Koishi / GsCore / AstrBot 生态兼容已从本仓库移除；`plugins/compat/pkgs/`、`src/ecosystems/` 与相关测试/文档均已删除。
