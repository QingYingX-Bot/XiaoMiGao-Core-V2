import { ulid } from 'ulid';
import { MiGaoPlugin, cfg, writeTerminalNotice } from 'migao';
const pending = new Map();
const lifetime = 120;
const keyOf = e => JSON.stringify([String(e.self_id), String(e.user_id)]);
/**
 * #设置主人 / #新增主人        同一条规则：不带目标时走验证码流程（任何人都能发起）
 *                              带 @用户 或 QQ 号时由主人直接写入配置
 * #删除主人 [@用户|QQ号]       主人直接移除，至少保留一个主人
 */
export default class Master extends MiGaoPlugin {
    constructor() {
        super({
            name: '设置主人',
            dsc: '#设置主人 #新增主人 #删除主人',
            event: 'message',
            priority: -Infinity,
            rule: [
                { reg: '^#设置主人验证码$', fnc: 'code', permission: 'master' },
                { reg: '^#(设置|新增|添加)主人', fnc: 'master' },
                { reg: '^#(删除|移除)主人', fnc: 'removeMaster', permission: 'master' },
            ],
        });
    }
    code() {
        if (!cfg.isMasterEvent(this.e))
            return false;
        return this.reply('验证码仅在本机交互终端显示，无法通过聊天获取。');
    }
    /** 写入用户配置；文件/目录被误删时自愈重建；remove 为真时从列表移除 */
    async edit(user, remove = false) {
        const id = String(user);
        const entry = this.e.self_id + ':' + id;
        cfg.updatePermissions(settings => {
            const list = key => settings[key] == null ? [] : [].concat(settings[key]);
            const master = list('master'), global = list('masterQQ');
            if (remove) {
                if (!master.some(v => [entry, id].includes(String(v))))
                    throw Error('该用户不在主人列表里');
                const remaining = master.filter(v => ![entry, id].includes(String(v)));
                if (!remaining.length)
                    throw Error('至少要保留一个主人');
                settings.master = remaining;
                settings.masterQQ = global.filter(v => String(v) !== id);
            }
            else {
                if (!master.map(String).includes(entry))
                    master.push(entry);
                if (!global.map(String).includes(id))
                    global.push(user);
                settings.master = master;
                settings.masterQQ = global;
            }
        });
    }
    /** @用户 或消息里直接写 QQ 号 */
    getTargetQQ() {
        if (this.e.at)
            return String(this.e.at);
        const qq = String(this.e.msg).replace(/^#(设置|新增|添加|删除|移除)主人/, '').trim();
        return /^\d{5,}$/.test(qq) ? qq : null;
    }
    addMaster(qq) {
        return this.edit(qq)
            .then(() => this.reply(`[${qq}] 已被设置为主人`, true))
            .catch(err => this.reply(`写入配置失败：${err.message || err}`, true));
    }
    async removeMaster() {
        const qq = this.getTargetQQ();
        if (!qq)
            return this.reply('请 @用户 或带上 QQ 号', true);
        try {
            await this.edit(qq, true);
        }
        catch (err) {
            return this.reply(`写入配置失败：${err.message || err}`, true);
        }
        return this.reply(`[${qq}] 已被移除主人`, true);
    }
    /** 不带目标 → 验证码流程；带 @/QQ 号 → 主人直接添加 */
    master() {
        if (!cfg.hasValidIdentity(this.e))
            return false;
        const qq = this.getTargetQQ();
        if (qq) {
            if (!cfg.isMasterEvent(this.e))
                return this.reply('只有主人可以直接添加，请发送 #设置主人 走验证码流程', true);
            return this.addMaster(qq);
        }
        if (cfg.isMasterEvent(this.e))
            return this.reply(`[${this.e.user_id}] 已经为主人`, true);
        if (!process.stderr.isTTY)
            return this.reply('请由已有主人添加，或使用本机账号管理工具。');
        const key = keyOf(this.e);
        const entry = {
            bot: String(this.e.self_id),
            user: String(this.e.user_id),
            value: 'MIGAO-VERIFY-' + ulid(),
            group: String(this.e.group_id ?? ''),
            expires: Date.now() + lifetime * 1000,
        };
        pending.set(key, entry);
        setTimeout(() => { if (pending.get(key) === entry)
            pending.delete(key); }, lifetime * 1000).unref();
        // No logger, chat reply or persistent command history may carry the challenge.
        const safe = value => String(value).replace(/[\x00-\x1f\x7f]/g, '');
        writeTerminalNotice(`[MiGao] 设置主人验证码 · 机器人 ${safe(entry.bot)} · 用户 ${safe(entry.user)} · 2 分钟内有效 · ${entry.value}\n`);
        this.setContext('verify', false, lifetime);
        return this.reply(`[${this.e.user_id}] 请输入验证码`, true);
    }
    async verify() {
        if (!cfg.hasValidIdentity(this.e))
            return 'continue';
        const key = keyOf(this.e);
        const entry = pending.get(key);
        if (!entry || entry.group !== String(this.e.group_id ?? '') || !this.getContext('verify'))
            return 'continue';
        const verified = entry.expires > Date.now() && this.e.msg?.trim().toUpperCase() === entry.value.toUpperCase();
        pending.delete(key);
        this.finish('verify');
        if (verified) {
            try {
                await this.edit(this.e.user_id);
            }
            catch (err) {
                Bot.makeLog('error', ['写入主人配置失败', err], 'Master');
                return this.reply(`写入配置失败：${err.message || err}`, true);
            }
            return this.reply(`[${this.e.user_id}] 设置主人完成`, true);
        }
        return this.reply('验证码错误', true);
    }
}
