import { MiGaoPlugin } from 'migao';
import { PluginsLoader } from 'migao/core';
import { wrapHtml } from './message-stats/classic/templates.mjs';
import { SYSTEM_HELP_SECTIONS, buildHelpHtml, buildHelpText, viewerOf, visibleHelpSections, } from './help-data.mjs';
/**
 * #帮助 / #米糕帮助 / #插件列表
 *
 * 帮助图统一走共享模板 resources/help.html：
 *   - 公开分组所有成员可见
 *   - 主人分组仅机器人主人可见
 *   - 出图失败回落同数据的文字版
 */
export default class Help extends MiGaoPlugin {
    constructor() {
        super({
            name: '帮助',
            dsc: '#帮助 #米糕帮助',
            event: 'message',
            /**
             * 普通优先级：用户的帮助/菜单插件能抢在它前面接手 #帮助。
             * 刻意不用默认值 5000，避免和「没写 priority 的插件」同档、位次由加载顺序决定。
             */
            priority: 4000,
            rule: [
                { reg: '^#(米糕|MiGao|migao)(帮助|菜单)$', fnc: 'help' },
                { reg: '^#帮助$', fnc: 'help' },
                { reg: '^#(插件列表|功能列表|指令列表)$', fnc: 'pluginList', permission: 'master' },
            ],
        });
    }
    async help() {
        const viewer = viewerOf(this.e);
        const sections = visibleHelpSections(SYSTEM_HELP_SECTIONS, viewer);
        const title = 'MiGao 命令';
        const footer = '群内看本群榜，私聊看全部群；总榜始终统计全部群';
        const html = buildHelpHtml({ title, sections, viewer, footer });
        try {
            const img = await this.render('help', {
                selector: '#container',
                documentHtml: wrapHtml(html, ''),
                imgType: 'png',
                saveId: 'help',
            });
            if (img)
                return this.reply(img);
        }
        catch { }
        return this.reply(buildHelpText({ title, sections, viewer, footer }));
    }
    async pluginList() {
        const lines = [];
        for (const i of PluginsLoader.priority) {
            const rules = (i.plugin.rule || []).map(r => `  ${r.reg}`).filter(Boolean);
            lines.push(`${i.name}（${i.key}）${rules.length ? `\n${rules.join('\n')}` : '  [事件监听]'}`);
        }
        const chunks = [];
        let current = '已加载插件与指令';
        for (const line of lines) {
            if (current.length + line.length > 1200) {
                chunks.push(current);
                current = '';
            }
            current += `\n${line}`;
        }
        if (current)
            chunks.push(current);
        return this.reply(Bot.makeForwardArray(chunks));
    }
}
