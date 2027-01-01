import fs from 'node:fs';
import os from 'node:os';
import { MiGaoPlugin, cfg } from 'migao';
import { PluginsLoader, renderService, MemoryRedis, SYSTEM_DEPS, depPath, metrics } from 'migao/core';
import { wrapHtml } from './message-stats/classic/templates.mjs';
import { getStatusSnapshot, buildStatusHtml, buildStatusProHtml, buildStatusText, buildStatusProText, startSampler, stopSampler } from './status-data.mjs';
import { displayAdapterName, fmtBytes } from './status/format.mjs';
import { formatStatsTime } from './stats-time.mjs';
/** 框架版本 */
function getRealVersion() {
    return cfg.package?.real_version || cfg.package?.version || '0.0.0';
}
const pad = (v) => String(v).padStart(2, '0');
const formatClock = (ms) => {
    const d = new Date(Number(ms));
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const formatDateTime = (ms = Date.now()) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const mb = n => `${(n / 1024 / 1024).toFixed(1)}MB`;
/** 耗时：1 秒以内给毫秒，超过给秒（保留两位） */
const ms = n => (n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`);
/**
 * 系统名
 *
 * `os.release()` 在 Windows 上永远返回 `10.0.<build>`，Win11 从 build 22000 起，
 * 直接拼 os.type() 会把 Win11 显示成 "Windows_NT 10.0.26200"。
 */
function osName() {
    const release = os.release();
    if (process.platform === 'win32') {
        const build = Number(release.split('.')[2]);
        const name = build >= 22000 ? 'Windows 11' : build >= 10240 ? 'Windows 10' : 'Windows';
        return build ? `${name} (build ${build})` : `${name} ${release}`;
    }
    if (process.platform === 'darwin')
        return `macOS ${release}`;
    if (process.platform === 'linux') {
        try {
            const pretty = /^PRETTY_NAME="?([^"]+)"?$/m.exec(fs.readFileSync('/etc/os-release', 'utf8'))?.[1];
            if (pretty)
                return `${pretty} (${release})`;
        }
        catch { }
    }
    return `${os.type()} ${release}`;
}
/**
 * #状态
 *
 * 仅主人可用；#状态 输出运行摘要，#状态pro 输出完整监控。
 */
export default class Status extends MiGaoPlugin {
    constructor() {
        super({
            name: '状态统计',
            dsc: '#状态 #状态pro #插件速度',
            event: 'message',
            rule: [
                { reg: '^#状态$', fnc: 'status', permission: 'master' },
                { reg: '^#状态pro$', fnc: 'statusPro', permission: 'master' },
                { reg: '^#插件(加载|速度|耗时)$', fnc: 'pluginSpeed', permission: 'master' },
            ],
        });
    }
    async init() {
        this.unloaded = false;
        void startSampler({ Bot, cfg, PluginsLoader, renderService, MemoryRedis }).catch(() => { });
    }
    onUnload() {
        this.unloaded = true;
        stopSampler();
    }
    async status() {
        return this.showStatus(false);
    }
    async statusPro() {
        return this.showStatus(true);
    }
    async showStatus(pro) {
        try {
            const snapshot = await getStatusSnapshot({ Bot, cfg, PluginsLoader, renderService, MemoryRedis });
            const renderers = [...renderService.renderers.keys()];
            const renderer = renderers.includes('shotium') ? 'Shotium' : renderers[0] || '—';
            const html = pro ? buildStatusProHtml(snapshot, { renderer }) : buildStatusHtml(snapshot, { renderer });
            const img = await this.render(pro ? 'status-pro' : 'status', {
                selector: '#container',
                documentHtml: wrapHtml(html, ''),
                imgType: 'png',
                saveId: pro ? 'status-pro' : 'status',
            });
            if (img)
                return this.reply(img);
            return this.reply(pro ? buildStatusProText(snapshot) : buildStatusText(snapshot));
        }
        catch { }
        return this.reply(await this.summary());
    }
    /** 主人视图：运行时间 / 内存 / 系统 / 收发消息 */
    async summary() {
        const { recv, send, recvAll, sendAll, users, groups, groupUsers, privateUsers, identities } = Bot.statistics?.config.enabled ? await Bot.statistics.overview() : { recv: '—', send: '—', recvAll: '—', sendAll: '—', users: '—', groups: '—' };
        const rules = PluginsLoader.priority.reduce((n, i) => n + (i.plugin.rule?.length || 0), 0);
        return [
            `MiGao v${getRealVersion()}`,
            `运行时间：${Bot.getTimeDiff()}`,
            `内存使用：${mb(process.memoryUsage().rss)} / 系统 ${mb(os.totalmem())}`,
            `系统版本：${osName()} · ${process.platform} ${process.arch}`,
            `运行环境：Node ${process.version} · ${Bot.uin.length} 个账号在线`,
            `插件：${PluginsLoader.pluginCount} 个 · 规则 ${rules} 条 · 渲染${renderService.renderers.size ? '就绪' : '不可用'}`,
            `用户量：${users} · 群量：${groups}`,
            `群用户：${groupUsers ?? '—'} · 私聊用户：${privateUsers ?? '—'} · 身份记录：${identities ?? '—'}`,
            `消息 今日：收 ${recv} · 发 ${send}`,
            `消息 总计：收 ${recvAll} · 发 ${sendAll}`,
        ].join('\n');
    }
    /**
     * 各插件从开始加载到就绪的耗时（并行导入，含公共依赖解析，仅作参考）
     *
     * 仍然是合并转发，但整段只放一个节点：以前每行一个节点，在 QQ 里要一条条点开看。
     */
    async pluginSpeed() {
        const entries = Object.entries(PluginsLoader.load_time ?? {}).sort((a, b) => b[1] - a[1]);
        if (!entries.length)
            return this.reply('还没有加载耗时数据，重载后再看', true);
        const total = entries.reduce((n, [, t]) => n + t, 0);
        const lines = [
            `插件文件加载耗时：共 ${entries.length} 个，合计 ${ms(total)}`,
            '按就绪耗时倒序；并行导入，数值含公共依赖解析，只作参考',
            ...entries.map(([file, t], i) => `${String(i + 1).padStart(3)}. ${ms(t).padStart(8)}  ${file}`),
        ];
        return this.reply(Bot.makeForwardArray(lines.join('\n'), { user_id: Bot.uin[0] ?? '10000', nickname: '插件加载耗时' }));
    }
}
/**
 * #诊断
 * 主人排查用：运行环境、服务健康、适配器与账号、插件性能、日志与最近收发。
 * 按区块输出合并转发，每块多行，避免逐行刷屏。
 */
const clipText = (value, limit = 80) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
};
const shortToken = (value) => {
    const text = String(value ?? '');
    return text.length > 24 ? `${text.slice(0, 6)}…${text.slice(-4)}` : text;
};
export class Diagnose extends MiGaoPlugin {
    constructor() {
        super({
            name: '诊断',
            dsc: '#诊断',
            event: 'message',
            priority: -Infinity,
            rule: [{ reg: '^#诊断$', fnc: 'diagnose', permission: 'master' }],
        });
    }
    renderState() {
        const ids = renderService?.renderers ? [...renderService.renderers.keys()] : [];
        if (!ids.length)
            return { line: '无可用后端', failures: 0 };
        const parts = [];
        for (const id of ids) {
            if (id === 'puppeteer') {
                let running = false;
                try {
                    running = Boolean(renderService.getRenderer('puppeteer')?.browser);
                }
                catch { }
                parts.push(`puppeteer（Chromium ${running ? '运行中' : '未启动，首次截图时启动'}）`);
            }
            else if (id === 'shotium') {
                let state = null;
                try {
                    state = renderService.getRenderer('shotium')?.status?.();
                }
                catch { }
                const text = state?.closed
                    ? '已关闭'
                    : state?.running
                        ? `Worker 运行中${state.pending ? ` · 处理中 ${state.pending}` : ''}`
                        : 'Worker 未启动，首次渲染时启动';
                parts.push(`shotium（${text}）`);
            }
            else {
                parts.push(id);
            }
        }
        let status = null;
        try {
            status = renderService?.status?.();
        }
        catch { }
        const failures = (Array.isArray(status?.backends) ? status.backends : [])
            .reduce((sum, b) => sum + Number(b?.failures || 0), 0);
        const active = Number(status?.active || 0);
        const waiting = Number(status?.waiting || 0);
        const suffix = [`队列 运行 ${active} · 排队 ${waiting}`];
        if (failures)
            suffix.push(`失败 ${failures}`);
        return { line: `${parts.join(' · ')} · ${suffix.join(' · ')}`, failures };
    }
    storageLines(snapshot) {
        const redis = snapshot?.redis || {};
        const redisKind = redis.kind || (globalThis.redis instanceof MemoryRedis ? '内存存储 · 降级' : '未知');
        const redisSuffix = redis.db && redis.db !== '—' ? ` · ${redis.db}` : '';
        const redisLine = `Redis：${redisKind}${redisSuffix}`;
        const sqlite = snapshot?.sqlite;
        let sqliteLine = 'SQLite：状态未知';
        if (sqlite) {
            if (!sqlite.enabled)
                sqliteLine = 'SQLite：未启用';
            else if (sqlite.waiting)
                sqliteLine = `SQLite：等待统计开始${sqlite.startAt ? `（${formatStatsTime(sqlite.startAt)}）` : ''}`;
            else if (!sqlite.available)
                sqliteLine = 'SQLite：不可用';
            else {
                const extra = [];
                if (sqlite.databaseBytes)
                    extra.push(fmtBytes(sqlite.databaseBytes));
                if (sqlite.queue)
                    extra.push(`队列 ${sqlite.queue}`);
                if (sqlite.recovery)
                    extra.push(`待恢复 ${sqlite.recovery}`);
                if (sqlite.writeErrors)
                    extra.push(`写入错误 ${sqlite.writeErrors}`);
                if (sqlite.logCountFailures)
                    extra.push(`日志计数失败 ${sqlite.logCountFailures}`);
                sqliteLine = `SQLite：schema ${sqlite.schema ?? '—'} · 正常${extra.length ? ` · ${extra.join(' · ')}` : ''}`;
            }
        }
        return [redisLine, sqliteLine];
    }
    async diagnose() {
        let snapshot = null;
        try {
            snapshot = await getStatusSnapshot({ Bot, cfg, PluginsLoader, renderService, MemoryRedis });
        }
        catch { }
        const nodes = [];
        const version = cfg.package?.real_version || cfg.package?.version || '0.0.0';
        const memory = process.memoryUsage();
        const systemMem = snapshot?.mem?.total || os.totalmem();
        const uptime = snapshot?.uptime?.processText || Bot.getTimeDiff?.() || '';
        const osText = snapshot?.os?.distro
            ? `${snapshot.os.distro}${snapshot.os.release ? ` ${snapshot.os.release}` : ''}`
            : osName();
        const kernel = snapshot?.os?.kernel || os.release();
        const alerts = Array.isArray(snapshot?.alerts) ? snapshot.alerts : [];
        const alertLines = alerts.length
            ? alerts.map((a) => `${a.level === 'critical' ? '严重' : '注意'}：${a.title}${a.detail ? ` · ${a.detail}` : ''}`)
            : [snapshot ? '异常：无' : '异常：状态采集失败'];
        const processSummary = (snapshot?.processes?.framework?.list || [])
            .map((p) => `${p.label || p.name} ${fmtBytes(p.rss)}${p.state && p.state !== '运行中' ? `(${p.state})` : ''}${p.pid ? ` PID ${p.pid}` : ''}`);
        nodes.push([
            `MiGao 诊断报告 · ${formatDateTime()}`,
            `MiGao v${version} · 运行 ${uptime} · 主进程内存 ${fmtBytes(memory.rss)} / ${fmtBytes(systemMem)}`,
            ...(processSummary.length ? [`进程：${processSummary.join(' · ')}`] : []),
            `Node ${process.version} · ${process.platform}/${process.arch} · ${osText}${kernel ? ` · ${kernel}` : ''}`,
            ...alertLines,
        ].join('\n'));
        const render = this.renderState();
        const depLines = [];
        for (const dep of SYSTEM_DEPS) {
            const found = await depPath(dep);
            depLines.push(`${dep.cmd} ${found ? '✓' : `✗（缺了会影响：${dep.desc}）`}`);
        }
        nodes.push([
            '【服务状态】',
            ...this.storageLines(snapshot),
            `渲染：${render.line}`,
            `外部命令：${depLines.join(' · ')}`,
        ].join('\n'));
        const adapters = (Bot.adapter ?? []).map((a) => {
            const name = displayAdapterName(a?.name || a?.id);
            const id = String(a?.id ?? '');
            return name && id && name !== id ? `${name}(${id})` : name || id;
        }).filter(Boolean);
        const online = Array.isArray(snapshot?.accounts)
            ? snapshot.accounts.filter((a) => a.online)
            : [...(Bot.uin ?? [])].map((id) => {
                const bot = Bot.bots?.[id];
                return {
                    label: bot ? `${bot.nickname || ''}(${id})` : String(id),
                    adapter: displayAdapterName(bot?.adapter?.name || bot?.adapter?.id || ''),
                };
            });
        const onlineText = online.length
            ? online.map((a) => `${a.label || a.name || a.id}${a.adapter ? ` · ${a.adapter}` : ''}`).join(' · ')
            : '无（协议端未连接）';
        const masters = Object.entries(cfg.master || {}).map(([botId, list]) => {
            const live = Bot.bots?.[botId];
            const adapter = live ? displayAdapterName(live.adapter?.name || live.adapter?.id) : '';
            const label = adapter ? `${adapter} ${botId}` : botId;
            const entries = (Array.isArray(list) ? list : []).map(shortToken);
            return `${label} → ${entries.length ? entries.join('、') : '无'}`;
        });
        nodes.push([
            '【账号与适配器】',
            `适配器：${adapters.join(' · ') || '无'}`,
            `在线账号：${onlineText}`,
            `主人：${masters.length ? masters.join(' · ') : '未配置（发送 #设置主人 设置）'}`,
        ].join('\n'));
        const rules = PluginsLoader.priority.reduce((n, i) => n + (i.plugin?.rule?.length || 0), 0);
        const slow = metrics.list()
            .filter((i) => i.count > 0 && i.total / i.count > 500)
            .slice(0, 5)
            .map((i) => `${i.name} 均 ${(i.total / i.count).toFixed(0)}ms（${i.count} 次，最大 ${i.max}ms）`);
        const perf = Array.isArray(snapshot?.performance) ? snapshot.performance.slice(0, 4) : [];
        const perfLine = perf.length
            ? perf.map((p) => `${p.name} 均 ${Number(p.avg || 0).toFixed(0)}ms${p.p95 == null ? '' : ` / p95 ${Number(p.p95).toFixed(0)}ms`}`).join(' · ')
            : '';
        const pluginLines = [
            '【插件与性能】',
            `插件 ${PluginsLoader.priority.length} 个 · 规则 ${rules} 条 · 定时任务 ${PluginsLoader.task?.length ?? 0} 个`,
            slow.length ? `偏慢插件：${slow.join(' · ')}` : '偏慢插件：无',
        ];
        if (perfLine)
            pluginLines.push(`处理耗时：${perfLine}`);
        nodes.push(pluginLines.join('\n'));
        const logLines = [
            '【日志与最近收发】',
            `日志：等级 ${logger.getLevel()} · 消息内容记录 ${cfg.bot?.log_msg === false ? '关闭' : '开启'}${cfg.bot?.log_retention_days != null ? ` · 保留 ${cfg.bot.log_retention_days} 天` : ''}`,
        ];
        const recent = PluginsLoader.recent || { receive: [], send: [] };
        const tail = (list) => (Array.isArray(list) ? list.slice(-5) : []);
        const receive = tail(recent.receive);
        const send = tail(recent.send);
        const fmtReceive = (i) => `${formatClock(i.time)} ${i.scene} · ${clipText(i.content)}${i.matched ? ` → ${i.matched}` : ''}`;
        const fmtSend = (i) => `${formatClock(i.time)} ${i.scene} · ${clipText(i.content)}${i.plugin ? ` · 由 ${i.plugin}` : ''}`;
        logLines.push(`最近收到：${receive.length ? `\n${receive.map(fmtReceive).join('\n')}` : '无'}`);
        logLines.push(`最近发出：${send.length ? `\n${send.map(fmtSend).join('\n')}` : '无'}`);
        nodes.push(logLines.join('\n'));
        const result = await this.reply(Bot.makeForwardArray(nodes));
        if (result?.error?.length)
            return this.reply(nodes.join('\n\n'));
        return result;
    }
}
