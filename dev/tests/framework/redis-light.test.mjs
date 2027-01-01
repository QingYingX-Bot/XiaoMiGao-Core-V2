import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { LightRedis } from '../../../lib/core/redis-light.js'

function parseCommands(buffer) {
  const commands = []
  let offset = 0
  while (offset < buffer.length) {
    if (buffer[offset] !== 42) break
    let lineEnd = buffer.indexOf('\r\n', offset)
    if (lineEnd < 0) break
    const count = Number(buffer.subarray(offset + 1, lineEnd).toString())
    let cursor = lineEnd + 2
    const args = []
    let complete = true
    for (let i = 0; i < count; i++) {
      if (buffer[cursor] !== 36) { complete = false; break }
      lineEnd = buffer.indexOf('\r\n', cursor)
      if (lineEnd < 0) { complete = false; break }
      const length = Number(buffer.subarray(cursor + 1, lineEnd).toString())
      const start = lineEnd + 2
      if (buffer.length < start + length + 2) { complete = false; break }
      args.push(buffer.subarray(start, start + length).toString())
      cursor = start + length + 2
    }
    if (!complete) break
    commands.push(args)
    offset = cursor
  }
  return { commands, rest: buffer.subarray(offset) }
}

const replyBulk = value => value == null ? '$-1\r\n' : `$${Buffer.byteLength(value)}\r\n${value}\r\n`
const reply = value => {
  if (value == null) return '$-1\r\n'
  if (typeof value === 'number') return `:${value}\r\n`
  if (typeof value === 'string') return `+${value}\r\n`
  return replyBulk(String(value))
}

test('light redis RESP client supports auth/select/cache commands and quit', async t => {
  const data = new Map()
  const seen = []
  const server = net.createServer(socket => {
    let buffer = Buffer.alloc(0)
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk])
      const parsed = parseCommands(buffer)
      buffer = parsed.rest
      for (const args of parsed.commands) {
        seen.push(args)
        const [cmd, ...rest] = args
        const name = cmd.toUpperCase()
        if (name === 'AUTH' || name === 'SELECT') socket.write('+OK\r\n')
        else if (name === 'PING') socket.write('+PONG\r\n')
        else if (name === 'SET') {
          const [key, value] = rest
          const nx = rest.includes('NX')
          if (nx && data.has(key)) socket.write('$-1\r\n')
          else { data.set(key, value); socket.write('+OK\r\n') }
        } else if (name === 'GET') {
          socket.write(replyBulk(data.get(rest[0]) ?? null))
        } else if (name === 'GETDEL') {
          const value = data.get(rest[0]) ?? null
          data.delete(rest[0])
          socket.write(replyBulk(value))
        } else if (name === 'DEL') {
          let n = 0
          for (const key of rest) if (data.delete(key)) n++
          socket.write(reply(n))
        } else if (name === 'TTL') socket.write(':60\r\n')
        else if (name === 'QUIT') { socket.write('+OK\r\n'); socket.end() }
        else socket.write(`-ERR unknown command ${cmd}\r\n`)
      }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const client = new LightRedis({ host: '127.0.0.1', port, password: 'secret', database: 3 })
  t.after(async () => {
    await client.disconnect()
    await new Promise(resolve => server.close(resolve))
  })
  await client.connect()
  assert.equal(client.isReady, true)
  assert.equal(await client.ping(), 'PONG')
  assert.equal(await client.set('a', '1', { EX: 10 }), 'OK')
  assert.equal(await client.set('a', '2', { NX: true, EX: 10 }), null)
  assert.equal(await client.get('a'), '1')
  assert.equal(await client.getDel('a'), '1')
  assert.equal(await client.get('a'), null)
  assert.equal(await client.ttl('k'), 60)
  assert.equal(await client.quit(), 'OK')
  assert.equal(client.isReady, false)
  assert.deepEqual(seen.slice(0, 3), [['AUTH', 'secret'], ['SELECT', '3'], ['PING']])
})

test('light redis client rejects commands when disconnected and reports error replies', async t => {
  const server = net.createServer(socket => {
    socket.on('data', () => socket.write('-ERR custom failure\r\n'))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const client = new LightRedis({ host: '127.0.0.1', port })
  t.after(async () => {
    await client.disconnect()
    await new Promise(resolve => server.close(resolve))
  })
  await assert.rejects(client.get('x'), /not connected/)
  await client.connect()
  await assert.rejects(client.get('x'), /custom failure/)
})
