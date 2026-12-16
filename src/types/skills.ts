// Skills 域模型：与 Rust `src-tauri/src/skills.rs` 的 camelCase 契约逐字段对齐。
// why 集中在 types/：type-safety.md 要求域类型集中声明，禁止 TS enum。
import type { EngineWire } from './engine'

/** 技能整体状态：源目录缺失 / 任一已分配链接冲突 / 正常。 */
export type SkillState = 'ok' | 'missing' | 'conflict'

export interface AvailableSkill {
  name: string
  description: string
  path: string
  source: string
  project: boolean
}

/** 消息仅保留技能引用，不保存 SKILL.md 正文或描述。 */
export type SkillReference = Pick<AvailableSkill, 'name' | 'source' | 'path'>

/** 单次链接操作结果（Rust `LinkOutcome`，序列化为 snake_case）。 */
export type SkillLinkState =
  | 'linked'
  | 'created'
  | 'removed'
  | 'missing'
  | 'conflict'
  | 'error'
  | 'unassigned'

/** 卡片 `links` 只读快照的状态子集（Rust `SkillLinkRef.state`）。 */
export type SkillLinkRefState = 'linked' | 'missing' | 'conflict' | 'unassigned'

/** 链接同步/分配操作结果项（Rust `SkillLinkState`）。 */
export interface SkillLink {
  skillId: string
  skillDir: string
  engine: EngineWire
  /** 目标位置绝对路径 */
  path: string
  state: SkillLinkState
  /** 失败/冲突时的人类可读原因（Rust `Option<String>`） */
  message: string | null
}

/** 卡片内某引擎的链接现状快照（Rust `SkillLinkRef`，只读，不含消息）。 */
export interface SkillLinkRef {
  engine: EngineWire
  /** 目标位置绝对路径 */
  path: string
  state: SkillLinkRefState
}

/** `skills_list` 下发的技能卡片（Rust `SkillView`）。 */
export interface SkillView {
  id: string
  /** 源目录名（文件系统真相） */
  dir: string
  /** 可编辑的显示名 */
  name: string
  description: string
  enabled: boolean
  /** 已分配的引擎 wire 集合 */
  agents: EngineWire[]
  /** SKILL.md 修改时间（毫秒）；源文件缺失时回退到注册表 updatedAt */
  mtimeMs: number
  state: SkillState
  /** 各内置引擎的链接现状（固定四项，顺序与目标表一致） */
  links: SkillLinkRef[]
}

/** 引擎技能目录信息（Rust `SkillEngineView`）。 */
export interface SkillEngineView {
  engine: EngineWire
  label: string
  /** 目标目录绝对路径 */
  path: string
  /** 该引擎是否支持技能目录发现 */
  supported: boolean
  /** 已正确链接的技能数 */
  linkCount: number
  /** 冲突数 */
  conflictCount: number
}

/** `skills_list` 返回。 */
export interface SkillsSnapshot {
  skills: SkillView[]
  engines: SkillEngineView[]
}

/** `skills_assign` 返回：更新后的卡片 + 本次同步结果。 */
export interface AssignResult {
  skill: SkillView
  links: SkillLink[]
}

/** `skills_sync` 返回：逐项链接同步结果。 */
export interface SyncResult {
  results: SkillLink[]
}

/** `skills_update` 的局部补丁（Rust 侧为平铺的 Option 参数）。 */
export interface SkillPatch {
  name?: string
  description?: string
  enabled?: boolean
}

const ERROR_PREFIXES = [
  'invalid-source:',
  'unsupported-engine:',
  'not-found:',
  'conflict:',
  'io:',
  'stale:',
]

/**
 * 技能接口错误 → 中文可读信息。
 * Rust 错误多为「前缀: 中文说明」，这里剥掉机器前缀；未知形态原样返回。
 */
export function skillErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err)
  const text = raw.trim()
  if (!text) return '操作失败，请重试'
  const lower = text.toLowerCase()
  for (const prefix of ERROR_PREFIXES) {
    if (lower.startsWith(prefix)) {
      const rest = text.slice(prefix.length).trim()
      return rest || '操作失败，请重试'
    }
  }
  if (text === 'conflict') return '目标位置已存在同名目录或链接，未做任何修改'
  return text
}
