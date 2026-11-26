// Skills 浏览器 mock：与真实 Rust 契约字段一致的内存实现（design §7.2 / R10）。
// 页面在非 Tauri 环境下走这里，保证列表、新建、编辑、分配、同步都可演示。
import type { EngineWire } from '../types/engine'
import type {
  AssignResult,
  SkillEngineView,
  SkillLink,
  SkillLinkRef,
  SkillLinkRefState,
  SkillLinkState,
  SkillPatch,
  SkillState,
  SkillView,
  SkillsSnapshot,
  SyncResult,
} from '../types/skills'

const DAY_MS = 86_400_000

/** 引擎目标目录（顺序与 Rust `engine_targets()` 一致）。 */
const ENGINE_BASE: { engine: EngineWire; label: string; path: string }[] = [
  {
    engine: 'lightr_agent',
    label: 'Lightr Agent',
    path: '~/.lightr-vibe/lightr-vibe/engines/lightr/config/skills',
  },
  { engine: 'claude_code', label: 'Claude Code', path: '~/.claude/skills' },
  { engine: 'open_code', label: 'OpenCode', path: '~/.config/opencode/skills' },
  { engine: 'codex', label: 'Codex CLI', path: '~/.codex/skills' },
]

const VALID_WIRES = ENGINE_BASE.map((item) => item.engine)

interface MockSkill {
  id: string
  dir: string
  name: string
  description: string
  enabled: boolean
  agents: EngineWire[]
  mtimeMs: number
  /** 源目录是否缺失（Rust `missing`） */
  missing: boolean
  /** 目标位置被真实目录/其他链接占据的引擎（Rust 冲突语义） */
  conflicts: EngineWire[]
}

let seq = 0

function newId(): string {
  seq += 1
  return `skill-${seq.toString(16).padStart(8, '0')}`
}

/** 与 Rust `slugify` 对齐：空白/非法字符转 `-`，折叠并裁剪。 */
function slugify(name: string): string {
  let out = ''
  for (const ch of name.trim()) {
    // eslint-disable-next-line no-control-regex
    const mapped = /[\s<>:"/\\|?*\u0000-\u001f]/.test(ch) ? '-' : ch
    if (mapped === '-' && out.endsWith('-')) continue
    out += mapped
  }
  const trimmed = out
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 64)
    .replace(/^[-.]+|[-.]+$/g, '')
  if (!trimmed) throw new Error('技能名称无法转换为合法目录名')
  return trimmed
}

function baseName(path: string): string {
  const segments = path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean)
  return segments[segments.length - 1] ?? ''
}

function targetPath(base: string, dir: string): string {
  return `${base.replace(/\/+$/, '')}/${dir}`
}

function computeState(skill: MockSkill): SkillState {
  if (skill.missing) return 'missing'
  if (skill.enabled && skill.conflicts.some((wire) => skill.agents.includes(wire))) {
    return 'conflict'
  }
  return 'ok'
}

/** 卡片只读链接快照（对应 Rust `SkillLinkRef`）。 */
function linkRefs(skill: MockSkill): SkillLinkRef[] {
  return ENGINE_BASE.map(({ engine, path }) => {
    const assigned = skill.enabled && skill.agents.includes(engine)
    let state: SkillLinkRefState = 'unassigned'
    if (assigned) {
      if (skill.missing) state = 'missing'
      else if (skill.conflicts.includes(engine)) state = 'conflict'
      else state = 'linked'
    }
    return { engine, path: targetPath(path, skill.dir), state }
  })
}

/** 操作结果项（对应 Rust `SkillLinkState`）。 */
function resultLinks(skill: MockSkill, prevAgents: EngineWire[] | null = null): SkillLink[] {
  const prev = prevAgents ? new Set(prevAgents) : null
  return ENGINE_BASE.map(({ engine, path }) => {
    const assigned = skill.enabled && skill.agents.includes(engine)
    let state: SkillLinkState
    let message: string | null = null
    if (assigned) {
      if (skill.missing) {
        state = 'missing'
        message = '技能源目录不存在'
      } else if (skill.conflicts.includes(engine)) {
        state = 'conflict'
        message = '目标位置已存在同名真实目录或指向其他位置的链接'
      } else if (prev && !prev.has(engine)) {
        state = 'created'
      } else {
        state = 'linked'
      }
    } else {
      state = prev && prev.has(engine) ? 'removed' : 'unassigned'
    }
    return {
      skillId: skill.id,
      skillDir: skill.dir,
      engine,
      path: targetPath(path, skill.dir),
      state,
      message,
    }
  })
}

function engineViews(skills: MockSkill[]): SkillEngineView[] {
  return ENGINE_BASE.map(({ engine, label, path }) => {
    let linkCount = 0
    let conflictCount = 0
    for (const skill of skills) {
      if (!skill.enabled || !skill.agents.includes(engine) || skill.missing) continue
      if (skill.conflicts.includes(engine)) conflictCount += 1
      else linkCount += 1
    }
    return { engine, label, path, supported: true, linkCount, conflictCount }
  })
}

