/**
 * 帮助数据与静态渲染
 *
 * 只生成静态 HTML（无脚本/动画/过渡/hover），供 Shotium / Puppeteer 共用；
 * 出图失败时由调用方按同一份 sections 生成文字版。
 */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c])
const C = {
  ink: '#0F172A',
  mute: '#64748B',
  faint: '#94A3B8',
  accent: '#4F46E5',
  stroke: 'rgba(15,23,42,.08)',
}

/** 图片总宽 = 列 * 列宽 + 左右外边距 + 卡片间空隙 */
export const HELP_LAYOUT = Object.freeze({
  columns: 2,
  cardWidth: 340,
  outerGap: 24,
  cardGap: 12,
  width: 2 * 340 + 2 * 24 + 12, // 740
})

const ROLE_TAGS = {
  master: '仅机器人主人',
  owner: '仅群主',
  admin: '群主/群管理员',
}

export const SYSTEM_HELP_SECTIONS = [
  {
    title: '基础',
    perm: 'all',
    rows: [
      { command: '#帮助', desc: '显示这份命令清单（图片，失败自动回落文字）' },
      { command: '#水群帮助', desc: '完整的水群统计命令清单' },
    ],
  },
  {
    title: '水群统计（常用）',
    perm: 'all',
    rows: [
      { command: '#水群日榜', desc: '今天 · 本群' },
      { command: '#水群周榜', desc: '本周一 ~ 今天 · 本群' },
      { command: '#水群月榜', desc: '本月 1 日 ~ 今天 · 本群（别名 #水群榜）' },
      { command: '#水群总榜', desc: '数据最早日 ~ 今天 · 全部群' },
      { command: '#水群统计', desc: '本群概览 + 近 7 天趋势 + 私聊概览' },
      { command: '#水群总统计', args: '[N|all]', desc: '机器人全局（群聊 + 私聊）+ 群排行（别名 #总水群统计）' },
      { command: '#水群查询', args: '[@人]', desc: '别名 #我的水群 · 个人周期表 + 消息类型表' },
      {
        command: '#水群机器人',
        args: '[日|周|月|年|总|群|活跃]',
        desc: '机器人自身发言（默认日；兼容 #机器人发言 / #机器人群排行）',
      },
      { command: '#统计范围', desc: '数据起点 / 配置下界' },
    ],
  },
  {
    title: '状态与诊断',
    perm: 'master',
    rows: [
      { command: '#状态', desc: '运行状态面板（仅主人）' },
      { command: '#诊断', desc: '排查机器人为什么没响应' },
      { command: '#插件速度', desc: '别名 #插件加载 / #插件耗时 · 各插件加载耗时' },
    ],
  },
  {
    title: '运维',
    perm: 'master',
    rows: [
      { command: '#插件列表', desc: '别名 #指令列表 · 查看已加载插件与规则' },
      { command: '#日志', args: '[行数] [关键词]', desc: '默认运行日志（别名 #运行日志）' },
      { command: '#错误日志', args: '[行数] [关键词]', desc: '错误日志文件（与 #日志 同实现，目标不同）' },
      { command: '#重载', args: '[插件名]', desc: '无参数补漏加载；带关键词强制刷新并解除熔断' },
      { command: '#重启', desc: '重启实例' },
      { command: '#关机', desc: '别名 #停机 · 停止响应，仅 #开机 可恢复' },
      { command: '#开机', desc: '关机后恢复响应' },
      { command: '#更新', args: '[插件名]', desc: '更新框架或指定插件；静默/强制写作 #静更新 / #强制更新' },
      { command: '#全部更新', desc: '更新框架 + 全部 git 插件；静默/强制写作 #全部静更新 / #全部强制更新' },
      { command: '#重启更新', desc: '更新后重启实例' },
      { command: '#更新日志', args: '[插件名]', desc: '查看更新提交记录' },
      { command: '#撤回', desc: '撤回触发消息与机器人回复' },
      { command: '#命令统计', args: '[日|周|月|年|总] [N|all]', desc: '查看命令调用次数排行（仅主人）' },
      { command: '#渲染统计', args: '[日|周|月|年|总] [N|all]', desc: '查看渲染次数、成功率、耗时与模板排行（仅主人）' },
      { command: '#渲染重启', desc: '重启渲染后端（仅主人）' },
    ],
  },
  {
    title: '主人设置',
    perm: 'master',
    rows: [
      {
        command: '#设置主人',
        args: '[@人|QQ号]',
        desc: '别名 #新增主人 / #添加主人 · 不带目标走本机终端验证码流程',
      },
      { command: '#删除主人', args: '[@人|QQ号]', desc: '别名 #移除主人 · 至少保留一个主人' },
      { command: '#设置主人验证码', desc: '提示验证码仅本机交互终端显示' },
    ],
  },
  {
    title: '水群管理',
    perm: 'master',
    rows: [
      {
        command: '#水群可见性',
        args: '[本群|历史|恢复 <群> <成员>]',
        desc: '退群隐藏记录与手动恢复（仅主人）',
      },
      { command: '#水群刷新昵称', desc: '从适配器拉取当前群成员最新昵称 / 群名片' },
      { command: '#水群清理缓存', desc: '清空头像缓存' },
      { command: '#水群校验', desc: '校验统计库（深度校验）' },
      { command: '#水群重算', desc: '按当前规则重算汇总' },
      { command: '#水群重解析', desc: '重解析明细并切换统计版本' },
      { command: '#水群备份', desc: '立即备份统计 SQLite' },
      { command: '#水群健康', desc: '查看统计健康状态' },
    ],
  },
]

