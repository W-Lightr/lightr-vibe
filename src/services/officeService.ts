// Office 文档与主进程的桥：注册当前 Tiptap JSON、接收 Agent 修改事件。
// why: Office 窗口是独立 WebView，Lightr Agent 的 MCP 工具运行在主进程；
// 组件不直接 invoke/listen，统一走本 service（tauri-bridge spec §2）。

import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type { JSONContent } from '@tiptap/core'
import type { SheetSnapshot, SlideDeckSnapshot, SlidePage } from '../types/office'
import type { OoxmlFormatOp } from './officeOoxml'
import { isTauri } from '../utils/isTauri'

export interface OfficeDocumentSnapshot {
  docId: string
  title: string
  content: JSONContent
  pageSetup?: {
    widthTwips: number
    heightTwips: number
    marginTop: number
    marginRight: number
    marginBottom: number
    marginLeft: number
    orientation: 'portrait' | 'landscape'
  }
  headerText?: string | null
  footerText?: string | null
  sourceOps?: OoxmlFormatOp[]
  updatedAt: number
}

/** 注册当前打开的文档（Office 窗口启动/编辑器就绪时调用） */
export async function registerOfficeDocument(
  docId: string,
  title: string,
  content: JSONContent,
  pageSetup?: OfficeDocumentSnapshot['pageSetup'],
  headerText?: string | null,
  footerText?: string | null,
  sourceOps?: OoxmlFormatOp[],
): Promise<void> {
  if (!isTauri()) return
  await invoke('office_doc_register', { docId, title, content, pageSetup, headerText, footerText, sourceOps })
}

/** 同步编辑器最新内容到主进程（Agent 读取/修改用） */
export async function updateOfficeDocument(
  docId: string,
  title: string,
  content: JSONContent,
  pageSetup?: OfficeDocumentSnapshot['pageSetup'],
  headerText?: string | null,
  footerText?: string | null,
  sourceOps?: OoxmlFormatOp[],
): Promise<void> {
  if (!isTauri()) return
  await invoke('office_doc_update', { docId, title, content, pageSetup, headerText, footerText, sourceOps })
}

/** 是否已有 Office 文档注册（发送前门禁） */
export async function hasActiveOfficeDocument(): Promise<boolean> {
  if (!isTauri()) return false
  const state = await invoke<OfficeDocumentSnapshot | null>('office_doc_active')
  return !!state
}

/** 订阅 Agent 修改后的文档快照；返回取消订阅函数（浏览器环境返回 null） */
export async function onOfficeDocumentUpdated(
  handler: (snapshot: OfficeDocumentSnapshot) => void,
): Promise<UnlistenFn | null> {
  if (!isTauri()) return null
  return listen<OfficeDocumentSnapshot>('office://document', (event) => handler(event.payload))
}

/** 注册当前幻灯片 deck（演示模式挂载时调用） */
export async function registerSlideDeck(
  deckId: string,
  slides: SlidePage[],
  activeSlideId: string,
): Promise<void> {
  if (!isTauri()) return
  await invoke('slide_deck_register', { deckId, slides, activeSlideId })
}

/** 同步幻灯片 deck 最新状态（Agent 读取/修改用） */
export async function updateSlideDeck(
  deckId: string,
  slides: SlidePage[],
  activeSlideId: string,
  expectedSlides?: SlidePage[],
): Promise<void> {
  if (!isTauri()) return
  await invoke('slide_deck_update', { deckId, slides, activeSlideId, expectedSlides })
}

/** 是否已有活动幻灯片 deck（发送前门禁） */
export async function hasActiveSlideDeck(): Promise<boolean> {
  if (!isTauri()) return false
  const state = await invoke<SlideDeckSnapshot | null>('slide_deck_active')
  return !!state
}

/** 订阅 Agent 修改后的幻灯片快照 */
export async function onSlideDeckUpdated(
  handler: (snapshot: SlideDeckSnapshot) => void,
): Promise<UnlistenFn | null> {
  if (!isTauri()) return null
  return listen<SlideDeckSnapshot>('office://slides', (event) => handler(event.payload))
}

/** 注册当前工作表快照（表格模式挂载时调用） */
export async function registerSheetSnapshot(
  sheetId: string,
  sheetName: string,
  values: unknown[][],
): Promise<void> {
  if (!isTauri()) return
  await invoke('sheet_sync_register', { sheetId, sheetName, values })
}

/** 同步工作表最新数据（Agent 读取/修改用） */
export async function updateSheetSnapshot(
  sheetId: string,
  sheetName: string,
  values: unknown[][],
): Promise<void> {
  if (!isTauri()) return
  await invoke('sheet_sync_update', { sheetId, sheetName, values })
}

/** 是否已有活动工作表（发送前门禁） */
export async function hasActiveSheet(): Promise<boolean> {
  if (!isTauri()) return false
  const state = await invoke<SheetSnapshot | null>('sheet_sync_active')
  return !!state
}

/** 订阅 Agent 修改后的工作表快照 */
export async function onSheetUpdated(
  handler: (snapshot: SheetSnapshot) => void,
): Promise<UnlistenFn | null> {
  if (!isTauri()) return null
  return listen<SheetSnapshot>('office://sheet', (event) => handler(event.payload))
}

/** 撤销上一次 AI 文档修改 */
export async function undoOfficeDocument(docId?: string): Promise<void> {
  if (!isTauri()) throw new Error('仅桌面端支持撤销')
  await invoke('office_doc_undo', { docId })
}

/** 重做上一次被撤销的 AI 修改 */
export async function redoOfficeDocument(docId?: string): Promise<void> {
  if (!isTauri()) throw new Error('仅桌面端支持重做')
  await invoke('office_doc_redo', { docId })
}

/** 撤销上一次 AI 幻灯片修改 */
export async function undoSlideDeck(deckId?: string): Promise<void> {
  if (!isTauri()) throw new Error('仅桌面端支持撤销')
  await invoke('slide_deck_undo', { deckId })
}

/** 撤销上一次 AI 表格修改 */
export async function undoSheet(sheetId?: string): Promise<void> {
  if (!isTauri()) throw new Error('仅桌面端支持撤销')
  await invoke('sheet_undo', { sheetId })
}
