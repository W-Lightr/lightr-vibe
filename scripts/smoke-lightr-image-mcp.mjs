// Run with node scripts/smoke-lightr-image-mcp.mjs [debug|release] after cargo build.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const profile = process.argv[2] === 'release' ? 'release' : 'debug'
const suffix = process.platform === 'win32' ? '.exe' : ''
const binary = fileURLToPath(new URL('../src-tauri/target/' + profile + '/lightr-image-mcp' + suffix, import.meta.url))
let calls = 0
const bridge = createServer((socket) => {
  const reader = createInterface({ input: socket })
  reader.once('line', (line) => {
    const request = JSON.parse(line)
    assert.equal(request.token, 'test')
    assert.equal(request.connId, 'chat')
    calls++
    if (request.kind === 'image_generate') {
      assert.equal(request.arguments.prompt, '雪后的森林')
      socket.end(JSON.stringify({ ok: true, result: { structuredContent: { taskId: 'example' } } }) + '\n')
    } else {
      assert.equal(request.kind, 'image_status')
      assert.equal(request.arguments.taskId, 'example')
      socket.end(JSON.stringify({ ok: false, error: 'unauthorized' }) + '\n')
    }
  })
})
bridge.listen(0, '127.0.0.1')
await once(bridge, 'listening')
const child = spawn(binary, [
  '--socket', '127.0.0.1:' + bridge.address().port, '--token', 'test', '--conn-id', 'chat',
], { windowsHide: true })
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
let id = 0
async function rpc(method, params = {}) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
  const reply = JSON.parse((await lines.next()).value)
  assert.equal(reply.id, id)
  return reply
}
const timer = setTimeout(() => child.kill(), 10000)
try {
  assert.equal((await rpc('initialize')).result.serverInfo.name, 'lightr-image')
  const tools = (await rpc('tools/list')).result.tools
  assert.deepEqual(tools.map((tool) => tool.name), ['image_generate', 'image_status'])
  const sizeSchema = tools[0].inputSchema.properties.size
  assert.match(sizeSchema.pattern, /\|2K\|4K\|/)
  assert.match(sizeSchema.description, /24 MP/)
  assert.equal((await rpc('tools/call', { name: 'other', arguments: {} })).error.code, -32602)
  const task = await rpc('tools/call', { name: 'image_generate', arguments: { prompt: '雪后的森林' } })
  assert.equal(task.result.structuredContent.taskId, 'example')
  const status = await rpc('tools/call', { name: 'image_status', arguments: { taskId: 'example' } })
  assert.equal(status.result.isError, true)
  assert.equal(calls, 2)
  console.log('lightr-image-mcp OK')
} finally {
  clearTimeout(timer)
  child.stdin.end()
  bridge.close()
}