function toView(skill: MockSkill): SkillView {
  return {
    id: skill.id,
    dir: skill.dir,
    name: skill.name,
    description: skill.description,
    enabled: skill.enabled,
    agents: [...skill.agents],
    mtimeMs: skill.mtimeMs,
    state: computeState(skill),
    links: linkRefs(skill),
  }
}

function findSkill(id: string): MockSkill {
  const skill = skills.find((item) => item.id === id)
  if (!skill) throw new Error('not-found: 技能不存在')
  return skill
}

// ---------- 内存数据（4 条，覆盖 ok / conflict / missing） ----------

const skills: MockSkill[] = [
  {
    id: 'skill-00000001',
    dir: 'md-report-summary',
    name: 'Markdown 周报',
    description: '把本周的提交与任务整理成结构化 Markdown 周报，输出摘要、亮点与下周待办。',
    enabled: true,
    agents: ['lightr_agent', 'claude_code'],
    mtimeMs: Date.now() - 264 * DAY_MS,
    missing: false,
    conflicts: [],
  },
  {
    id: 'skill-00000002',
    dir: 'code-review',
    name: '代码审查',
    description: '按团队规范审查改动，指出风险、缺失测试与更简洁的写法，并给出可执行的修改建议。',
    enabled: true,
    agents: ['open_code', 'codex'],
    mtimeMs: Date.now() - 3 * DAY_MS,
    missing: false,
    conflicts: [],
  },
  {
    id: 'skill-00000003',
    dir: 'doc-sync',
    name: '文档同步',
    description: '对比代码与文档，找出过期段落并生成补丁；目标位置已有同名真实目录时需手动处理。',
    enabled: true,
    agents: ['claude_code'],
    mtimeMs: Date.now() - 12 * DAY_MS,
    missing: false,
    conflicts: ['claude_code'],
  },
  {
    id: 'skill-00000004',
    dir: 'legacy-scan',
    name: '遗留代码扫描',
    description: '扫描仓库中的遗留 API 与废弃依赖，输出可迁移清单。源目录已被外部删除。',
    enabled: false,
    agents: ['lightr_agent'],
    mtimeMs: Date.now() - 40 * DAY_MS,
    missing: true,
    conflicts: [],
  },
]

// ---------- 对外 mock API ----------

export function mockList(): SkillsSnapshot {
  return {
    skills: skills.map(toView),
    engines: engineViews(skills),
  }
}

// mock 不持久化正文；保留第三参数以对齐真实 service 签名。
export function mockCreate(
  name: string,
  description?: string,
  _content?: string,
): SkillView {
  const display = name.trim()
  if (!display) throw new Error('技能名称不能为空')
  const dir = slugify(display)
  if (skills.some((skill) => skill.dir === dir)) {
    throw new Error(`已存在同名技能目录: ${dir}`)
  }
  const skill: MockSkill = {
    id: newId(),
    dir,
    name: display,
    description: description?.trim() || `${display} 技能`,
    enabled: true,
    agents: [],
    mtimeMs: Date.now(),
    missing: false,
    conflicts: [],
  }
  skills.push(skill)
  return toView(skill)
}

export function mockImport(sourceDir: string): SkillView {
  const normalized = sourceDir.trim()
  if (!normalized) throw new Error('invalid-source: 请提供绝对路径的技能目录')
  const dir = baseName(normalized)
  if (!dir) throw new Error('invalid-source: 技能目录名不合法')
  if (skills.some((skill) => skill.dir === dir)) {
    throw new Error(`已存在同名技能目录: ${dir}`)
  }
  const skill: MockSkill = {
    id: newId(),
    dir,
    name: dir,
    description: '从本地目录导入的技能（mock）。',
    enabled: true,
    agents: [],
    mtimeMs: Date.now(),
    missing: false,
    conflicts: [],
  }
  skills.push(skill)
  return toView(skill)
}

export function mockUpdate(id: string, patch: SkillPatch): SkillView {
  const skill = findSkill(id)
  if (patch.name !== undefined) {
    const display = patch.name.trim()
    if (!display) throw new Error('技能名称不能为空')
    skill.name = display
  }
  if (patch.description !== undefined) {
    skill.description = patch.description.trim()
  }
  if (patch.enabled !== undefined) {
    skill.enabled = patch.enabled
  }
  return toView(skill)
}

export function mockDelete(id: string): void {
  const index = skills.findIndex((skill) => skill.id === id)
  if (index < 0) throw new Error('not-found: 技能不存在')
  skills.splice(index, 1)
}

export function mockAssign(id: string, agents: EngineWire[]): AssignResult {
  const skill = findSkill(id)
  const prev = [...skill.agents]
  const next: EngineWire[] = []
  for (const wire of agents) {
    if (VALID_WIRES.includes(wire) && !next.includes(wire)) next.push(wire)
  }
  skill.agents = next
  return { skill: toView(skill), links: resultLinks(skill, prev) }
}

export function mockSync(id?: string): SyncResult {
  const targets = id ? [findSkill(id)] : skills
  return { results: targets.flatMap((skill) => resultLinks(skill)) }
}

export function mockLinkStatus(): SkillLink[] {
  return skills.flatMap((skill) => resultLinks(skill))
}

export function mockOpenDir(): void {
  // 浏览器环境没有系统文件管理器：静默成功，与 fsService.openFolder 一致。
}
