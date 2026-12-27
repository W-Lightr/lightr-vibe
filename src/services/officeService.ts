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

/** 注册当前幻灯片 deck（演示模式挂载时调用）；返回服务端快照（含单调 revision 与 design） */
export async function registerSlideDeck(
  deckId: string,
  slides: SlidePage[],
  activeSlideId: string,
): Promise<SlideDeckSnapshot | null> {
  if (!isTauri()) return null
  return invoke<SlideDeckSnapshot>('slide_deck_register', { deckId, slides, activeSlideId })
}

/** 同步幻灯片 deck 最新状态（Agent 读取/修改用）；返回服务端快照 */
export async function updateSlideDeck(
  deckId: string,
  slides: SlidePage[],
  activeSlideId: string,
  expectedSlides?: SlidePage[],
): Promise<SlideDeckSnapshot | null> {
  if (!isTauri()) return null
  return invoke<SlideDeckSnapshot>('slide_deck_update', { deckId, slides, activeSlideId, expectedSlides })
}

/** 与 Rust SlidePagesRequest 对齐的原子页面提交请求（camelCase） */
export interface SlidePagesRequestPayload {
  operationId: string
  mode: 'append' | 'insert' | 'replace' | 'replace_placeholder'
  pages: SlidePage[]
  targetSlideId?: string
  /** undefined=不校验该邻点（对象中省略该键）；null=断言边界（无前一页/后一页）；string=校验指定邻接页 ID */
  beforeSlideId?: string | null
  afterSlideId?: string | null
  expectedRevision?: number
  expectedPage?: SlidePage
  expectedSlideIds?: string[]
  design?: unknown
  activate?: boolean
}

export interface SlideMutationOutcome {
  state: SlideDeckSnapshot
  applied: boolean
  operationId: string
  revision: number
  affectedSlideIds: string[]
}

/** 原子提交一页或一组生成页：基于邻接稳定 ID、版本与 operationId 幂等，保护非目标页手工修改。 */
export async function commitSlidePages(
  deckId: string,
  request: SlidePagesRequestPayload,
): Promise<SlideMutationOutcome | null> {
  if (!isTauri()) return null
  return invoke<SlideMutationOutcome>('slide_deck_apply_pages', { deckId, request })
}

export async function getSlideDeck(deckId: string): Promise<SlideDeckSnapshot | null> {
  if (!isTauri()) return null
  return invoke<SlideDeckSnapshot | null>('slide_deck_get', { deckId })
}

/** 持久化文稿级设计规范到 Rust 内存快照（供 MCP slide_get 读取主题与约束；不刷页面 revision） */
export async function saveSlideDesign(deckId: string, design: unknown): Promise<void> {
  if (!isTauri()) return
  await invoke('slide_deck_save_design', { deckId, design })
}

/** 将可见标签设为 Rust 端活动演示文稿（不改动页面内容、不刷 revision） */
export async function activateSlideDeck(deckId: string): Promise<void> {
  if (!isTauri()) return
  await invoke('slide_deck_activate', { deckId })
}

/** MCP 非空白 add_slide 委派到创作流程的请求载荷 */
export interface SlideDesignRequestPayload {
  requestId: string
  operationId: string
  deckId: string
  kind: 'continue' | 'insert' | 'redesign' | string
  title: string
  instruction: string
  index?: number | null
  afterPageId?: string | null
  expectedUpdatedAt?: number
  revision?: number
}

const LOCAL_DESIGN_EVENT = 'lightr:slide-design-request'

/** 订阅 MCP 委派来的新增页设计请求；额外监听同源 window CustomEvent 便于浏览器测试走同一入口 */
export async function onSlideDesignRequest(
  handler: (request: SlideDesignRequestPayload) => void,
): Promise<UnlistenFn | null> {
  const localListener = (event: Event) => {
    const detail = (event as CustomEvent<SlideDesignRequestPayload>).detail
    if (detail && typeof detail === 'object') handler(detail)
  }
  if (typeof window !== 'undefined') window.addEventListener(LOCAL_DESIGN_EVENT, localListener)
  const unlisten = isTauri()
    ? await listen<SlideDesignRequestPayload>('office://slide-design-request', event => handler(event.payload))
    : null
  return () => {
    if (typeof window !== 'undefined') window.removeEventListener(LOCAL_DESIGN_EVENT, localListener)
    unlisten?.()
  }
}

export async function listPendingSlideDesigns(deckId?: string): Promise<SlideDesignRequestPayload[]> {
  if (!isTauri()) return []
  return invoke<SlideDesignRequestPayload[]>('slide_design_pending', { deckId: deckId ?? null })
}

export async function ackSlideDesigns(deckId: string, requestIds: string[]): Promise<void> {
  if (!isTauri()) return
  await invoke('slide_design_ack', { deckId, requestIds })
}

export async function completeSlideDesigns(deckId: string, operationIds: string[]): Promise<void> {
  if (!isTauri()) return
  await invoke('slide_design_complete', { deckId, operationIds })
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

/** 撤销上一次 AI 幻灯片修改（返回服务端最新快照，前端立即应用，事件晚到也幂等） */
export async function undoSlideDeck(deckId?: string): Promise<SlideDeckSnapshot | null> {
  if (!isTauri()) throw new Error('仅桌面端支持撤销')
  return invoke<SlideDeckSnapshot>('slide_deck_undo', { deckId })
}

/** 撤销上一次 AI 表格修改 */
export async function undoSheet(sheetId?: string): Promise<void> {
  if (!isTauri()) throw new Error('仅桌面端支持撤销')
  await invoke('sheet_undo', { sheetId })
}
