// 知识库浏览器 dev 降级实现：内存库 / 空目录 / 默认设置。
// 仅用于 `pnpm dev`（非 Tauri）时页面可交互；真实数据在 Rust 侧。

import type {
  KnowledgeBase,
  KnowledgeFileStatus,
  KnowledgeNode,
  KnowledgeRoundResult,
  KnowledgeSettings,
  WikiPageContent,
} from '../types/knowledge'

const now = Date.now()

const bases: KnowledgeBase[] = [
  { id: 'default_kb', name: '个人知识库', isDefault: true, updatedAt: now },
]

let settings: KnowledgeSettings = {
  enabled: false,
  pollIntervalMinutes: 5,
  processingModelKey: null,
  agentConcurrency: 3,
  processingEngineId: 'lightr_agent',
}

const emptyRound = (): KnowledgeRoundResult => ({
  skipped: true,
  reason: 'mock',
  added: 0,
  changed: 0,
  moved: 0,
  deleted: 0,
  batches: 0,
})

export function mockListBases(): KnowledgeBase[] {
  return bases.map((base) => ({ ...base }))
}

export function mockListDir(): KnowledgeNode[] {
  return []
}

export function mockFileStatuses(): Record<string, KnowledgeFileStatus> {
  return {}
}

export function mockCreateBase(name: string): void {
  if (bases.some((base) => base.id === name)) throw new Error(`知识库已存在: ${name}`)
  bases.push({ id: name, name, isDefault: false, updatedAt: Date.now() })
}

export function mockRenameBase(oldName: string, newName: string): void {
  const base = bases.find((item) => item.id === oldName)
  if (!base) return
  if (base.isDefault) throw new Error('默认知识库不可重命名')
  base.id = newName
  base.name = newName
  base.updatedAt = Date.now()
}

export function mockDeleteBase(name: string): void {
  const index = bases.findIndex((item) => item.id === name)
  if (index < 0) return
  if (bases[index].isDefault) throw new Error('默认知识库不可删除')
  bases.splice(index, 1)
}

export function mockAddFiles(): void {
  // 浏览器 dev 没有真实磁盘；导入是 no-op。
}

export function mockDeleteEntry(): void {}

export function mockRenameEntry(): void {}

export function mockGetSettings(): KnowledgeSettings {
  return { ...settings }
}

export function mockSetSettings(next: KnowledgeSettings): KnowledgeSettings {
  settings = { ...next }
  return { ...settings }
}

export function mockRound(): KnowledgeRoundResult {
  return emptyRound()
}

export function mockReadWikiPage(): WikiPageContent | null {
  return null
}
