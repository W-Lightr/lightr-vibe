// 技能服务层：skills_* 命令的唯一 invoke 入口（tauri-bridge spec §2 边界）。
// isTauri() 双通道：Tauri 走 Rust（~/.lightr-vibe/lightr-vibe/），浏览器 dev 走内存 mock。
// 组件 / store 永远不直接 invoke；参数一律 camelCase，与 Rust serde 对齐。
import { invoke } from '@tauri-apps/api/core'
import type { EngineWire } from '../types/engine'
import type {
  AssignResult,
  AvailableSkill,
  SkillLink,
  SkillPatch,
  SkillView,
  SkillsSnapshot,
  SyncResult,
} from '../types/skills'
import { isTauri } from '../utils/isTauri'
import {
  mockAssign,
  mockCreate,
  mockDelete,
  mockImport,
  mockLinkStatus,
  mockList,
  mockOpenDir,
  mockSync,
  mockUpdate,
} from './skillsMock'

export const skillsService = {
  async available(engine: EngineWire, cwd?: string): Promise<AvailableSkill[]> {
    if (isTauri()) return invoke('skills_available', { engine, cwd: cwd ?? null })
    const { engines, skills } = mockList()
    const source = engines.find((item) => item.engine === engine)?.label ?? engine
    return skills.flatMap((skill) => {
      const link = skill.links.find((item) => item.engine === engine && item.state === 'linked')
      if (!skill.enabled || !link || skill.state === 'missing') return []
      return [{ name: skill.dir, description: skill.description, path: link.path + '/SKILL.md', source, project: false }]
    })
  },

  /** 列出技能卡片与引擎目标表 */
  async list(): Promise<SkillsSnapshot> {
    if (!isTauri()) return mockList()
    return invoke<SkillsSnapshot>('skills_list')
  },

  /** 新建技能（frontmatter 由名称/描述生成，正文为用户输入的 Markdown） */
  async create(name: string, description?: string, content?: string): Promise<SkillView> {
    if (!isTauri()) return mockCreate(name, description, content)
    return invoke<SkillView>('skills_create', {
      name,
      description: description ?? null,
      content: content ?? null,
    })
  },

  /** 从本地目录导入（复制到源目录） */
  async importDir(sourceDir: string): Promise<SkillView> {
    if (!isTauri()) return mockImport(sourceDir)
    return invoke<SkillView>('skills_import', { sourceDir })
  },

  /** 更新显示名 / 描述 / 启用状态（Rust 侧为平铺的 Option 参数） */
  async update(id: string, patch: SkillPatch): Promise<SkillView> {
    if (!isTauri()) return mockUpdate(id, patch)
    return invoke<SkillView>('skills_update', {
      id,
      name: patch.name ?? null,
      description: patch.description ?? null,
      enabled: patch.enabled ?? null,
    })
  },

  /** 删除技能：先清理所有链接，再删除源目录 */
  async remove(id: string): Promise<void> {
    if (!isTauri()) {
      mockDelete(id)
      return
    }
    await invoke('skills_delete', { id })
  },

  /** 更新分配并 reconcile 对应链接 */
  async assign(id: string, agents: EngineWire[]): Promise<AssignResult> {
    if (!isTauri()) return mockAssign(id, agents)
    return invoke<AssignResult>('skills_assign', { id, agents })
  },

  /** 全部或单个技能同步 */
  async sync(id?: string): Promise<SyncResult> {
    if (!isTauri()) return mockSync(id)
    return invoke<SyncResult>('skills_sync', { id: id ?? null })
  },

  /** 只读查询链接状态（不触发同步） */
  async linkStatus(): Promise<SkillLink[]> {
    if (!isTauri()) return mockLinkStatus()
    return invoke<SkillLink[]>('skills_link_status')
  },

  /** 用系统文件管理器打开技能源目录（id 省略 = 技能根目录） */
  async openDir(id?: string): Promise<void> {
    if (!isTauri()) {
      mockOpenDir()
      return
    }
    await invoke('skills_open_dir', { id: id ?? null })
  },
}
