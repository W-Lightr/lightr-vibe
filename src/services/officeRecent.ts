// 最近文件索引：只保存元数据（id / 类型 / 标题 / 时间 / 收藏），文档本体按 id
// 存在各编辑器的草稿键里。首页卡片=新建（新 id），最近列表=打开对应 id。
// 旧版（每种类型只有一份固定草稿）在加载时迁移成 legacy-<kind> 文档。

import { ref } from 'vue'
import type { OfficeMode, OfficeRecentEntry } from '../types/office'
import { legacyDraftKey, migrateLegacyDraft } from './officeDrafts'

const RECENT_KEY = 'lightr.office.recent.v1'
const MAX_ENTRIES = 20

/** 各类型没有自定义标题时的兜底名称（与编辑器默认标题一致） */
export const OFFICE_KIND_TITLES: Record<OfficeMode, string> = {
  doc: '未命名文档',
  sheet: '工作簿',
  slide: '演示文稿',
}

const OFFICE_MODES: OfficeMode[] = ['doc', 'sheet', 'slide']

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
    typeof entry.starred === 'boolean' &&
    (entry.id === undefined || typeof entry.id === 'string')
  )
}

function entryId(kind: OfficeMode, id: unknown): string {
  return typeof id === 'string' && id.trim().length > 0 ? id : `legacy-${kind}`
}

/** v1 固定草稿 → v2 文档草稿；顺带补齐没有 id 的最近记录，避免内容失联。 */
function migrateEntries(raw: OfficeRecentEntry[]): OfficeRecentEntry[] {
  const seen = new Set<string>()
  const entries: OfficeRecentEntry[] = []
  for (const entry of raw) {
    const id = entryId(entry.kind, entry.id)
    if (seen.has(id)) continue
    seen.add(id)
    migrateLegacyDraft(entry.kind, id)
    entries.push({ ...entry, id })
  }

  for (const kind of OFFICE_MODES) {
    if (entries.some((entry) => entry.kind === kind)) continue
    let legacy: string | null = null
    try {
      legacy = localStorage.getItem(legacyDraftKey(kind))
    } catch {
      legacy = null
    }
    if (!legacy) continue
    const id = `legacy-${kind}`
    migrateLegacyDraft(kind, id)

    let title = OFFICE_KIND_TITLES[kind]
    let updatedAt = Date.now()
    try {
      const parsed = JSON.parse(legacy) as { title?: unknown; updatedAt?: unknown }
      if (typeof parsed.title === 'string' && parsed.title.trim()) title = parsed.title.trim()
      if (typeof parsed.updatedAt === 'number') updatedAt = parsed.updatedAt
    } catch {
      // 旧草稿损坏时保留默认标题；打开后编辑器会按空文档处理
    }
    entries.push({ id, kind, title, updatedAt, starred: false })
  }

  return entries.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_ENTRIES)
}

function load(): OfficeRecentEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    if (!raw) return migrateEntries([])
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return migrateEntries([])
    return migrateEntries(parsed.filter(isEntry))
  } catch {
    return []
  }
}

/** 模块级共享状态：同一窗口内首页与编辑器读同一份列表 */
export const officeRecentEntries = ref<OfficeRecentEntry[]>(load())
persist()

// 跨窗口只同步索引，不在收到变更后回写，避免覆盖另一窗口刚保存的记录。
function onRecentStorage(event: StorageEvent): void {
  if (event.key === RECENT_KEY || event.key === null) officeRecentEntries.value = load()
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', onRecentStorage)
  import.meta.hot?.dispose(() => window.removeEventListener('storage', onRecentStorage))
}

function persist(): boolean {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(officeRecentEntries.value))
    return true
  } catch {
    return false
  }
}

export function isListed(id: string): boolean {
  return officeRecentEntries.value.some(entry => entry.id === id)
}

/** 自动草稿只更新已收录的文件；首次收录需要显式保存成功。 */
export function touchRecent(kind: OfficeMode, title: string, id: string, explicit = false): boolean {
  if (!id || (!explicit && !isListed(id))) return false
  const before = officeRecentEntries.value
  const trimmedTitle = title.trim() || OFFICE_KIND_TITLES[kind]
  const previous = officeRecentEntries.value.find((entry) => entry.id === id)
  const next: OfficeRecentEntry = {
    id,
    kind,
    title: trimmedTitle,
    updatedAt: Date.now(),
    starred: previous?.starred ?? false,
  }
  officeRecentEntries.value = [
    next,
    ...officeRecentEntries.value.filter((entry) => entry.id !== id),
  ].slice(0, MAX_ENTRIES)
  if (persist()) return true
  officeRecentEntries.value = before
  return false
}

/** 切换收藏。 */
export function toggleRecentStar(id: string): void {
  officeRecentEntries.value = officeRecentEntries.value.map((entry) =>
    entry.id === id ? { ...entry, starred: !entry.starred } : entry,
  )
  persist()
}

/** 从最近列表移除（不删除对应草稿）。 */
export function removeRecent(id: string): void {
  officeRecentEntries.value = officeRecentEntries.value.filter((entry) => entry.id !== id)
  persist()
}
