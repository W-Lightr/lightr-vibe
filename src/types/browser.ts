// 内置浏览器 wire 契约：与 `src-tauri/src/browser/types.rs` 逐字段对应。
// 全部字段 camelCase；事件名与错误文案也集中在这里，组件不硬编码字符串。

/** 标签类型：page 是提交过地址的页面；blank 是空白起始页。 */
export type TabKind = 'page' | 'blank'

/** 子 webview 的逻辑像素矩形（CSS 像素），由前端占位元素测量得到。 */
export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export type GrantLevel = 'none' | 'read' | 'control'

export interface ListenerIdentity {
  program: string | null
  workdir: string | null
}

/** 本批次恒为 null；read-grant 之后由 Rust 填充，前端类型无需再改。 */
export interface AgentGrant {
  level: GrantLevel
  origin: string
  listener: ListenerIdentity | null
}

/** 标签状态快照（`browser_get_state` / `browser_list_tabs` / `browser://state`）。 */
export interface BrowserTabState {
  id: string
  kind: TabKind
  title: string | null
  url: string | null
  origin: string | null
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  agentGrant: AgentGrant | null
}

export interface BrowserSettings {
  enabled: boolean
}

/**
 * Rust 命令失败的结构化载荷。`slug` 限定在父任务词表内：
 * browser_no_such_tab · browser_bad_address · browser_blocked ·
 * browser_open_failed · browser_read_failed。
 */
export interface BrowserCommandError {
  slug: string
  message: string
}

/** `browser://state` 事件载荷。 */
export interface BrowserStatePayload {
  tab: BrowserTabState
}

export const BROWSER_STATE_EVENT = 'browser://state'
/** 开关变化；设置窗口与工作区是两个 webview，必须经 Rust 广播。 */
export const BROWSER_SETTINGS_EVENT = 'browser://settings'

/** slug → 中文文案；未登记的 slug 退回 Rust 给的 message。 */
const BROWSER_ERROR_MESSAGES: Record<string, string> = {
  browser_no_such_tab: '标签不存在或已关闭',
  browser_bad_address: '地址无效或不被允许',
  browser_blocked: '该操作不被允许',
  browser_open_failed: '打开浏览器标签失败',
  browser_read_failed: '读取页面信息失败',
}

/** 把 service 抛出的错误统一成可展示的一行文案（store / 组件共用）。 */
export function browserErrorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'slug' in err) {
    const payload = err as { slug?: unknown; message?: unknown }
    const slug = typeof payload.slug === 'string' ? payload.slug : ''
    const fallback = BROWSER_ERROR_MESSAGES[slug]
    const message = typeof payload.message === 'string' ? payload.message.trim() : ''
    if (fallback) return fallback
    if (message) return message
    return slug || '浏览器操作失败'
  }
  if (err instanceof Error) return err.message
  const text = String(err).trim()
  return text || '浏览器操作失败'
}