export const WATER_HELP_SECTIONS = [
  {
    title: '榜单',
    perm: 'all',
    rows: [
      { command: '#水群总榜', desc: '数据最早日 ~ 今天 · 全部群' },
      { command: '#水群日榜', desc: '今天 · 本群' },
      { command: '#水群周榜', desc: '本周一 ~ 今天 · 本群' },
      { command: '#水群月榜', desc: '本月 1 日 ~ 今天 · 本群（别名 #水群榜）' },
      { command: '#上月水群榜', desc: '上月整月 · 本群' },
      { command: '#水群年榜', desc: '今年 1 月 1 日 ~ 今天 · 本群' },
      { command: '#昨日水群榜', desc: '昨天 · 本群' },
    ],
  },
  {
    title: '统计与信息',
    perm: 'all',
    rows: [
      { command: '#水群统计', desc: '本群概览 + 近 7 天趋势 + 私聊概览' },
      { command: '#水群信息', desc: '数据最早日 / 记录群数 / 记录用户数' },
      {
        command: '#水群总统计',
        args: '[N|all]',
        desc: '机器人全局（群聊 + 私聊）+ 群排行（别名 #总水群统计）',
      },
      { command: '#统计范围', desc: '数据起点 / 配置下界' },
      { command: '#水群帮助', desc: '显示这份清单' },
    ],
  },
  {
    title: '个人',
    perm: 'all',
    rows: [
      { command: '#水群查询', args: '[@人]', desc: '别名 #我的水群 · 个人周期表 + 消息类型表' },
      { command: '#水群查询群列表', args: '[@人]', desc: '该用户活跃过的群' },
    ],
  },
  {
    title: '机器人',
    perm: 'all',
    rows: [
      {
        command: '#水群机器人',
        args: '[日|周|月|年|总|群|活跃]',
        desc: '机器人自身发言（默认日；兼容 #机器人发言 / #机器人群排行；旧写法默认月）',
      },
    ],
  },
  {
    title: '水群管理',
    perm: 'master',
    rows: [
      {
        command: '#水群可见性',
        args: '[本群|历史|恢复 <群> <成员>]',
        desc: '退群隐藏记录查看与手动恢复（整体仅主人）',
      },
      { command: '#水群刷新昵称', desc: '从适配器拉取当前群成员最新昵称 / 群名片' },
      { command: '#水群清理缓存', desc: '清空头像缓存' },
      { command: '#水群校验', desc: '校验统计库（深度校验）' },
      { command: '#水群重算', desc: '按当前规则重算汇总' },
      { command: '#水群重解析', desc: '重解析明细并切换统计版本' },
      { command: '#水群备份', desc: '立即备份统计 SQLite' },
      { command: '#水群健康', desc: '查看统计健康状态' },
    ],
  },
]

export function viewerOf(event) {
  return {
    isMaster: event?.isMaster === true,
    isOwner: event?.member?.is_owner === true,
    isAdmin: event?.member?.is_admin === true,
  }
}

export function roleLabel(viewer) {
  if (viewer?.isMaster) return '机器人主人'
  if (viewer?.isOwner) return '群主'
  if (viewer?.isAdmin) return '群管理员'
  return '普通成员'
}

