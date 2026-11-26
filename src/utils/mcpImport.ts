// MCP JSON 导入的纯解析模块（无 IO、无 store 依赖，供导入对话框调用）。
// 支持的四种输入形态：
// a) Claude Desktop / Cursor 风格：{ "mcpServers": { "名字": { "command": ..., "args": [...] } } }
// b) 本应用导出风格：{ "version": 1, "servers": [ { name, type?, command?, args?, env?, url?, headers? } ] }
// c) 顶层数组：[ { name, command, ... } ]
// d) 单个 server 对象（含 name 或 command 或 url）
// 解析结果只做归一化与去重；`lightr-` 前缀交给后端 `invalid-name` 拒绝，这里不拦截。

import type { McpKeyValue, McpServerInput, McpTransport } from '../types/mcp'

const TRANSPORTS: McpTransport[] = ['stdio', 'http', 'sse']

/** 导入解析结果：可直接用于 mcpService.create 的输入 + 中文错误明细。 */
export interface McpImportResult {
  servers: McpServerInput[]
  errors: string[]
}

interface RawEntry {
  raw: unknown
  /** mcpServers 映射的键：条目缺 name 时用它补 */
  fallbackName: string
  /** 错误信息里的条目定位（名称 / 序号） */
  label: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** 字符串化一个标量值；对象/数组按 JSON 文本保留 */
function toText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

/** env / headers：兼容对象 `{K:V}` 与数组 `[{name,value}]`，丢弃空名称 */
function toKeyValues(value: unknown): McpKeyValue[] {
  if (Array.isArray(value)) {
    const rows: McpKeyValue[] = []
    for (const item of value) {
      const row = asRecord(item)
      if (!row) continue
      const name = toText(row.name).trim()
      if (!name) continue
      rows.push({ name, value: toText(row.value) })
    }
    return rows
  }
  const record = asRecord(value)
  if (!record) return []
  return Object.entries(record)
    .map(([name, item]) => ({ name: name.trim(), value: toText(item) }))
    .filter((row) => row.name !== '')
}

/** args：数组逐项转字符串并去掉空项 */
function toArgs(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map(toText).filter((arg) => arg.trim() !== '')
}

interface NormalizedEntry {
  input: McpServerInput | null
  error: string | null
}

/** 单条目归一化：补名称、推断传输类型、统一 args/env/headers 形状。 */
function normalizeEntry(entry: RawEntry): NormalizedEntry {
  const record = asRecord(entry.raw)
  if (!record) return { input: null, error: `${entry.label}：不是 JSON 对象，已跳过` }

  const name = (toText(record.name).trim() || entry.fallbackName.trim()).trim()
  if (!name) return { input: null, error: `${entry.label}：缺少名称，已跳过` }

  const command = toText(record.command).trim()
  const url = toText(record.url).trim()
  if (!command && !url) {
    return { input: null, error: `「${name}」：缺少 command 或 url，已跳过` }
  }

  const typeText = toText(record.type).trim().toLowerCase()
  const type: McpTransport = TRANSPORTS.includes(typeText as McpTransport)
    ? (typeText as McpTransport)
    : url
      ? 'http'
      : 'stdio'

  const args = toArgs(record.args)
  const env = toKeyValues(record.env)
  const headers = toKeyValues(record.headers)

  if (type === 'stdio') {
    if (!command) return { input: null, error: `「${name}」：stdio 类型缺少 command，已跳过` }
    return {
      input: { name, type, command, args, env, headers: [] },
      error: null,
    }
  }

  if (!url) return { input: null, error: `「${name}」：${type} 类型缺少 url，已跳过` }
  return {
    input: { name, type, url, headers, args: [], env: [] },
    error: null,
  }
}

/** 从四种顶层形状中提取待归一化条目；形状不受支持时返回中文错误。 */
function extractEntries(parsed: unknown): { entries: RawEntry[] } | { error: string } {
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) return { error: '顶层数组为空，未找到可导入的 MCP 条目' }
    return {
      entries: parsed.map((raw, index) => ({
        raw,
        fallbackName: '',
        label: `第 ${index + 1} 条`,
      })),
    }
  }

  const root = asRecord(parsed)
  if (!root) return { error: '不支持的 JSON 结构：顶层必须是对象或数组' }

  if ('mcpServers' in root) {
    const map = asRecord(root.mcpServers)
    if (!map) return { error: 'mcpServers 必须是「名称 → 配置」的对象映射' }
    const keys = Object.keys(map)
    if (keys.length === 0) return { error: 'mcpServers 为空，未找到可导入的 MCP 条目' }
    return {
      entries: keys.map((key) => ({
        raw: map[key],
        fallbackName: key,
        label: `「${key}」`,
      })),
    }
  }

  if ('servers' in root) {
    if (!Array.isArray(root.servers)) return { error: 'servers 必须是数组' }
    if (root.servers.length === 0) return { error: 'servers 为空，未找到可导入的 MCP 条目' }
    return {
      entries: root.servers.map((raw, index) => ({
        raw,
        fallbackName: '',
        label: `第 ${index + 1} 条`,
      })),
    }
  }

  if ('name' in root || 'command' in root || 'url' in root) {
    return { entries: [{ raw: root, fallbackName: '', label: '单条配置' }] }
  }

  return {
    error: '不支持的 JSON 结构：需要 mcpServers 映射、servers 数组、数组或单个 server 对象',
  }
}

/**
 * 解析 MCP JSON 文本。
 * 永远不会抛出：解析/形状/条目错误都写入 errors，servers 只返回可用条目。
 * 名称按大小写不敏感去重，保留第一条；同名已存在由后端 create 返回 invalid-name。
 */
export function parseMcpImport(text: string): McpImportResult {
  const errors: string[] = []
  const servers: McpServerInput[] = []

  const trimmed = text.trim()
  if (!trimmed) return { servers, errors: ['内容为空，请粘贴或选择 JSON 文件'] }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { servers, errors: ['JSON 解析失败，请检查格式是否正确'] }
  }

  const extracted = extractEntries(parsed)
  if ('error' in extracted) return { servers, errors: [extracted.error] }

  const seen = new Set<string>()
  for (const entry of extracted.entries) {
    const { input, error } = normalizeEntry(entry)
    if (!input) {
      if (error) errors.push(error)
      continue
    }
    const key = input.name.toLowerCase()
    if (seen.has(key)) {
      errors.push(`「${input.name}」：名称与前面的条目重复，已跳过`)
      continue
    }
    seen.add(key)
    servers.push(input)
  }

  if (servers.length === 0) errors.push('没有可导入的 MCP 条目')
  return { servers, errors }
}
