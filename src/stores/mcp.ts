// MCP 管理 store：列表 / 增删改 / 启停 / 分配 / 复制（design §7.3）。
// 约定：不做乐观更新，一律等 service 成功后替换本地数据；失败抛中文 Error。
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { EngineWire } from '../types/engine'
import type { McpServerInput, McpServerView } from '../types/mcp'
import { mcpErrorMessage } from '../types/mcp'
import { mcpService } from '../services/mcpService'

/** 从视图还原出「整体替换」输入（stdio 省略 url，http / sse 省略 command）。 */
function toInput(server: McpServerView): McpServerInput {
  if (server.type === 'stdio') {
    return {
      name: server.name,
      type: 'stdio',
      command: server.command ?? '',
      args: [...server.args],
      env: server.env.map((row) => ({ ...row })),
      headers: [],
    }
  }
  return {
    name: server.name,
    type: server.type,
    url: server.url ?? '',
    headers: server.headers.map((row) => ({ ...row })),
    args: [],
    env: [],
  }
}

export const useMcpStore = defineStore('mcp', () => {
  // state
  const servers = ref<McpServerView[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  /** 已成功拉取过一次（避免重复进入页面时反复读盘） */
  const loaded = ref(false)

  // getters
  const count = computed(() => servers.value.length)

  /** 单条 MCP（供对话框等按 id 取最新副本） */
  function get(id: string | null | undefined): McpServerView | null {
    return id ? (servers.value.find((server) => server.id === id) ?? null) : null
  }

  function upsert(next: McpServerView) {
    const index = servers.value.findIndex((server) => server.id === next.id)
    if (index >= 0) servers.value.splice(index, 1, next)
    else servers.value.push(next)
  }

  /** 统一错误出口：写入 error 并抛出中文 Error */
  function fail(err: unknown): Error {
    const text = mcpErrorMessage(err)
    error.value = text
    return new Error(text)
  }

  /** 加载 MCP 列表；loaded 后默认跳过，force 强制刷新 */
  async function load(force = false): Promise<void> {
    if (loading.value) return
    if (loaded.value && !force) return
    loading.value = true
    error.value = null
    try {
      servers.value = await mcpService.list()
      loaded.value = true
    } catch (err) {
      throw fail(err)
    } finally {
      loading.value = false
    }
  }

  /** 新建 MCP（成功后插入卡片） */
  async function create(server: McpServerInput): Promise<McpServerView> {
    error.value = null
    try {
      const next = await mcpService.create(server)
      upsert(next)
      return next
    } catch (err) {
      throw fail(err)
    }
  }

  /** 编辑 MCP（整体替换） */
  async function update(id: string, server: McpServerInput): Promise<McpServerView> {
    error.value = null
    try {
      const next = await mcpService.update(id, server)
      upsert(next)
      return next
    } catch (err) {
      throw fail(err)
    }
  }

  /** 删除 MCP */
  async function remove(id: string): Promise<void> {
    error.value = null
    try {
      await mcpService.remove(id)
      servers.value = servers.value.filter((server) => server.id !== id)
    } catch (err) {
      throw fail(err)
    }
  }

  /** 启用 / 停用 */
  async function setEnabled(id: string, enabled: boolean): Promise<McpServerView> {
    error.value = null
    try {
      const next = await mcpService.setEnabled(id, enabled)
      upsert(next)
      return next
    } catch (err) {
      throw fail(err)
    }
  }

  /** 更新分配的引擎集合 */
  async function assign(id: string, agents: EngineWire[]): Promise<McpServerView> {
    error.value = null
    try {
      const next = await mcpService.assign(id, agents)
      upsert(next)
      return next
    } catch (err) {
      throw fail(err)
    }
  }

  /** 生成不与现有名称冲突的副本名：`<name>-copy`、`<name>-copy-2` … */
  function uniqueCopyName(name: string): string {
    const used = new Set(servers.value.map((server) => server.name.trim().toLowerCase()))
    const base = `${name}-copy`
    if (!used.has(base.toLowerCase())) return base
    let index = 2
    while (used.has(`${base}-${index}`.toLowerCase())) index += 1
    return `${base}-${index}`
  }

  /** 复制一条 MCP（配置整体复制，副本默认启用，分配不复制） */
  async function copy(id: string): Promise<McpServerView> {
    const source = get(id)
    if (!source) throw fail(new Error('not-found: MCP 不存在'))
    error.value = null
    try {
      const input = { ...toInput(source), name: uniqueCopyName(source.name) }
      let next = await mcpService.create(input)
      if (!next.enabled) next = await mcpService.setEnabled(next.id, true)
      upsert(next)
      return next
    } catch (err) {
      throw fail(err)
    }
  }

  return {
    servers,
    loading,
    error,
    loaded,
    count,
    get,
    load,
    create,
    update,
    remove,
    setEnabled,
    assign,
    copy,
  }
})
