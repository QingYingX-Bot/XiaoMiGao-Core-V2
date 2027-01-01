import fs from 'node:fs/promises';
import { MiGaoPlugin } from 'migao';
// @ts-ignore runtime-relative core module
import { logFilesForDay, runtimeLogPath } from '../../lib/core/log.js';
/** 日志尾部读取窗口（字节）；足够容纳上千行日志，避免整文件读入 */
const TAIL_BYTES = 4 * 1024 * 1024;
const MAX_LINES = 1000;
const ANSI_RE = /\x1b\[[0-9;]*m/g;
/** 本地日期 YYYY-MM-DD（与日志文件命名一致） */
function localDay(now = new Date()) {
    const pad = (v) => String(v).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
/**
 * 解析 #日志 / #错误日志 参数
 *   #日志              → 运行日志最近 100 行
 *   #日志500           → 运行日志最近 500 行
 *   #日志 500 关键词   → 运行日志最近 500 行中过滤关键词
 *   #日志 关键词       → 运行日志关键词过滤
 *   #错误日志 [行数] [关键词]
 */
function parseLogCommand(msg) {
    const text = String(msg ?? '').trim();
    const isError = text.includes('错误');
    const rest = text.replace(/^#(运行|错误)*日志/, '').trim();
    const match = rest.match(/^(\d+)(?:\s+(.*))?$/);
    const lineNum = match ? Math.max(1, Math.min(MAX_LINES, Number(match[1]))) : 100;
    const keyWord = (match ? match[2] : rest)?.trim() || '';
    return { isError, lineNum, keyWord };
}
const TIME_RE = /^(\d{2}:\d{2}:\d{2}\.\d{3})\s/;
function splitBlocks(raw) {
    const blocks = [];
    for (const line of raw.split(/\r?\n/).map((item) => item.replace(ANSI_RE, '').trimEnd()).filter(Boolean)) {
        const match = line.match(TIME_RE);
        if (match || !blocks.length)
            blocks.push({ time: match?.[1] || '', lines: [line] });
        else
            blocks.at(-1).lines.push(line);
    }
    return blocks;
}
async function readTail(file, maxBytes = TAIL_BYTES) {
    let handle;
    try {
        handle = await fs.open(file, 'r');
        const { size } = await handle.stat();
        if (!size)
            return '';
        const start = Math.max(0, size - maxBytes);
        const length = size - start;
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, start);
        let text = buffer.toString('utf8');
        if (start > 0) {
            const nl = text.indexOf('\n');
            if (nl >= 0)
                text = text.slice(nl + 1);
        }
        return text;
    }
    catch {
        return '';
    }
    finally {
        await handle?.close().catch(() => { });
    }
}
/**
 * #日志 [条数] [关键词] / #错误日志
 * 发送最近的运行日志（转发消息）
 */
export default class SendLog extends MiGaoPlugin {
    constructor() {
        super({
            name: '发送日志',
            dsc: '发送最近运行日志',
            event: 'message',
            priority: -Infinity,
            rule: [{ reg: '^#(运行|错误)*日志[0-9]*(.*)', fnc: 'sendLog', permission: 'master' }],
        });
        this.lineNum = 100;
        this.maxNum = MAX_LINES;
        this.keyWord = '';
    }
    get logFile() {
        return runtimeLogPath(localDay());
    }
    get logFiles() {
        return logFilesForDay(localDay());
    }
    get errFiles() {
        return logFilesForDay(localDay(), 'all');
    }
    async sendLog() {
        const parsed = parseLogCommand(this.e?.msg);
        this.lineNum = parsed.lineNum;
        this.keyWord = parsed.keyWord;
        const files = parsed.isError ? this.errFiles : this.logFiles;
        const blocks = [];
        for (const file of files)
            blocks.push(...splitBlocks(await readTail(file)));
        blocks.sort((a, b) => a.time.localeCompare(b.time));
        let filtered = parsed.isError
            ? blocks.filter((block) => block.lines.some((line) => /\b(?:ERROR|FATAL)\b/.test(line)))
            : blocks;
        if (this.keyWord)
            filtered = filtered.filter((block) => block.lines.join('\n').includes(this.keyWord));
        const limit = Math.max(1, Math.min(this.maxNum, Number(this.lineNum) || 100));
        const selected = [];
        let lines = 0;
        for (let i = filtered.length - 1; i >= 0 && lines < limit; i -= 1) {
            selected.push(filtered[i]);
            lines += filtered[i].lines.length;
        }
        selected.reverse();
        const log = selected.flatMap((block) => block.lines);
        const type = this.keyWord || (parsed.isError ? '错误' : '运行');
        if (!log.length)
            return this.reply(`暂无相关日志：${type}`);
        return this.reply(await Bot.makeForwardArray([`最近${log.length}条${type}日志`, log.join('\n')]));
    }
    /** 读取日志文件并返回最新的若干行（关键词过滤时最多 maxNum 行） */
    async getLog(logFile) {
        const raw = await readTail(logFile);
        if (!raw)
            return [];
        const lines = raw
            .split(/\r?\n/)
            .map((line) => line.replace(ANSI_RE, '').trimEnd())
            .filter(Boolean);
        let picked;
        if (this.keyWord) {
            picked = [];
            for (let i = lines.length - 1; i >= 0 && picked.length < this.maxNum; i -= 1) {
                if (lines[i].includes(this.keyWord))
                    picked.push(lines[i]);
            }
        }
        else {
            const n = Math.max(1, Math.min(this.maxNum, Number(this.lineNum) || 100));
            picked = lines.slice(-n).reverse();
        }
        return picked;
    }
}
