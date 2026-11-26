// MCP 浏览器 mock：与真实 Rust 契约字段一致的内存实现（design §7.2 / R10）。
// 页面在非 Tauri 环境下走这里，保证列表、新建、编辑、复制、启停、分配都可演示。
import type { EngineWire } from '../types/engine'
import { BUILTIN_ENGINE_WIRES } from '../types/engine'
import type { McpKeyValue, McpServerInput, McpServerView, McpTransport } from '../types/mcp'

const DAY_MS = 86_400_000

const VALID_TRANSPORTS: McpTransport[] = ['stdio', 'http', 'sse']

/** 种子数据已占用 id 1–3，后续从 4 开始避免冲突。 */
let seq = 3

function newId(): string {
  seq += 1
  return `mcp-${seq.toString(16).padStart(8, '0')}`
}

/** 与 Rust 校验对齐：名称非空、唯一、不允许保留前缀。 */
function normalizeName(name: string, excludeId?: string): string {
  const display = name.trim()
  if (!display) throw new Error('invalid-name: MCP 名称不能为空')
  const lower = display.toLowerCase()
  if (lower.startsWith('lightr-')) {
    throw new Error('invalid-name: 名称不能使用 lightr- 前缀（保留给内置 MCP）')
  }
  if (
    servers.some(
      (item) => item.id !== excludeId && item.name.trim().toLowerCase() === lower,
    )
  ) {
    throw new Error(`invalid-name: 已存在同名 MCP「${display}」`)
  }
  return display
}

/** 过滤全空行；名称缺失视为非法条目（与 Rust `invalid-entry` 对齐）。 */
function normalizeEntries(rows: McpKeyValue[], label: string): McpKeyValue[] {
  const out: McpKeyValue[] = []
  for (const row of rows) {
    const name = row.name.trim()
    const value = row.value.trim()
    if (!name && !value) continue
    if (!name) throw new Error(`invalid-entry: ${label}名称不能为空`)
    out.push({ name, value })
  }
  return out
}

function normalizeAgents(agents: EngineWire[]): EngineWire[] {
  const out: EngineWire[] = []
  for (const wire of agents) {
    if (BUILTIN_ENGINE_WIRES.includes(wire) && !out.includes(wire)) out.push(wire)
  }
  return out
}

/** 校验并把输入规整为完整持久化形状（不含 id / 时间戳 / enabled / agents）。 */
function normalizeInput(
  input: McpServerInput,
  excludeId?: string,
): Pick<
  McpServerView,
  'name' | 'type' | 'command' | 'args' | 'env' | 'url' | 'headers'
> {
  const name = normalizeName(input.name, excludeId)
  if (!VALID_TRANSPORTS.includes(input.type)) {
    throw new Error('invalid-transport: 传输类型必须是 stdio、http 或 sse')
  }

  if (input.type === 'stdio') {
    const command = (input.command ?? '').trim()
    if (!command) throw new Error('invalid-command: stdio 类型必须填写启动命令')
    return {
      name,
      type: 'stdio',
      command,
      args: input.args.map((arg) => arg.trim()).filter(Boolean),
      env: normalizeEntries(input.env, '环境变量'),
      url: null,
      headers: [],
    }
  }

  const url = (input.url ?? '').trim()
  if (!url) throw new Error('invalid-url: 请填写服务地址')
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('invalid-url: 服务地址必须以 http:// 或 https:// 开头')
  }
  return {
    name,
    type: input.type,
    command: null,
    args: [],
    env: [],
    url,
    headers: normalizeEntries(input.headers, '请求头'),
  }
}

function toView(server: McpServerView): McpServerView {
  return {
    ...server,
    args: [...server.args],
    env: server.env.map((row) => ({ ...row })),
    headers: server.headers.map((row) => ({ ...row })),
    agents: [...server.agents],
  }
}

function findServer(id: string): McpServerView {
  const server = servers.find((item) => item.id === id)
  if (!server) throw new Error('not-found: MCP 不存在')
  return server
}

// ---------- 内存数据（3 条：http / stdio / 停用的 sse） ----------

const servers: McpServerView[] = [
  {
    id: 'mcp-00000001',
    name: 'context7',
    type: 'http',
    command: null,
    args: [],
    env: [],
    url: 'https://mcp.context7.com/mcp',
    headers: [{ name: 'Authorization', value: 'Bearer mock-context7-token' }],
    enabled: true,
    agents: ['claude_code', 'codex'],
    createdAt: Date.now() - 18 * DAY_MS,
    updatedAt: Date.now() - 2 * DAY_MS,
  },
  {
    id: 'mcp-00000002',
    name: 'fetch',
    type: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    env: [],
    url: null,
    headers: [],
    enabled: true,
    agents: ['lightr_agent', 'open_code'],
    createdAt: Date.now() - 30 * DAY_MS,
    updatedAt: Date.now() - 5 * DAY_MS,
  },
  {
    id: 'mcp-00000003',
    name: 'team-events',
    type: 'sse',
    command: null,
    args: [],
    env: [],
    url: 'https://mcp.example.com/sse',
    headers: [{ name: 'Authorization', value: 'Bearer mock-events-token' }],
    enabled: false,
    agents: ['claude_code'],
    createdAt: Date.now() - 60 * DAY_MS,
    updatedAt: Date.now() - 40 * DAY_MS,
  },
]

// ---------- 对外 mock API ----------

export function mockList(): McpServerView[] {
  return servers.map(toView)
}

export function mockCreate(input: McpServerInput): McpServerView {
  const normalized = normalizeInput(input)
  const now = Date.now()
  const server: McpServerView = {
    ...normalized,
    id: newId(),
    enabled: true,
    agents: [],
    createdAt: now,
    updatedAt: now,
  }
  servers.push(server)
  return toView(server)
}

/** 整体替换：保留 id / createdAt / enabled / agents，其余按输入覆盖。 */
export function mockUpdate(id: string, input: McpServerInput): McpServerView {
  const server = findServer(id)
  const normalized = normalizeInput(input, id)
  Object.assign(server, normalized)
  server.updatedAt = Date.now()
  return toView(server)
}

export function mockDelete(id: string): void {
  const index = servers.findIndex((item) => item.id === id)
  if (index < 0) throw new Error('not-found: MCP 不存在')
  servers.splice(index, 1)
}

export function mockSetEnabled(id: string, enabled: boolean): McpServerView {
  const server = findServer(id)
  server.enabled = enabled
  server.updatedAt = Date.now()
  return toView(server)
}

export function mockAssign(id: string, agents: EngineWire[]): McpServerView {
  const server = findServer(id)
  server.agents = normalizeAgents(agents)
  server.updatedAt = Date.now()
  return toView(server)
}
