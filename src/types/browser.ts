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

/** grant 一旦存在就只可能是 read / control；`none` 用 `null` 表示。 */
export type AgentGrantLevel = Exclude<GrantLevel, 'none'>

export interface ListenerIdentity {
  program: string | null
  workdir: string | null
}

export interface AgentGrant {
  level: AgentGrantLevel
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

/**
 * 设置形状由 `types/settings.ts` 拥有（那里引用 `GrantLevel` 需要类型-only），
 * 这里 re-export 保持既有 `from '../types/browser'` 的 import 不破坏。
 */
export type { BrowserSettings } from './settings'

/** 指针动作的鼠标键；与 Rust `Button` 的 lowercase 序列化一致。 */
export type ActionButton = 'left' | 'right'

/** 本次动作实际走的路径：合成事件或受信指针。 */
export type Fidelity = 'synthetic' | 'trusted'

/**
 * `browser_agent_act` 的 `action` 入参（design §2.1）。
 * Rust 用 `kind` 判别、camelCase 字段；这里的字面量必须逐字对应。
 */
export type ActionRequest =
  | { kind: 'click'; button: ActionButton; count: number }
  | { kind: 'hover' }
  | { kind: 'type'; text: string; submit: boolean }
  | { kind: 'press'; key: string }
  | { kind: 'select'; values: string[] }

/** `browser_agent_act` 的返回形状（design §2.2）。 */
export interface ActionOutcome {
  ok: boolean
  fidelity: Fidelity
  error: string | null
  detail: string | null
  note: string | null
}

/** `browser_agent_eval` 的返回形状（design §2.3）。 */
export interface EvalOutcome {
  ok: boolean
  /** value / string / json / undefined / function / exception / unrenderable。 */
  kind: string
  /** ≤4000 字符；异常时是错误消息。 */
  value: string
  truncated: boolean
  /** 只在已授权且地址读取成功时出现；只来自隔离世界。 */
  url?: string
  error?: string
  detail?: string
  note?: string
}

/** `browser://eval-request` 载荷（design §2.4）；代码原文只用于展示。 */
export interface EvalRequestEvent {
  requestId: string
  tabId: string
  /** 本版本只有一个主窗口。 */
  ownerWindow: string
  origin: string
  title: string
  code: string
  /** Unix 毫秒；到点即视为拒绝。 */
  expiresAt: number
}

/**
 * Agent 动作的统一枚举（design §9）。读工具用 `read`/`console`/`capture`，
 * 导航工具用 `open_tab`/`navigate`/`close_tab`，动作与脚本执行用各自的 slug。
 */
export type BrowserActivityAction =
  | 'read'
  | 'console'
  | 'capture'
  | 'open_tab'
  | 'navigate'
  | 'close_tab'
  | 'click'
  | 'hover'
  | 'type'
  | 'press_key'
  | 'select_option'
  | 'eval'

/** 一次 Agent 读取/动作的活动记录（`browser://activity` 载荷）。 */
export interface BrowserActivity {
  tabId: string
  action: BrowserActivityAction
  outcome: 'done' | 'refused' | 'failed'
  /** 宿主 Unix 毫秒。 */
  at: number
}

/** console ring 的单条记录。 */
export interface BrowserConsoleEntry {
  seq: number
  at: number
  level: 'debug' | 'log' | 'info' | 'warn' | 'error'
  source: 'console' | 'exception' | 'log'
  text: string
  url: string | null
  line: number | null
  column: number | null
  top: boolean
}

/** `browser_agent_console` 的返回形状。 */
export interface ConsoleReadout {
  url: string
  /** 旧到新。 */
  entries: BrowserConsoleEntry[]
  dropped: number
  nextSince: number
  more: boolean
}

/** 截图区域：CSS 像素，相对视口。 */
export interface CaptureRegion {
  x: number
  y: number
  width: number
  height: number
}

/** `browser_agent_capture` 的返回形状。 */
export interface CaptureOutcome {
  mime: string
  /** base64；不返回本地文件路径。 */
  data: string
  width: number
  height: number
  url: string
  region: CaptureRegion
  /** 元素超出视口、只截了可见部分。 */
  clipped: boolean
}

/** `browser_agent_snapshot` 的返回形状。 */
export interface PageSnapshot {
  tabId: string
  /** `<world token>.<snapshot sequence>.<host epoch>`；后续动作/截图带回校验。 */
  generation: string
  tree: string
  truncated: boolean
  url: string
}

/**
 * Rust 命令失败的结构化载荷。`slug` 限定在父任务词表内：
 * browser_no_such_tab · browser_bad_address · browser_blocked ·
 * browser_open_failed · browser_read_failed · browser_grant_required ·
 * browser_stale_ref · browser_unavailable。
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
/** Agent 读取活动；load 载荷即 `BrowserActivity`（四字段，无 envelope）。 */
export const BROWSER_ACTIVITY_EVENT = 'browser://activity'
/** `browser_eval` 的逐条确认请求；前端把原生表面隐藏后展示确认卡。 */
export const BROWSER_EVAL_REQUEST_EVENT = 'browser://eval-request'

/** slug → 中文文案；message 为空时用它兜底。 */
const BROWSER_ERROR_MESSAGES: Record<string, string> = {
  browser_no_such_tab: '标签不存在或已关闭',
  browser_bad_address: '地址无效或不被允许',
  browser_blocked: '该操作不被允许',
  browser_open_failed: '打开浏览器标签失败',
  browser_read_failed: '读取页面信息失败',
  browser_grant_required: '尚未共享给 Agent，请在标签工具栏授权',
  browser_control_required: '该标签仅为可读，请在标签工具栏改为「允许操作」',
  browser_stale_ref: '页面已变化，请重新读取快照',
  browser_action_failed: '页面动作失败',
  browser_unavailable: '浏览器工具组已关闭',
  browser_eval_disabled: '浏览器脚本执行未开启',
  browser_eval_busy: '另一个脚本正在执行或等待确认',
  browser_eval_declined: '脚本执行被拒绝或已超时',
}

/** 把 `"<slug>: <message>"` 拆开；没有 slug 前缀时整串当作 message。 */
function splitBrowserError(text: string): { slug: string; message: string } {
  const match = /^([a-z][a-z0-9_]*):\s*([\s\S]*)$/i.exec(text)
  if (!match) return { slug: '', message: text.trim() }
  return { slug: match[1], message: match[2].trim() }
}

/**
 * 把 service 抛出的错误统一成可展示的一行文案（store / 组件共用）。
 *
 * Tauri 命令以字符串 `"slug: message"` reject；Rust 的 message 是中文且更具体，
 * 因此字符串分支优先展示 message，message 为空时才用已登记的 fallback。
 * 结构化 `{ slug, message }`（mock / store 本地）与 Error 分支保持原行为。
 */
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
  // store 的 fail() 已把上游错误转成 Error；这里直接展示，避免二次拆解误伤
  // 含冒号的普通文案（如 `http://localhost:3000` 不存在 slug 前缀）。
  if (err instanceof Error) return err.message || '浏览器操作失败'
  const { slug, message } = splitBrowserError(String(err))
  return message || BROWSER_ERROR_MESSAGES[slug] || slug || '浏览器操作失败'
}
