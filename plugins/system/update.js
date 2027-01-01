import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
// @ts-ignore runtime-relative core module
import { needsBuild } from '../../src/build/build.js';
// @ts-ignore runtime-relative core module
import { pluginRoot } from '../../src/bootstrap/plugin-paths.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { MiGaoPlugin } from 'migao';
import { Restart } from './ops.js';
/** 同一时间只允许一个更新流程 */
let updating = false;
const confirmations = new Map();
const confirmedBatch = Symbol('confirmed batch');
const installRoot = fileURLToPath(new URL('../../', import.meta.url));
/**
 * 更新框架本体与插件
 *
 *   #更新 [#安静] [强制] [插件名]
 *   #全部[安静][强制]更新
 *   #更新日志 [插件名]
 *
 * 生态插件会 `new Update(e)` 后直接调用 getPlugin / runUpdate / getLog / restart，
 * 这些方法名与云崽保持一致，不要改。
 */
export default class Update extends MiGaoPlugin {
    constructor(e) {
        super({
            name: '更新',
            dsc: '#更新 #静更新 #强制更新 #全部更新 #更新日志',
            event: 'message',
            priority: -Infinity,
            rule: [
                { reg: '^#更新日志\\s*(.*)$', fnc: 'updateLog', permission: 'master' },
                { reg: '^#全部(安?静)?(强制)?更新$', fnc: 'updateAll', permission: 'master', log: false },
                { reg: '^#重启更新$', fnc: 'update', permission: 'master', log: false },
                /**
                 * 这里刻意不写 permission：规则 `^#更新` 会命中 `#更新抽卡记录` 这类插件指令，
                 * 权限校验失败时 loader 会回一句"没有权限哦"并终止分发，插件就再也接不到了。
                 * 与云崽一致：交给 update() 内部 `if (!this.e?.isMaster) return false` 安静让位。
                 */
                { reg: '^#(安?静)?(强制)?更新\\s*(.*)$', fnc: 'update' },
            ],
        });
        /** 展示名：框架本体为 typeName，插件为目录名 */
        this.typeName = 'MiGao';
        this.isUp = false;
        this.isPkgUp = false;
        this.oldCommitId = '';
        if (e)
            this.e = e;
    }
    /** 静默模式：只说结果，不说"开始更新"与"已是最新" */
    get quiet() {
        return /^#(全部)?(安?静)/.test(this.e?.msg || '');
    }
    onUnload() {
        this.unloaded = true;
    }
    /** 在插件目录（或仓库根）执行命令 */
    directory(plugin) {
        return plugin ? path.join(pluginRoot(), plugin) : installRoot;
    }
    exec(cmd, plugin = '', opts = {}) {
        const cwd = this.directory(plugin);
        return Bot.exec(cmd, { quiet: true, cwd, ...opts });
    }
    /**
     * 把名字解析成 plugins/ 下的目录名；空串表示框架本体，false 表示没找到
     *
     * 宽松匹配：`#更新foo` 能命中 `foo-plugin`，`#更新bar` 会列出所有含 bar 的候选
     *
     * 两种情况分开处理：
     * - **匹配到多个**：直接回复候选列表（用户要的就是"有哪些插件"），更新本身不执行；
     *   仍然返回 false —— 后面的插件照常能拿到这条指令，本体不抢。
     * - **一个都没匹配**：不回复，只把提示挂到 `e.__pluginHint`（由框架在所有插件都没接手时补发）。
     *   规则 `^#更新` 天然会命中 `#更新抽卡记录` 这类插件指令（逍遥、miao…），
     *   本体一旦应答就等于把插件指令截胡了。
     */
    async getPlugin(name = undefined) {
        const plugin = String(name ?? this.e?.msg?.replace(/#(全部)?(安?静)?(强制|重启)?更新(日志)?/, '') ?? '').trim();
        if (!plugin) {
            this.typeName = 'MiGao';
            return '';
        }
        const dirs = await fs.readdir(pluginRoot()).catch(() => []);
        for (const i of [plugin, `${plugin}-Plugin`, `${plugin}-plugin`])
            if (dirs.includes(i))
                return (this.typeName = i);
        const key = plugin.toLowerCase();
        const hits = dirs.filter(i => {
            const low = i.toLowerCase();
            return low.endsWith(`${key}-plugin`) || low.endsWith(key) || low.includes(key);
        });
        if (hits.length === 1)
            return (this.typeName = hits[0]);
        if (hits.length > 1) {
            /** 多个候选：直接回答"有哪些插件"（更新不执行），但仍返回 false 让后面的插件照常接手 */
            await this.reply(`「${plugin}」匹配到多个插件：\n${hits.join(' · ')}\n请写明完整目录名`);
            return false;
        }
        this.e.__pluginHint = `plugins/ 下没有「${plugin}」，可用 #插件列表 查看`;
        return false;
    }
    async getCommitId(plugin = '') {
        return (await this.exec('git rev-parse --short HEAD', plugin)).stdout;
    }
    async getTime(plugin = '') {
        return (await this.exec('git log -1 --pretty=%cd --date=format:"%F %T"', plugin)).stdout;
    }
    async getBranch(plugin = '') {
        return (await this.exec('git branch --show-current', plugin)).stdout;
    }
    async getRemote(branch, plugin = '') {
        return (await this.exec(`git config branch.${branch}.remote`, plugin)).stdout;
    }
    /** string 为真时返回 `origin/master` 这种字符串，否则返回 { remote, branch } */
    async getRemoteBranch(str = false, plugin = '') {
        const branch = await this.getBranch(plugin);
        if (!branch && str)
            return '';
        const remote = await this.getRemote(branch, plugin);
        if (!remote && str)
            return '';
        return str ? `${remote}/${branch}` : { remote, branch };
    }
    async getRemoteUrl(branch, hide, plugin = '') {
        if (branch) {
            const url = (await this.exec(`git config remote.${branch}.url`, plugin)).stdout;
            return hide ? url.replace(/\/\/([^@]+)@/, '//') : url;
        }
        const ret = await this.exec('git config -l', plugin);
        const urls = {};
        for (const i of ret.stdout.match(/remote\..*?\.url=.+/g) || []) {
            const b = i.replace(/remote\.(.*?)\.url=.+/g, '$1');
            const url = i.replace(/remote\..*?\.url=/g, '');
            urls[b] = hide ? url.replace(/\/\/([^@]+)@/, '//') : url;
        }
        return urls;
    }
    // Never switch branches, discard files or rebase from a chat command.
    async preflight(plugin = '') {
        const name = plugin || 'MiGao';
        if (plugin && (plugin !== path.basename(plugin) || ['.', '..'].includes(plugin)))
            return false;
        const status = await this.exec('git --no-optional-locks status --porcelain=v1 --untracked-files=normal', plugin);
        if (status.error || status.stdout.trim()) {
            await this.reply(`「${name}」${status.error ? '工作区检查失败' : '存在本地改动'}，已停止更新，保留全部文件。`);
            return false;
        }
        const branch = await this.exec('git symbolic-ref --quiet --short HEAD', plugin);
        if (branch.error || !branch.stdout.trim()) {
            await this.reply(`「${name}」未处于可更新分支，请在本机核对。`);
            return false;
        }
        return true;
    }
    async confirmForce(targets) {
        if (!this.e?.msg?.includes('强制'))
            return true;
        if (!this.e.isMaster || !this.e.user_id)
            return false;
        const key = JSON.stringify([this.e.self_id, this.e.user_id, this.e.group_id, this.e.channel_id, this.e.msg, targets]);
        const now = Date.now();
        for (const [id, until] of confirmations)
            if (until <= now)
                confirmations.delete(id);
        if (confirmations.delete(key))
            return true;
        confirmations.set(key, now + 60000);
        await this.reply('请在同一会话 60 秒内再次发送相同强制更新指令。确认后先创建本地恢复分支，再尝试快进更新，仍会拒绝覆盖本地改动。');
        return false;
    }
    async runUpdate(plugin = '', opts = {}) {
        this.isUp = false;
        this.isPkgUp = false;
        this.typeName = plugin || 'MiGao';
        const dir = this.directory(plugin);
        if (!await Bot.fsStat(path.join(dir, '.git'))) {
            await this.reply(`「${this.typeName}」没有独立 Git 仓库，已停止更新。`);
            return false;
        }
        if (!await this.preflight(plugin))
            return false;
        if (this.e?.msg?.includes('强制')) {
            if (opts.confirmation !== confirmedBatch && !await this.confirmForce([plugin]))
                return false;
            const backup = 'migao-recovery/' + randomUUID();
            if ((await this.exec(['git', 'branch', backup, 'HEAD'], plugin)).error) {
                await this.reply('创建恢复分支失败，已停止更新。');
                return false;
            }
            await this.reply(`「${this.typeName}」更新前的恢复分支为 ${backup}`);
        }
        const before = await this.exec('git rev-parse --verify HEAD', plugin);
        if (before.error || !/^[0-9a-f]{40,64}$/.test(before.stdout))
            return false;
        this.oldCommitId = await this.getCommitId(plugin);
        if (!this.quiet && !opts.silentStart)
            await this.reply(`开始更新 ${this.typeName}`);
        const pull = await this.exec('git pull --ff-only --no-rebase --no-autostash', plugin);
        if (pull.error) {
            await this.reply(`「${this.typeName}」快进更新失败，请在本机检查工作区、分支和远端连接。`);
            return false;
        }
        const after = await this.exec('git rev-parse --verify HEAD', plugin);
        if (after.error || !/^[0-9a-f]{40,64}$/.test(after.stdout))
            return false;
        if (before.stdout === after.stdout) {
            if (!this.quiet)
                await this.reply(`${this.typeName} 已是最新`);
            return true;
        }
        const changed = await this.exec(['git', 'diff', '--name-only', before.stdout, after.stdout, '--'], plugin);
        if (changed.error) {
            await this.reply('无法核对更新文件，已阻止重启。');
            return false;
        }
        this.isPkgUp = /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/m.test(changed.stdout);
        if (this.isPkgUp && !await this.updatePackage(plugin))
            return false;
        if (!plugin && !await this.build())
            return false;
        this.isUp = true;
        await this.reply(`${this.typeName} 更新成功\n更新时间：${await this.getTime(plugin)}`);
        const log = await this.getLog(plugin);
        if (log)
            await this.reply(log);
        return true;
    }
    async build() {
        const dir = this.directory('');
        const ret = await this.exec('pnpm build', '');
        if (ret.error || needsBuild(dir)) {
            await this.reply('内核编译失败或产物不完整，已阻止重启。请在本机核对依赖并重新构建。');
            return false;
        }
        return true;
    }
    async update() {
        if (!this.e?.isMaster)
            return false;
        if (updating)
            return this.reply('正在更新，请稍候再试');
        /** rule 里带捕获组时 useHandler 会传参，这里统一按消息解析 */
        const plugin = await this.getPlugin();
        if (plugin === false)
            return false;
        updating = true;
        try {
            if (await this.runUpdate(plugin) && this.isUp)
                this.restart();
        }
        catch (error) {
            this.isUp = false;
            Bot.makeLog('error', ['更新校验异常', error], 'Update');
            await this.reply('更新未完成，已阻止重启。请核对工作区、依赖和构建产物。');
        }
        finally {
            updating = false;
        }
    }
    async gitPluginDirs() {
        const dirs = await fs.readdir(pluginRoot()).catch(() => []);
        const found = await Promise.all(dirs.map(async (dir) => ((await Bot.fsStat(path.join(pluginRoot(), dir, '.git'))) ? dir : null)));
        return found.filter(Boolean).sort();
    }
    async updateOne(plugin, opts = {}) {
        const msgs = [];
        const name = plugin || 'MiGao';
        const task = new Update({
            ...this.e,
            reply: (msg) => {
                if (!msg)
                    return;
                if (msg.type === 'node' && Array.isArray(msg.data)) {
                    for (const item of msg.data)
                        if (item?.message)
                            msgs.push(item.message);
                }
                else {
                    msgs.push(msg);
                }
            },
        });
        let ok = false;
        try {
            ok = await task.runUpdate(plugin, opts);
        }
        catch (err) {
            Bot.makeLog('error', [`更新 ${name} 失败`, err], 'Update');
            msgs.push(`「${name}」更新异常：${err?.message || err}`);
        }
        return { name, ok, isUp: task.isUp, isPkgUp: task.isPkgUp, msgs };
    }
    async updateAll() {
        if (!this.e?.isMaster)
            return false;
        if (updating)
            return this.reply('正在更新，请稍候再试');
        updating = true;
        this.isUp = false;
        this.isPkgUp = false;
        try {
            const targets = ['', ...(await this.gitPluginDirs())];
            for (const target of targets)
                if (!await this.preflight(target))
                    return false;
            if (!await this.confirmForce(targets))
                return false;
            const type = this.e?.msg?.includes('强制') ? '强制更新' : '更新';
            if (!this.quiet)
                await this.reply(`开始全部${type}，共 ${targets.length} 个仓库`);
            const results = await Promise.all(targets.map((plugin) => this.updateOne(plugin, { silentStart: true, confirmation: confirmedBatch })));
            const updated = [];
            const failed = [];
            const latest = [];
            for (const r of results) {
                if (r.ok && r.isUp) {
                    this.isUp = true;
                    updated.push(r);
                }
                else if (!r.ok) {
                    failed.push(r);
                }
                else {
                    latest.push(r);
                }
                if (r.isPkgUp)
                    this.isPkgUp = true;
            }
            const forwardMsgs = [];
            if (updated.length || failed.length || !this.quiet) {
                forwardMsgs.push(`全部${type}完成（共 ${targets.length} 个：更新 ${updated.length} / 最新 ${latest.length} / 失败 ${failed.length}）`);
                for (const r of updated)
                    forwardMsgs.push(...r.msgs);
                for (const r of failed)
                    forwardMsgs.push(...r.msgs);
                if (!this.quiet && latest.length)
                    forwardMsgs.push(latest.flatMap((r) => r.msgs).join('\n\n'));
            }
            if (forwardMsgs.length)
                await this.reply(Bot.makeForwardArray(forwardMsgs));
            if (failed.length) {
                this.isUp = false;
                await this.reply('部分仓库更新失败，已阻止自动重启。');
                return false;
            }
            if (this.isUp)
                this.restart();
        }
        finally {
            updating = false;
        }
    }
    async updatePackage(plugin = '') {
        const dir = this.directory(plugin);
        const locked = await Bot.fsStat(path.join(dir, 'pnpm-lock.yaml'));
        const ret = await this.exec(`pnpm install --ignore-workspace --ignore-scripts${locked ? ' --frozen-lockfile' : ''}`, plugin);
        if (ret.error)
            await this.reply(`「${plugin || 'MiGao'}」依赖安装失败，已阻止重启。`);
        return !ret.error;
    }
    /** 延迟一点再重启，保证上面的消息先发出去 */
    restart(delay = 2000) {
        if (!this.isUp)
            return;
        setTimeout(() => new Restart(this.e).restart(), delay);
    }
    /** 提交日志：有 oldCommitId 时列出上次更新之后的提交（返回可转发的数组） */
    async getLog(plugin = '') {
        const ret = await this.exec('git log -100 --pretty="%h||[%cd] %s" --date=format:"%F %T"', plugin);
        if (ret.error)
            return '读取提交日志失败';
        /** 单独查看日志（没有更新基线）时只列最近 10 条 */
        const max = this.oldCommitId ? 100 : 10;
        const log = [];
        for (const str of ret.stdout.split('\n')) {
            const [id, msg] = str.split('||');
            if (!msg)
                continue;
            if (this.oldCommitId && id === this.oldCommitId)
                break;
            if (msg.includes('Merge branch'))
                continue;
            log.push(msg);
            if (log.length >= max)
                break;
        }
        if (!log.length)
            return '';
        const msg = [`${this.typeName} 更新日志，共 ${log.length} 条`, log.join('\n\n')];
        const url = await this.getRemoteUrl((await this.getRemoteBranch(false, plugin)).remote, true, plugin);
        if (typeof url === 'string' && url)
            msg.push(url);
        return Bot.makeForwardArray(msg);
    }
    async updateLog() {
        const plugin = await this.getPlugin();
        if (plugin === false)
            return false;
        const log = await this.getLog(plugin);
        return this.reply(log || `${this.typeName} 暂无新的提交`);
    }
}
/** 兼容旧插件的具名导入：import { update } from '../../system/update.js' */
export { Update as update };
