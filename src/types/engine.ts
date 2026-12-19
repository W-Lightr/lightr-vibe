// 引擎（Agent 类型）域模型：wire 标识与注册表下发形状。
// 照 Rust 侧 AgentType::as_wire（wire 名是持久化契约，不可变）。

/** 引擎 wire 标识：写入 Session.engineId / SessionIndexEntry.engineId。 */
export type EngineWire =
  | 'open_code'
  | 'claude_code'
  | 'codex'
  | 'lightr_agent'
  | 'gemini'
  | 'cline'
  | 'cursor'
  | 'hermes'
  | 'code_buddy'
  | 'kimi_code'
  | 'pi'
  | 'grok'
  | 'open_claw'
  | 'qoder'
  | 'deepseek'
  | 'command_code'
  | 'zcode'
  | 'kiro'
  | 'trae'
  | 'minimax_code'

export interface AgentNpmStatus {
  node: string | null
  npm: string | null
  packages: { name: string; version: string | null }[]
  problem: string | null
}

/** 已知引擎 wire 列表（前端静态回退用；权威列表来自 acp_list_agents）。 */
export const BUILTIN_ENGINE_WIRES: EngineWire[] = [
  'open_code',
  'claude_code',
  'codex',
  'lightr_agent',
  'gemini',
  'cline',
  'cursor',
  'hermes',
  'code_buddy',
  'kimi_code',
  'pi',
  'grok',
  'open_claw',
  'qoder',
  'deepseek',
  'command_code',
  'zcode',
  'kiro',
  'trae',
  'minimax_code',
]

/** 默认引擎 wire（设置页不可用时的兜底）。 */
export const DEFAULT_ENGINE_WIRE: EngineWire = 'open_code'

/** 前端静态显示名兜底；权威名称来自引擎注册表 / SkillEngineView.label。 */
export const ENGINE_LABELS: Record<EngineWire, string> = {
  lightr_agent: 'Lightr Agent',
  open_code: 'OpenCode',
  claude_code: 'Claude Code',
  codex: 'Codex CLI',
  gemini: 'Gemini CLI',
  cline: 'Cline',
  cursor: 'Cursor',
  hermes: 'Hermes Agent',
  code_buddy: 'CodeBuddy',
  kimi_code: 'Kimi Code',
  pi: 'Pi',
  grok: 'Grok',
  open_claw: 'OpenClaw',
  qoder: 'Qoder',
  deepseek: 'DeepSeek Harness',
  command_code: 'Command Code',
  zcode: 'ZCode',
  kiro: 'Kiro CLI',
  trae: 'TRAE CLI',
  minimax_code: 'MiniMax Code',
}

/** 可分配引擎的通用视图（AgentAssignPicker 用，技能 / MCP 共用）。 */
export interface AssignableEngine {
  engine: EngineWire
  label: string
  supported: boolean
}

/** Rust `acp_list_agents` 返回项（camelCase 契约）。 */
export interface AcpAgentInfo {
  /** 引擎 wire 标识（Rust AgentType 序列化） */
  agentType: EngineWire
  name: string
  description: string
  /** 是否启用（预留；本期恒 true） */
  enabled: boolean
  /** 排序权重（预留；前端按 sortOrder + name 排序） */
  sortOrder: number
  /** 是否检测通过（PATH 解析到可执行文件） */
  available: boolean
  installedVersion: string | null
}
