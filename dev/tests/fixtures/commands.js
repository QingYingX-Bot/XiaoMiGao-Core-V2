import { definePlugin, command } from 'migao'
export default definePlugin({
  name: 'command-fixture',
  apps: [
    command(/^#(米糕|MiGao|migao)你好$/, e => e.reply('MiGao')),
    command(/^#米糕性能$/, e => e.reply('metrics'), {permission:'master'})
  ]
})
