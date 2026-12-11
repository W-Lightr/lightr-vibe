// 最近文件索引：只保存元数据（类型 / 标题 / 时间 / 收藏），文档本体仍由各编辑器草稿键持有。
// why: 首页「最近使用」要在三个编辑器之间共享，并且重开窗口后仍然存在。

import { ref } from 'vue'
import type { OfficeMode, OfficeRecentEntry } from '../types/office'

const RECENT_KEY = 'lightr.office.recent.v1'
const MAX_ENTRIES = 20

/** 各类型没有自定义标题时的兜底名称（与编辑器默认标题一致） */
export const OFFICE_KIND_TITLES: Record<OfficeMode, string> = {
  doc: '未命名文档',
  sheet: '工作簿',
  slide: '演示文稿',
}

function isOfficeMode(value: unknown): value is OfficeMode {
  return value === 'doc' || value === 'sheet' || value === 'slide'
}

function isEntry(value: unknown): value is OfficeRecentEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<OfficeRecentEntry>
  return (
    isOfficeMode(entry.kind) &&
    typeof entry.title === 'string' &&
    typeof entry.updatedAt === 'number' &&
    typeof entry.starred === 'boolean'
  )
}

function load(): OfficeRecentEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(isEntry)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_ENTRIES)
  } catch {
    return []
  }
}

/** 模块级共享状态：同一窗口内首页与编辑器读同一份列表 */
export const officeRecentEntries = ref<OfficeRecentEntry[]>(load())

function persist(): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(officeRecentEntries.value))
  } catch {
    // 隐私模式 / 配额：本次会话内存生效即可
  }
}

/** 记录一次编辑：保留收藏标记，同类型只保留一条并置顶 */
export function touchRecent(kind: OfficeMode, title: string): void {
  const trimmed = title.trim() || OFFICE_KIND_TITLES[kind]
  const previous = officeRecentEntries.value.find((entry) => entry.kind === kind)
  const next: OfficeRecentEntry = {
    kind,
    title: trimmed,
    updatedAt: Date.now(),
    starred: previous?.starred ?? false,
  }
  officeRecentEntries.value = [
    next,
    ...officeRecentEntries.value.filter((entry) => entry.kind !== kind),
  ].slice(0, MAX_ENTRIES)
  persist()
}

/** 切换收藏；未记录过的类型先补一条，收藏后能在「收藏」视图里看到 */
export function toggleRecentStar(kind: OfficeMode): void {
  const existing = officeRecentEntries.value.find((entry) => entry.kind === kind)
  if (!existing) {
    touchRecent(kind, OFFICE_KIND_TITLES[kind])
    officeRecentEntries.value = officeRecentEntries.value.map((entry) =>
      entry.kind === kind ? { ...entry, starred: true } : entry,
    )
  } else {
    officeRecentEntries.value = officeRecentEntries.value.map((entry) =>
      entry.kind === kind ? { ...entry, starred: !entry.starred } : entry,
    )
  }
  persist()
}

/** 从最近列表移除（不影响编辑器里的草稿内容） */
export function removeRecent(kind: OfficeMode): void {
  officeRecentEntries.value = officeRecentEntries.value.filter((entry) => entry.kind !== kind)
  persist()
}
