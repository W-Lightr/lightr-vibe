// Run after cargo build --bin lightr-launch. The child must never keep the tool's pipes open.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const suffix = process.platform === 'win32' ? '.exe' : ''
const launcher = process.argv[2] || fileURLToPath(new URL('../src-tauri/target/debug/lightr-launch' + suffix, import.meta.url))
const logs = mkdtempSync(join(tmpdir(), 'lightr launch '))
function run(...args) {
  const result = spawnSync(launcher, args, {
    encoding: 'utf8', timeout: 5000, windowsHide: true,
    env: { ...process.env, LIGHTR_LAUNCH_LOGS: logs },
  })
  assert.ifError(result.error)
  return result
}

let pid
try {
  assert.notEqual(run('lightr-missing-executable-test').status, 0)
  const failed = run(process.execPath, '-e', 'console.error("failed");process.exit(17)')
  assert.equal(failed.status, 1)
  assert.match(failed.stdout, /exited .*17/)
  assert.match(readFileSync(failed.stdout.trim().split(' log=')[1], 'utf8'), /failed/)

  const result = run(process.execPath, '-e',
    'console.log(process.pid); console.error("started"); setTimeout(() => console.log("ready"), 1400); setTimeout(() => {}, 10000)')
  assert.equal(result.status, 0, result.stderr)
  const match = /^running pid=(\d+) log=(.+)$/.exec(result.stdout.trim())
  assert.ok(match, result.stdout)
  pid = Number(match[1])
  process.kill(pid, 0)
  const log = readFileSync(match[2], 'utf8')
  assert.ok(log.includes(String(pid)))
  assert.match(log, /started/)
  await delay(1000)
  assert.match(readFileSync(match[2], 'utf8'), /ready/)
  console.log('Background launch, stream isolation and startup failures passed')
} finally {
  if (pid) process.kill(pid)
  rmSync(logs, { recursive: true, force: true, maxRetries: 5 })
}
