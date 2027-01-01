import { MiGaoPlugin, cfg } from 'migao';
import { PluginsLoader } from 'migao/core';
const temp = {};
/** 关机状态下的"开机"插件（被 Restart 动态挂载） */
export class Start extends MiGaoPlugin {
    constructor(e = undefined) {
        super({
            name: '开机',
            dsc: '#开机',
            event: 'message',
            rule: [{ reg: /^#开机$/, fnc: 'start', permission: 'master' }],
        });
        if (e)
            this.e = e;
    }
    async start() {
        if (!this.e.isMaster || !temp.priority)
            return false;
        PluginsLoader.priority = temp.priority;
        delete temp.priority;
        temp.start_time = Date.now();
        return this.reply(`开机成功，距离上次关机${Bot.getTimeDiff(temp.stop_time)}`);
    }
}
/**
 * #重启 / #关机（#停机 是别名）
 *
 * 关机通过把分发列表替换为「只保留开机插件」实现（与云崽一致的技巧），
 * 期间除 #开机 外所有指令都不响应；重启会记录上下文并在下次上线时通知到原会话。
 *
 * 原先的 #停机 是直接退出进程（Bot.exit），在 pm2 托管下会被立刻重新拉起，
 * 看起来就是「停机=重启」，所以这个功能已经删掉，停机改成与关机同义。
 */
export class Restart extends MiGaoPlugin {
    constructor(e) {
        super({
            name: '进程管理',
            dsc: '#重启 #关机 #停机',
            event: 'message',
            priority: -Infinity,
            rule: [
                { reg: '^#重启$', fnc: 'restart', permission: 'master' },
                { reg: '^#(关机|停机)$', fnc: 'stop', permission: 'master' },
            ],
        });
        this.key = ['lifecycle', 'restart-notice'];
        if (e)
            this.e = e;
    }
    async init() {
        if (this.initialized || this.unloaded)
            return;
        this.initialized = true;
        this.onlineBot = Bot;
        this.onlineHandler = () => {
            this.onlineHandler = null;
            if (!this.unloaded)
                return this.restartMsg();
        };
        Bot.once('online', this.onlineHandler);
        this.e = {
            reply: (msg) => Bot.sendMasterMsg(msg),
            isMaster: true,
        };
        if (cfg.bot.restart_time)
            this.restartTimer = setTimeout(() => {
                this.restartTimer = null;
                if (!this.unloaded)
                    return this.restart();
            }, cfg.bot.restart_time * 60000);
        this.task = [];
        const push = (name, cron, fnc) => {
            for (const i of Array.isArray(cron) ? cron : [cron])
                this.task.push({ name, cron: i, fnc });
        };
        if (cfg.bot.restart_cron)
            push('定时重启', cfg.bot.restart_cron, this.restart.bind(this));
        if (cfg.bot.stop_cron)
            push('定时关机', cfg.bot.stop_cron, this.stop.bind(this));
        if (cfg.bot.start_cron)
            push('定时开机', cfg.bot.start_cron, () => new Start(this.e).start());
    }
    onUnload() {
        this.unloaded = true;
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
        if (this.onlineHandler)
            this.onlineBot?.removeListener('online', this.onlineHandler);
        this.onlineHandler = null;
        this.onlineBot = null;
    }
    async restartMsg() {
        const cache = Bot.storage.framework();
        const stopped = await cache.take(['lifecycle', 'state']);
        if (stopped?.isStop && Number.isFinite(stopped.time))
            return this.stop(stopped.time);
        const restart = await cache.take(this.key);
        if (!Number.isFinite(restart?.time))
            return;
        const time = Bot.getTimeDiff(restart.time);
        /** isExit 只可能来自旧版本 #停机 留下的键，现已没有这个指令 */
        const msg = [restart.isExit ? `开机成功，距离上次停止${time}` : `重启成功，用时${time}`];
        if (restart.group_id)
            await Bot.sendGroupMsg(restart.bot_id, restart.group_id, msg);
        else if (restart.user_id)
            await Bot.sendFriendMsg(restart.bot_id, restart.user_id, msg);
        else
            await Bot.sendMasterMsg(msg);
    }
    /** 重启前记录上下文；重启上线后由 restartMsg 通知到原会话 */
    async set() {
        const cache = Bot.storage.framework();
        if (temp.priority) {
            await cache.delete(this.key);
            return cache.set(['lifecycle', 'state'], { isStop: true, time: temp.stop_time }, { ttl: Bot.storage.ttl.lifecycle_state_ttl });
        }
        await this.reply(`开始重启，本次运行时长${Bot.getTimeDiff()}`);
        return cache.set(this.key, {
            group_id: this.e.group_id, user_id: this.e.user_id, bot_id: this.e.self_id, time: Date.now()
        }, { ttl: Bot.storage.ttl.restart_notice_ttl });
    }
    async restart() {
        const reason = await Bot.requestRestart(() => this.set());
        if (reason && this.e?.reply)
            await this.reply(reason);
        return true;
    }
    async stop(time) {
        if (temp.priority)
            return false;
        temp.priority = PluginsLoader.priority;
        PluginsLoader.priority = [{ plugin: new Start(), class: Start, key: 'system/restart-start', name: '开机', priority: 0, namespace: 'system/restart-start' }];
        if (typeof time === 'number')
            return (temp.stop_time = time);
        temp.stop_time = Date.now();
        return this.reply(`关机成功，本次运行时长${Bot.getTimeDiff(temp.start_time)}\n发送 #开机 即可恢复响应`);
    }
}
/**
 * #重载 / #重载 <关键词>
 *
 * 设计：改动文件由内核热重载自动生效（plugins/ 下新增/修改/删除 js 都在监听范围内），
 * 本指令只用于两种情况：
 *   #重载           补漏：把"磁盘上有、但还没加载"的插件加载进来（如刚 clone 完/刚补装依赖）
 *   #重载 状态      强制刷新：重载名字匹配的插件（含已加载的，用于 file_watch 关闭或状态异常时）
 *
 * 强制刷新同时会**解除该插件的重载风暴熔断**（插件自激重载被暂停监听时，用它恢复）。
 */
export class Reload extends MiGaoPlugin {
    constructor() {
        super({
            name: '重载插件',
            dsc: '#重载',
            event: 'message',
            priority: -Infinity,
            rule: [{ reg: '^#重载(插件)?\\s*(.*)$', fnc: 'reload', permission: 'master' }],
        });
    }
    async reload() {
        const keyword = String(this.e.msg).replace(/^#重载(插件)?/, '').trim();
        const e = this.e;
        /** 磁盘上的插件文件（跳过适配器/胶水文件：它们没有插件类，重复导入只会产生副作用） */
        const onDisk = await PluginsLoader.getPlugins();
        const loadedKeys = new Set(PluginsLoader.priority.map(i => i.key));
        const missing = onDisk
            .map(f => f.name)
            .filter(name => !loadedKeys.has(name) && !PluginsLoader.isInert(name));
        const loaded = [...loadedKeys];
        /** 无参数：只补漏；带关键词：强制刷新匹配项（含已加载） */
        const toLoad = keyword ? missing.filter(k => k.includes(keyword)) : missing;
        const toReload = keyword ? loaded.filter(k => k.includes(keyword)) : [];
        if (!toLoad.length && !toReload.length) {
            /** 有插件因重载风暴被暂停监听时，顺手报出来，避免用户以为它能自动重载 */
            const paused = PluginsLoader.pausedReloadList || [];
            const pausedTip = paused.length
                ? `\n注意：${paused.join('、')} 因短时间内重载过多次被暂停了重载监听（防重载风暴），改完根因后用 #重载 <插件名> 恢复`
                : '';
            return this.reply(keyword
                ? `没有匹配「${keyword}」的插件${pausedTip}`
                : `插件均已加载（共 ${loaded.length} 个）· 修改文件由热重载自动生效；需要强制刷新请用 #重载 <插件名>${pausedTip}`, true);
        }
        const parts = [];
        if (toLoad.length)
            parts.push(`新加载 ${toLoad.length} 个（${toLoad.slice(0, 3).join(', ')}${toLoad.length > 3 ? ' …' : ''}）`);
        if (toReload.length)
            parts.push(`重载 ${toReload.length} 个`);
        await this.reply(`开始${keyword ? `处理「${keyword}」：` : '：'}${parts.join(' · ')}…`, true);
        /** 等回复发出去再动手，避免卸载掉正在处理这条消息的插件 */
        setTimeout(async () => {
            const start = Date.now();
            let ok = 0;
            const failed = [];
            for (const key of toLoad) {
                PluginsLoader.resumeReload(key);
                if (await PluginsLoader.reloadKey(key))
                    ok++;
                else
                    failed.push(key);
            }
            for (const key of toReload) {
                /** 强制刷新 = 明确的用户动作，顺手解除该插件的重载熔断 */
                PluginsLoader.resumeReload(key);
                if (await PluginsLoader.changePlugin(key))
                    ok++;
                else
                    failed.push(key);
            }
            const msg = `处理完成 · 成功 ${ok} 个${failed.length ? ` · 失败 ${failed.length} 个（${failed.join(', ')}）` : ''} · 用时 ${Date.now() - start}ms`;
            Bot.makeLog('mark', msg, 'Reload');
            if (e.group_id)
                await Bot.sendGroupMsg(e.self_id, e.group_id, msg);
            else
                await Bot.sendFriendMsg(e.self_id, e.user_id, msg);
        }, 1500);
    }
}
/**
 * #撤回
 * 撤回触发消息与机器人回复（仅主人）
 */
export class RecallReply extends MiGaoPlugin {
    constructor() {
        super({
            name: '回复撤回',
            dsc: '撤回回复消息',
            event: 'message',
            priority: -Infinity,
            rule: [{ reg: '^#撤回$', fnc: 'recall', permission: 'master' }],
        });
    }
    async recall(e) {
        if (!e.isMaster)
            return false;
        let recall;
        if (e.group?.recallMsg)
            recall = e.group.recallMsg.bind(e.group);
        else if (e.friend?.recallMsg)
            recall = e.friend.recallMsg.bind(e.friend);
        else if (e.bot?.recallMsg)
            recall = e.bot.recallMsg.bind(e.bot);
        else
            return false;
        if (e.message_id)
            recall(e.message_id);
        const reply_id = e.reply_id || (e.getReply && (await e.getReply())?.message_id);
        if (reply_id)
            recall(reply_id);
    }
}
export { Restart as default };
