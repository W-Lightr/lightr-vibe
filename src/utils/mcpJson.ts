// MCP 配置导出：把一条注册表记录转换成通用的 `mcpServers` JSON 形状，
// 便于粘贴到 Claude Desktop / Cursor 等其他客户端。
// 只做纯转换，不读文件、不碰剪贴板；调用方负责复制与提示。
import type { McpKeyValue, McpServerView } from '../types/mcp'

/** `[{ name, value }]` → `{ name: value }`，跳过空名称行 */
function toRecord(rows: McpKeyValue[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const row of rows) {
    const key = row.name.trim()
    if (key) out[key] = row.value
  }
  return out
}

/**
 * 生成单条 MCP 的 JSON 文本（2 空格缩进）。
 *
 * 形状遵循通用约定：
 * - stdio：`{ command, args?, env? }`（stdio 通常不写 type，兼容性最好）
 * - http / sse：`{ type, url, headers? }`
 *
 * 注意：env / headers 里可能含凭据 —— 这是用户主动复制配置的预期行为，
 * 界面默认仍掩码展示。
 */
export function mcpServerJson(server: McpServerView): string {
  const entry: Record<string, unknown> = {}

  if (server.type === 'stdio') {
    entry.command = server.command ?? ''
    if (server.args.length > 0) entry.args = server.args
    const env = toRecord(server.env)
    if (Object.keys(env).length > 0) entry.env = env
  } else {
    entry.type = server.type
    entry.url = server.url ?? ''
    const headers = toRecord(server.headers)
    if (Object.keys(headers).length > 0) entry.headers = headers
  }

  return JSON.stringify({ mcpServers: { [server.name]: entry } }, null, 2)
}
