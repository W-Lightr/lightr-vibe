// 引擎服务层：acp_list_agents + 默认引擎读写的唯一入口（tauri-bridge spec §2 边界）。
// isTauri() 双通道：Tauri 走 Rust invoke，浏览器 dev 走内存 mock。
// 组件/store 不直接 invoke；默认引擎持久化到 ~/.lightr-vibe/lightr-vibe/settings.json。

import { invoke } from '@tauri-apps/api/core'
import type { AcpAgentInfo, AgentNpmStatus, EngineWire } from '../types/engine'
import { BUILTIN_ENGINE_WIRES, DEFAULT_ENGINE_WIRE, ENGINE_LABELS } from '../types/engine'
import { isTauri } from '../utils/isTauri'

/**
 * 浏览器 mock：静态引擎列表（与 Rust 注册表同序同集合）。
 * `available` 与 mockDetect 口径一致：外部引擎视为用户自装，available=false。
 */
const MOCK_AGENTS: Array<[EngineWire, string, number, boolean]> = [
  ['lightr_agent', '内置编码 Agent，无需安装', -1, true],
  ['open_code', '支持 ACP（Agent Client Protocol）的开源编码 Agent', 0, true],
  ['claude_code', 'Anthropic Claude 的 ACP 适配器（claude-agent-acp）', 1, false],
  ['codex', 'OpenAI Codex 的 ACP 适配器（codex-acp）', 2, false],
  ['gemini', 'Google 官方 Gemini CLI（原生 ACP）', 3, false],
  ['cline', 'Cline 自主编码 Agent（原生 ACP）', 4, false],
  ['cursor', 'Cursor 编码 Agent（cursor-agent acp）', 5, false],
  ['hermes', 'Nous Research 的自我改进型 Agent（原生 ACP）', 6, false],
  ['code_buddy', '腾讯云 CodeBuddy AI 编码助手（原生 ACP）', 7, false],
  ['kimi_code', 'Moonshot AI 的 CLI 编码助手（原生 ACP）', 8, false],
  ['pi', '可自我扩展的编码 Agent（pi-acp 适配器）', 9, false],
  ['grok', 'xAI 的编码 Agent 与 CLI（原生 ACP）', 10, false],
  ['open_claw', '自托管个人 AI 助手（原生 ACP；不接受会话级 MCP）', 11, false],
  ['qoder', '阿里 Qoder 编码 Agent（原生 ACP）', 12, false],
  ['deepseek', 'DeepSeek Harness（deepseek-acp 适配器）', 13, false],
  ['command_code', 'Command Code 终端编码 Agent（原生 ACP）', 14, false],
  ['zcode', 'Z.ai ZCode（zcode-acp-server 桥，需先装官方 ZCode）', 15, false],
  ['kiro', 'Amazon Kiro CLI（原生 ACP）', 16, false],
  ['trae', '字节 TRAE CLI（原生 ACP）', 17, false],
  ['minimax_code', 'MiniMax Code 终端 Agent（原生 ACP）', 18, false],
]

function mockList(): AcpAgentInfo[] {
  return MOCK_AGENTS.map(([agentType, description, sortOrder, available]) => ({
    agentType,
    name: ENGINE_LABELS[agentType],
    description,
    enabled: true,
    sortOrder,
    available,
    installedVersion:
      agentType === 'lightr_agent'
        ? '1.60.2 (mock)'
        : agentType === 'open_code'
          ? '1.18.35 (mock)'
          : null,
  }))
}

/** mock 默认引擎内存态（刷新页面重置）；新装默认内置引擎（D2） */
let mockDefaultEngineId: EngineWire = 'lightr_agent'

export const engineService = {
  async npmStatus(engineId: EngineWire): Promise<AgentNpmStatus> {
    if (!isTauri()) return { node: null, npm: null, packages: [], problem: '请在桌面端检测 Node.js 并安装或更新。' }
    return invoke('agent_npm_status', { engineId })
  },

  async install(engineId: EngineWire): Promise<AgentNpmStatus> {
    if (!isTauri()) throw new Error('仅桌面端支持安装')
    return invoke('agent_npm_install', { engineId })
  },

  async onInstalled(refresh: () => void) {
    const { listen } = await import('@tauri-apps/api/event')
    return listen('agent://installed', refresh)
  },

  /** 列出所有内置引擎（含可用性） */
  async list(): Promise<AcpAgentInfo[]> {
    if (!isTauri()) return mockList()
    return invoke<AcpAgentInfo[]>('acp_list_agents')
  },

  /** 读取默认引擎 wire 值 */
  async defaultGet(): Promise<EngineWire> {
    if (!isTauri()) return mockDefaultEngineId
    const v = await invoke<string>('engine_default_get')
    return (BUILTIN_ENGINE_WIRES as string[]).includes(v)
      ? (v as EngineWire)
      : DEFAULT_ENGINE_WIRE
  },

  /** 写默认引擎 wire 值 */
  async defaultSet(engineId: EngineWire): Promise<void> {
    if (!isTauri()) {
      mockDefaultEngineId = engineId
      return
    }
    await invoke('engine_default_set', { engineId })
  },
}
