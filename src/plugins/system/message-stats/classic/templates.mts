// XiaoMiGao · src/render/templates.ts
import { createHash } from 'node:crypto';
import { atoms } from './atoms.mjs';
export function html(strings, ...values) {
    let out = strings[0] ?? '';
    for (let i = 0; i < values.length; i++)
        out += String(values[i]) + (strings[i + 1] ?? '');
    return out;
}
export function escapeHtml(value) {
    return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}
export function wrapHtml(body, css = '') {
    const style = `<style>${baseCss}${css}</style>`;
    const isDocument = /^\s*(<!doctype\s+html|<html[\s>])/i.test(body) || /<html[\s>]/i.test(body);
    if (isDocument) {
        if (/<\/head>/i.test(body))
            return body.replace(/<\/head>/i, `${style}</head>`);
        return body.replace(/<html([^>]*)>/i, `<html$1><head><meta charset="utf-8">${style}</head>`);
    }
    return `<!doctype html><html><head><meta charset="utf-8">${style}</head><body><div id="container">${body}</div></body></html>`;
}
export function lintTemplateHtml(body, css = '') {
    const text = `${body}\n${css}`.toLowerCase();
    const blocked = ['<script', 'onload=', 'onclick=', 'animation:', 'transition:', ':hover', ':active', ':visited', ':focus', '@keyframes'];
    const hit = blocked.find(item => text.includes(item));
    if (hit)
        throw new Error(`template contains blocked dynamic feature: ${hit}`);
}
const baseCss = `*,::before,::after{box-sizing:border-box}body{margin:0;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#0f172a;background:transparent}.xmg-card{width:900px;border-radius:24px;background:#fff;padding:32px;color:#0f172a;box-shadow:0 24px 80px rgba(15,23,42,.18)}.xmg-title{margin:0 0 20px;font-size:36px;line-height:1.15;font-weight:800}.xmg-list{display:grid;gap:12px}.xmg-item{border-radius:16px;background:#f1f5f9;padding:14px 18px;font-size:20px;line-height:1.45}.xmg-muted{color:#64748b}#container{display:inline-block}*{transition:none!important;animation:none!important}*:hover{filter:none!important;transform:none!important}` + atoms;
export const baseCssVersion = createHash('sha256').update(baseCss).digest('hex').slice(0, 16);
