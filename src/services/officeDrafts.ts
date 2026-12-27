// Office 文档草稿存储：键里带文档 id，支持「新建」与「最近文件」同时存在。
// v1 每种类型只有一个固定键；首次加载时由 officeRecent 迁移成 legacy-<kind>。
import type { OfficeDocDraft, OfficeMode } from '../types/office'
import { removeSlideCache } from './slideCache'

/** v1 固定草稿键（只用于迁移，不再写入） */
const LEGACY_DRAFT_KEYS: Record<OfficeMode, string> = {
  doc: 'lightr.office.docDraft.v1',
  sheet: 'lightr.office.sheetDraft.v1',
  slide: 'lightr.office.slideDraft.v1',
}

export function officeDraftKey(kind: OfficeMode, id: string): string {
  return `lightr.office.${kind}Draft.v2.${id}`
}

export function legacyDraftKey(kind: OfficeMode): string {
  return LEGACY_DRAFT_KEYS[kind]
}

export function readOfficeDraft(kind: OfficeMode, id: string): string | null {
  try {
    return localStorage.getItem(officeDraftKey(kind, id))
  } catch {
    return null
  }
}

// 只删除已废弃的 Office 草稿库，不读取或迁移其中的文档。
export function clearObsoleteOfficeDatabase(): void {
  const done = 'lightr.office.removedDraftDatabase.v1'
  try {
    if (localStorage.getItem(done) || typeof indexedDB === 'undefined') return
    const request = indexedDB.deleteDatabase('lightr.office.drafts')
    request.onsuccess = () => {
      try {
        localStorage.setItem(done, '1')
      } catch {
        // 标记写入失败时下次启动重试，删除不存在的库不会创建新库。
      }
    }
    request.onerror = () => console.warn('旧 Office 草稿库清理失败', request.error)
  } catch (error) {
    console.warn('无法清理旧 Office 草稿库', error)
  }
}

export function readWordDraft(id: string): OfficeDocDraft {
  const raw = readOfficeDraft('doc', id)
  const draft: Partial<OfficeDocDraft> = JSON.parse(raw ?? 'null')
  if (!draft || ![1, 2, 3].includes(draft.version ?? 0) || typeof draft.title !== 'string' ||
      typeof draft.updatedAt !== 'number' || draft.content?.type !== 'doc') throw new Error('文档草稿丢失或损坏')
  return draft as OfficeDocDraft
}

export function writeWordDraft(id: string, value: string): void {
  localStorage.setItem(officeDraftKey('doc', id), value)
}

export function slideCreationKey(resourceId: string): string {
  return 'office:slide-creation:v1:' + resourceId
}

export async function discardOfficeDraft(kind: OfficeMode, id: string): Promise<void> {
  if (kind !== 'slide') {
    localStorage.removeItem(officeDraftKey(kind, id))
    return
  }
  const keys = [officeDraftKey('slide', id), slideCreationKey('office-slide-' + id)]
  for (const key of keys) {
    try {
      localStorage.removeItem(key)
    } catch {
      // 磁盘删除仍会继续，旧 localStorage 副本清理失败不阻断清理流程。
    }
  }
  await Promise.all(keys.map(key => removeSlideCache(key)))
}

/** 把 v1 固定草稿迁移到 v2 的指定文档；成功后删除旧键，避免清空最近列表后又被复活。 */
export function migrateLegacyDraft(kind: OfficeMode, id: string): boolean {
  try {
    const target = officeDraftKey(kind, id)
    if (localStorage.getItem(target)) return false
    const legacy = localStorage.getItem(LEGACY_DRAFT_KEYS[kind])
    if (!legacy) return false
    localStorage.setItem(target, legacy)
    localStorage.removeItem(LEGACY_DRAFT_KEYS[kind])
    return true
  } catch {
    return false
  }
}
