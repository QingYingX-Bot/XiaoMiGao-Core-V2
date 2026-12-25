// XiaoMiGao · templates/message-stats/bot-help.ts
import { escapeHtml, html } from './templates.mjs';
import { T, cardShell, pageShell } from './tokens.mjs';
import { footNote, header, statRow } from './components.mjs';
const e = (v) => escapeHtml(v);
function pill(text) {
    return `<div style="flex:none;font-size:11px;font-weight:700;color:var(--xmg-accent);`
        + `background:rgba(15,23,42,.05);padding:2px 6px;border-radius:5px;white-space:nowrap">${e(text)}</div>`;
}
function helpCard(row) {
    const right = row.alias ? pill(row.alias) : row.args ? pill(row.args) : '';
    return `<div style="padding:11px 13px;border-radius:11px;background:rgba(15,23,42,.028);border:1px solid ${T.stroke}">
      <div style="display:flex;align-items:center;gap:8px;justify-content:space-between">
        <div style="font-size:15px;font-weight:700;color:${T.ink};line-height:1.35;word-break:break-word">${e(row.command)}</div>
        ${right}
      </div>
      ${row.note ? `<div style="font-size:12px;color:${T.mute};margin-top:4px;line-height:1.45;word-break:break-word">${e(row.note)}</div>` : ''}
    </div>`;
}
function linesOf(rows) {
    const n = rows.length;
    if (n <= 3)
        return n ? [rows] : [];
    const full = Math.floor(n / 3);
    const rest = n % 3;
    const lines = Array.from({ length: full }, (_, i) => rows.slice(i * 3, i * 3 + 3));
    const tail = rows.slice(full * 3);
    if (rest === 1 && lines.length) {
        const last = lines.pop();
        lines.push(last.slice(0, 2), [...last.slice(2), ...tail]);
    }
    else if (tail.length) {
        lines.push(tail);
    }
    return lines;
}
export function botMessageHelp(data) {
    const blocks = data.sections
        .filter(sectionData => sectionData.rows.length > 0)
        .map((sectionData, sectionIndex) => {
        const grid = linesOf(sectionData.rows)
            .map(line => `<div style="display:grid;grid-template-columns:repeat(${line.length},1fr);gap:10px">${line.map(helpCard).join('')}</div>`)
            .join('');
        const border = sectionIndex > 0 ? `border-top:1px solid ${T.stroke};` : '';
        return `<div style="${border}padding:24px 36px 28px">
      <div style="font-size:17px;font-weight:700;letter-spacing:-.2px;margin-bottom:14px;color:${T.ink}">${e(sectionData.title)}<span style="font-size:13px;font-weight:600;color:${T.mute};margin-left:7px">${sectionData.rows.length} 条</span></div>
      <div style="display:flex;flex-direction:column;gap:10px">${grid}</div>
    </div>`;
    })
        .join('');
    return html `<main data-xmg-template="bot.message.help" style="${pageShell()}">
  <div style="${cardShell()}">
    ${header({ eyebrow: 'Bot Message Stats', title: data.title, sub: data.subtitle })}
    ${statRow(data.metrics)}
    ${blocks}
    ${footNote(data.rangeNote)}
  </div>
</main>`;
}