export function canView(perm, viewer) {
  if (!perm || perm === 'all') return true
  if (viewer?.isMaster) return true
  if (perm === 'master') return false
  if (perm === 'owner') return viewer?.isOwner === true
  if (perm === 'admin') return viewer?.isOwner === true || viewer?.isAdmin === true
  return false
}

export function visibleHelpSections(sections, viewer) {
  return sections.filter((section) => canView(section.perm, viewer))
}

function itemCard(row) {
  const args = row.args ? ` <span style="font-weight:600;color:#475569">${esc(row.args)}</span>` : ''
  return `<div style="width:${HELP_LAYOUT.cardWidth}px;box-sizing:border-box;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.86);border:1px solid ${C.stroke}">
    <div style="font-size:14px;font-weight:700;color:${C.ink};line-height:1.45;word-break:break-word">${esc(row.command)}${args}</div>
    <div style="font-size:12px;color:${C.mute};margin-top:4px;line-height:1.5;word-break:break-word">${esc(row.desc)}</div>
  </div>`
}

function sectionBlock(section) {
  const cards = section.rows.map(itemCard).join('')
  const tag = ROLE_TAGS[section.perm]
    ? `<span style="font-size:11px;font-weight:700;color:${C.mute};background:rgba(15,23,42,.05);padding:2px 7px;border-radius:5px;margin-left:8px">${esc(ROLE_TAGS[section.perm])}</span>`
    : ''
  return `<div style="padding:16px 0 6px">
    <div style="display:flex;align-items:center;gap:8px;font-size:15px;font-weight:800;color:${C.ink};letter-spacing:-.2px;margin-bottom:10px">${esc(section.title)}${tag}</div>
    <div style="display:grid;grid-template-columns:repeat(${HELP_LAYOUT.columns}, ${HELP_LAYOUT.cardWidth}px);gap:${HELP_LAYOUT.cardGap}px">${cards}</div>
  </div>`
}

/**
 * 生成帮助卡片 body（不含 <html>，调用方用 wrapHtml 包进 #container）
 */
export function buildHelpHtml({
  title = 'MiGao 命令',
  eyebrow = 'MiGao Help',
  sections = [],
  viewer = {},
  subtitle,
  footer = '出图失败会回落文字版',
  dataAttr = 'bot.message.help',
}) {
  const viewerText = subtitle ?? `前缀 # 或 / 均可 · 当前视角：${roleLabel(viewer)}`
  const rightText = viewer?.isMaster ? '仅显示你有权限使用的分组' : '主人指令已隐藏'
  return `<main data-xmg-template="${esc(dataAttr)}" style="width:${HELP_LAYOUT.width}px;margin:0;padding:${HELP_LAYOUT.outerGap}px;box-sizing:border-box;background:linear-gradient(160deg,#FAFBFC 0%,#F1F5F9 55%,#EEF2FF 100%);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;color:${C.ink}">
    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:10px;padding:4px 0 10px">
      <div>
        <div style="display:flex;align-items:center;gap:7px;font-size:11px;font-weight:800;color:${C.accent};letter-spacing:1.1px;text-transform:uppercase"><div style="width:7px;height:7px;border-radius:50%;background:${C.accent}"></div>${esc(eyebrow)}</div>
        <div style="font-size:30px;font-weight:800;letter-spacing:-.5px;margin-top:6px">${esc(title)}</div>
        <div style="font-size:13px;color:${C.mute};margin-top:6px">${esc(viewerText)}</div>
      </div>
      <div style="font-size:11px;color:${C.faint};text-align:right;line-height:1.6">${esc(rightText)}<br>发送 #帮助 可随时查看</div>
    </div>
    <div style="border-top:1px solid ${C.stroke}"></div>
    ${sections.map(sectionBlock).join('')}
    <div style="padding:12px 0 4px;border-top:1px solid ${C.stroke};font-size:12px;color:${C.faint};line-height:1.6">${esc(footer)}</div>
  </main>`
}

export function buildHelpText({ title = 'MiGao 命令', sections = [], viewer = {}, footer = '' }) {
  const lines = [`${title} · 当前视角：${roleLabel(viewer)}`]
  for (const section of sections) {
    lines.push('', `【${section.title}】`)
    for (const row of section.rows) {
      lines.push(`  ${row.command}${row.args ? ` ${row.args}` : ''}${row.desc ? ` — ${row.desc}` : ''}`)
    }
  }
  if (footer) lines.push('', footer)
  return lines.join('\n')
}
