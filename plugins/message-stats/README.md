# MiGao 水群统计

依赖宿主 Bot.statistics，入口 index.js，渲染入口 resources/ranking.html，旧版榜单、个人明细、趋势与帮助模板位于 resources/classic，数据组装位于 resources/views.mjs。配置由实例 config/statistics.yaml 管理。请查看[命令与权限](../../docs/message-ranking.md)、[明文保存范围](../../docs/statistics.md)和[重算与回退](../../docs/statistics-rebuild.md)。

榜单和明细按 UTC+8 接收日统计当前账号的群消息。头像由适配器提供，框架会忽略不可用的 HTTPS 地址，并支持插件通过 normalizeAvatar 规范化。普通成员可用 # 或 / 查询跨群榜单、活跃群列表及可见性。私聊可查询，私聊消息不进入榜单。昵称刷新、清理头像缓存、恢复可见性及维护操作限主人。
