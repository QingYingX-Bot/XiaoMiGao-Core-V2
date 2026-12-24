// XiaoMiGao · templates/_shared/tokens.ts
export const T = {
    ink: '#0F172A',
    sub: '#64748B',
    mute: '#94A3B8',
    accent: '#4F46E5',
    accentSoft: '#818CF8',
    glass: 'rgba(255,255,255,0.72)',
    surface: '#FFFFFF',
    stroke: 'rgba(15,23,42,0.06)',
    canvas: 'linear-gradient(160deg,#FAFBFC 0%,#F1F5F9 55%,#EEF2FF 100%)',
    medals: ['#B45309', '#64748B', '#92400E'],
    r: { sm: '6px', md: '10px', lg: '20px' },
    shadow: '0 1px 2px rgba(15,23,42,.04), 0 8px 24px rgba(15,23,42,.06)',
    font: '-apple-system,BlinkMacSystemFont,"Segoe UI Variable","Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
    num: 'font-variant-numeric:tabular-nums',
};
export function pageShell(w = 860) {
    return `width:${w}px;margin:0;padding:40px;background:${T.canvas};font-family:${T.font};color:${T.ink}`;
}
export function cardShell() {
    return `background:${T.glass};border:1px solid ${T.stroke};border-radius:${T.r.lg};box-shadow:${T.shadow};overflow:hidden`;
}
export function rankColor(rank) {
    return rank >= 1 && rank <= 3 ? T.medals[rank - 1] : T.mute;
}
export const tokenVars = [
    ['ink', T.ink],
    ['sub', T.sub],
    ['mute', T.mute],
    ['accent', T.accent],
    ['accent-soft', T.accentSoft],
    ['glass', T.glass],
    ['stroke', T.stroke],
];
export function themeCss(theme) {
    const entries = [];
    if (theme?.accent)
        entries.push(`--xmg-accent:${theme.accent}`);
    if (theme?.accentSoft)
        entries.push(`--xmg-accent-soft:${theme.accentSoft}`);
    return entries.length ? `:root{${entries.join(';')}}` : '';
}
