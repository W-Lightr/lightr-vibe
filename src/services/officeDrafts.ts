// Office 文档草稿存储：键里带文档 id，支持「新建」与「最近文件」同时存在。
// v1 每种类型只有一个固定键；首次加载时由 officeRecent 迁移成 legacy-<kind>。
import type { OfficeMode } from '../types/office'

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

export function writeOfficeDraft(kind: OfficeMode, id: string, value: string): void {
  localStorage.setItem(officeDraftKey(kind, id), value)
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
