// MCP 域模型：与 Rust `src-tauri/src/mcp.rs` 的 camelCase 契约逐字段对齐。
// why 集中在 types/：type-safety.md 要求域类型集中声明，禁止 TS enum。
import type { EngineWire } from './engine'

/** 传输类型（字符串字面量联合，禁止 TS enum）。 */
export type McpTransport = 'stdio' | 'http' | 'sse'

/** 名称/值行结构（env / headers 共用，便于界面编辑与 ACP 映射）。 */
export interface McpKeyValue {
  name: string
  value: string
}

/** `mcp_*` 命令下发的 MCP 记录（Rust `McpServerView`）。 */
export interface McpServerView {
  id: string
  name: string
  type: McpTransport
  /** stdio 的启动命令；http / sse 为 null */
  command: string | null
  /** stdio 的启动参数；http / sse 为空数组 */
  args: string[]
  /** stdio 的环境变量；http / sse 为空数组 */
  env: McpKeyValue[]
  /** http / sse 的服务地址；stdio 为 null */
  url: string | null
  /** http / sse 的请求头；stdio 为空数组 */
  headers: McpKeyValue[]
  enabled: boolean
  /** 已分配的引擎 wire 集合 */
  agents: EngineWire[]
  createdAt: number
  updatedAt: number
}

/**
 * 新建 / 更新 MCP 的输入（`mcp_create` / `mcp_update` 的 `server` 字段）。
 * 整体替换语义：id / 时间戳 / enabled / agents 由后端维护，不在此形状内。
 * stdio 省略 `url`，http / sse 省略 `command`。
 */
export interface McpServerInput {
  name: string
  type: McpTransport
  command?: string
  args: string[]
  env: McpKeyValue[]
  url?: string
  headers: McpKeyValue[]
}

const ERROR_MESSAGES: Record<string, string> = {
  'invalid-name': '名称不合法',
  'invalid-transport': '传输类型不合法',
  'invalid-command': '缺少启动命令',
  'invalid-url': '服务地址不合法',
  'invalid-entry': '环境变量或请求头不完整',
  'not-found': 'MCP 不存在',
  'unsupported-engine': '该 Agent 不支持 MCP',
}

/**
 * MCP 接口错误 → 中文可读信息。
 * Rust 错误为「前缀: 中文说明」，这里剥掉机器前缀；未知形态原样返回。
 */
export function mcpErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err)
  const text = raw.trim()
  if (!text) return '操作失败，请重试'
  const lower = text.toLowerCase()
  for (const [prefix, fallback] of Object.entries(ERROR_MESSAGES)) {
    if (lower === prefix) return fallback
    if (lower.startsWith(`${prefix}:`)) {
      const rest = text.slice(prefix.length + 1).trim()
      return rest || fallback
    }
  }
  return text
}
