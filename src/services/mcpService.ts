// MCP 服务层：mcp_* 命令的唯一 invoke 入口（tauri-bridge spec §2 边界）。
// isTauri() 双通道：Tauri 走 Rust（~/.lightr-vibe/lightr-vibe/mcp.json），浏览器 dev 走内存 mock。
// 组件 / store 永远不直接 invoke；参数一律 camelCase，与 Rust serde 对齐。
import { invoke } from '@tauri-apps/api/core'
import type { EngineWire } from '../types/engine'
import type { McpServerInput, McpServerView } from '../types/mcp'
import { isTauri } from '../utils/isTauri'
import {
  mockAssign,
  mockCreate,
  mockDelete,
  mockList,
  mockSetEnabled,
  mockUpdate,
} from './mcpMock'

export const mcpService = {
  /** 列出全部 MCP */
  async list(): Promise<McpServerView[]> {
    if (!isTauri()) return mockList()
    return invoke<McpServerView[]>('mcp_list')
  },

  /** 新建 MCP（enabled / agents / id 由后端生成） */
  async create(server: McpServerInput): Promise<McpServerView> {
    if (!isTauri()) return mockCreate(server)
    return invoke<McpServerView>('mcp_create', { server })
  },

  /** 整体替换 MCP 配置（不含 id / 时间戳） */
  async update(id: string, server: McpServerInput): Promise<McpServerView> {
    if (!isTauri()) return mockUpdate(id, server)
    return invoke<McpServerView>('mcp_update', { id, server })
  },

  /** 删除 MCP；新会话不再注入 */
  async remove(id: string): Promise<void> {
    if (!isTauri()) {
      mockDelete(id)
      return
    }
    await invoke('mcp_delete', { id })
  },

  /** 启用 / 停用 MCP */
  async setEnabled(id: string, enabled: boolean): Promise<McpServerView> {
    if (!isTauri()) return mockSetEnabled(id, enabled)
    return invoke<McpServerView>('mcp_set_enabled', { id, enabled })
  },

  /** 更新分配的引擎集合 */
  async assign(id: string, agents: EngineWire[]): Promise<McpServerView> {
    if (!isTauri()) return mockAssign(id, agents)
    return invoke<McpServerView>('mcp_assign', { id, agents })
  },
}
