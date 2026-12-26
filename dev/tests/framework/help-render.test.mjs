import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SYSTEM_HELP_SECTIONS,
  WATER_HELP_SECTIONS,
  visibleHelpSections,
  buildHelpHtml,
  buildHelpText,
  HELP_LAYOUT,
} from '../../../plugins/system/help-data.mjs'
import { lintTemplateHtml } from '../../../plugins/system/message-stats/classic/templates.mjs'

const member = { isMaster: false, isOwner: false, isAdmin: false }
const master = { isMaster: true, isOwner: false, isAdmin: false }

function commandsOf(sections) {
  return sections.flatMap((section) => section.rows.map((row) => row.command))
}

test('standalone rankings remain visible in both help views for every role', () => {
  for (const sections of [SYSTEM_HELP_SECTIONS, WATER_HELP_SECTIONS]) {
    for (const viewer of [member, master]) {
      const visible = visibleHelpSections(sections, viewer)
      const commands = commandsOf(visible)
      for (const command of ['#水群榜', '#水群日榜', '#水群周榜', '#水群月榜', '#水群年榜', '#水群总榜', '#昨日水群榜', '#上月水群榜']) {
        assert.equal(commands.filter(c => c === command).length, 1)
        assert.ok(buildHelpHtml({ sections: visible, viewer }).includes(command))
      }
      assert.ok(!commands.includes('#水群统计 榜'))
    }
  }
})

test('help cards filter master sections for members and keep fixed layout', () => {
  const memberSections = visibleHelpSections(SYSTEM_HELP_SECTIONS, member)
  const masterSections = visibleHelpSections(SYSTEM_HELP_SECTIONS, master)
  const memberCommands = commandsOf(memberSections)
  const masterCommands = commandsOf(masterSections)

  assert.ok(memberCommands.includes('#帮助'))
  assert.ok(memberCommands.includes('#水群统计'))
  assert.ok(!memberCommands.includes('#状态'))
  assert.ok(!memberCommands.includes('#状态pro'))
  assert.ok(!memberCommands.includes('#插件列表'))
  assert.ok(!memberCommands.includes('#水群可见性'))
  assert.ok(!memberCommands.includes('#统计'))

  assert.ok(!memberCommands.includes('#机器人统计'))
  assert.ok(masterCommands.includes('#机器人统计'))
  assert.ok(masterCommands.includes('#状态'))
  assert.ok(masterCommands.includes('#状态pro'))
  assert.ok(masterCommands.includes('#插件列表'))
  assert.ok(!masterCommands.includes('#水群可见性'))
  for (const sections of [masterSections, memberSections]) {
    const stats = sections.find(section => section.title === '消息与命令')
    assert.deepEqual(commandsOf([stats]), ['#水群统计', '#水群查询', '#命令统计', '#水群机器人'])
    assert.doesNotMatch(buildHelpText({ sections }), /#消息统计|#我的统计|#我的命令统计|#群命令统计|#水群总统计/)
  }
  assert.ok(!masterCommands.includes('#统计'))

  assert.equal(HELP_LAYOUT.width, 740)
  assert.equal(HELP_LAYOUT.width, HELP_LAYOUT.columns * HELP_LAYOUT.cardWidth + HELP_LAYOUT.outerGap * 2 + HELP_LAYOUT.cardGap * (HELP_LAYOUT.columns - 1))

  const html = buildHelpHtml({ sections: masterSections, viewer: master })
  assert.match(html, /width:740px/)
  assert.match(html, /grid-template-columns:repeat\(2, 340px\)/)
  assert.doesNotThrow(() => lintTemplateHtml(html))
})

test('water help lists full commands and keeps management master-only', () => {
  const memberCommands = commandsOf(visibleHelpSections(WATER_HELP_SECTIONS, member))
  const masterCommands = commandsOf(visibleHelpSections(WATER_HELP_SECTIONS, master))

  for (const command of ['#水群周榜', '#水群机器人', '#命令统计', '#水群查询']) {
    assert.ok(memberCommands.includes(command), `member should see ${command}`)
  }
  assert.ok(!memberCommands.includes('#水群可见性'))
  assert.ok(!memberCommands.includes('#水群校验'))

  for (const command of ['#水群可见性', '#水群刷新昵称', '#水群清理缓存', '#水群校验', '#水群重算', '#水群重解析', '#水群备份', '#水群健康']) {
    assert.ok(masterCommands.includes(command), `master should see ${command}`)
  }

  const text = buildHelpText({
    title: 'MiGao 水群命令',
    sections: visibleHelpSections(WATER_HELP_SECTIONS, member),
    viewer: member,
  })
  assert.match(text, /#水群周榜/)
  assert.ok(!text.includes('#水群可见性'))
})
