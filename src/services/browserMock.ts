// 浏览器 mock：非 Tauri（`pnpm dev`）下与真实命令同形的内存实现。
// 不做真实网络、不占原生表面；只用定时器模拟「加载开始 → 结束」的状态事件，
// 让右栏 UI、多标签与地址栏能在浏览器里演示。
//
// 地址策略在这里只做近似（真实判定在 Rust 的 policy.rs）：mock 存在的意义是
// 开发期 UI 可用，不作为安全边界。

import type {
  ActionOutcome,
  ActionRequest,
  Bounds,
  BrowserActivity,
  BrowserCommandError,
  BrowserSettings,
  BrowserTabState,
  CaptureOutcome,
  ConsoleReadout,
  EvalOutcome,
  EvalRequestEvent,
  GrantLevel,
  PageSnapshot,
  TabKind,
} from '../types/browser'
import { DEFAULT_BROWSER_SETTINGS } from '../types/settings'

interface OpenTabArgs {
  url?: string
  kind?: TabKind
}

interface MockTab {
  state: BrowserTabState
  /** 模拟加载完成的定时器 */
  timer: number | null
  /** 极简历史（演示前进/后退） */
  history: string[]
  index: number
}

/** 1x1 透明 PNG 的 base64（mock 截图只需同形数据）。 */
const MOCK_PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const tabs = new Map<string, MockTab>()
const listeners = new Set<(tab: BrowserTabState) => void>()
const settingsListeners = new Set<(settings: BrowserSettings) => void>()
const activityListeners = new Set<(activity: BrowserActivity) => void>()
const evalListeners = new Set<(request: EvalRequestEvent) => void>()
let seq = 0
let settings: BrowserSettings = { ...DEFAULT_BROWSER_SETTINGS }

function badAddress(message: string): BrowserCommandError {
  return { slug: 'browser_bad_address', message }
}

function noSuchTab(tabId: string): BrowserCommandError {
  return { slug: 'browser_no_such_tab', message: `标签 ${tabId} 不存在` }
}

function grantRequired(message: string): BrowserCommandError {
  return { slug: 'browser_grant_required', message }
}

function staleRef(message: string): BrowserCommandError {
  return { slug: 'browser_stale_ref', message }
}

function controlRequired(message: string): BrowserCommandError {
  return { slug: 'browser_control_required', message }
}

function emitActivity(activity: BrowserActivity): void {
  for (const listener of activityListeners) listener(activity)
}

/** mock 的活动审计与 Rust 同义：每次尝试（含拒绝）留一条。 */
function recordActivity(
  tabId: string,
  action: BrowserActivity['action'],
  outcome: BrowserActivity['outcome'],
): void {
  emitActivity({ tabId, action, outcome, at: Date.now() })
}

/** 只有 http(s) 且能解析出稳定 origin 的页面可共享（与 Rust 一致）。 */
function grantableOrigin(origin: string | null): boolean {
  if (!origin) return false
  try {
    const parsed = new URL(origin)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function requireGrant(tab: MockTab, action: BrowserActivity['action']): void {
  if (!tab.state.agentGrant) {
    recordActivity(tab.state.id, action, 'refused')
    throw grantRequired('尚未共享给 Agent')
  }
}

/** 动作与 eval 需要 Control；仅 Read 时明确拒绝而不是静默降级。 */
function requireControl(tab: MockTab, action: BrowserActivity['action']): void {
  const grant = tab.state.agentGrant
  if (!grant) {
    recordActivity(tab.state.id, action, 'refused')
    throw grantRequired('尚未共享给 Agent')
  }
  if (grant.level !== 'control') {
    recordActivity(tab.state.id, action, 'refused')
    throw controlRequired('当前标签仅为可读，不能执行操作')
  }
}

/** `ActionRequest.kind` → 活动记录 slug（press/select 的名字更长）。 */
function actionSlug(action: ActionRequest): BrowserActivity['action'] {
  switch (action.kind) {
    case 'press':
      return 'press_key'
    case 'select':
      return 'select_option'
    default:
      return action.kind
  }
}

function evalFailure(error: string, detail: string, url?: string): EvalOutcome {
  return {
    ok: false,
    kind: '',
    value: '',
    truncated: false,
    ...(url ? { url } : {}),
    error,
    detail,
  }
}

function nextId(): string {
  seq += 1
  return `tab-${seq}`
}

function clone(state: BrowserTabState): BrowserTabState {
  return { ...state, agentGrant: state.agentGrant ? { ...state.agentGrant } : null }
}

function emit(tab: MockTab): void {
  const snapshot = clone(tab.state)
  for (const listener of listeners) listener(snapshot)
}

function originOf(url: string): string | null {
  if (!url || url === 'about:blank') return null
  try {
    const parsed = new URL(url)
    return parsed.origin === 'null' ? null : parsed.origin
  } catch {
    return null
  }
}

function titleOf(url: string): string | null {
  if (url === 'about:blank') return null
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

/** 裸主机补全 scheme；loopback 用 http，其余用 https（与 Rust 规则示例一致）。 */
function normalize(input: string): string {
  const text = input.trim()
  if (!text) throw badAddress('地址为空')
  if (text.toLowerCase() === 'about:blank') return 'about:blank'
  const lower = text.toLowerCase()
  for (const scheme of ['file:', 'javascript:', 'data:', 'blob:', 'vbscript:']) {
    if (lower.startsWith(scheme)) throw badAddress(`不允许的协议：${scheme}`)
  }
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    try {
      return new URL(text).toString()
    } catch {
      throw badAddress('地址无法解析')
    }
  }
  const host = /^(\[[^\]]+\]|[^/:?#]+)/.exec(text)?.[1]?.toLowerCase() ?? ''
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
  const candidate = `${loopback ? 'http' : 'https'}://${text}`
  try {
    return new URL(candidate).toString()
  } catch {
    throw badAddress('地址无法解析')
  }
}

function requireTab(tabId: string): MockTab {
  const tab = tabs.get(tabId)
  if (!tab) throw noSuchTab(tabId)
  return tab
}

/** 模拟一次加载完成：350ms 后清掉 loading 并刷新标题。 */
function scheduleLoaded(tab: MockTab, url: string): void {
  if (tab.timer !== null) window.clearTimeout(tab.timer)
  tab.timer = window.setTimeout(() => {
    tab.timer = null
    tab.state.loading = false
    tab.state.title = titleOf(url)
    emit(tab)
  }, 350)
}

/** 把标签切到某个历史条目（前进/后退/刷新共用）。 */
function loadHistoryEntry(tab: MockTab, entry: string): void {
  const previousOrigin = tab.state.origin
  tab.state.url = entry
  tab.state.origin = originOf(entry)
  tab.state.kind = entry === 'about:blank' ? 'blank' : 'page'
  tab.state.loading = true
  tab.state.canGoBack = tab.index > 0
  tab.state.canGoForward = tab.index < tab.history.length - 1
  // origin 变化即撤销共享（与 Rust 主框架提交时的清空一致）；同源刷新保留。
  if (previousOrigin !== tab.state.origin) tab.state.agentGrant = null
  emit(tab)
  scheduleLoaded(tab, entry)
}

export const browserMock = {
  async openTab(args: OpenTabArgs = {}): Promise<BrowserTabState> {
    const id = nextId()
    const hasUrl = !!args.url
    const url = args.url ? normalize(args.url) : 'about:blank'
    const kind: TabKind = args.kind === 'blank' || !hasUrl ? 'blank' : 'page'
    const state: BrowserTabState = {
      id,
      kind,
      title: null,
      url,
      origin: originOf(url),
      loading: hasUrl && kind === 'page',
      canGoBack: false,
      canGoForward: false,
      agentGrant: null,
    }
    const tab: MockTab = { state, timer: null, history: [url], index: 0 }
    tabs.set(id, tab)
    if (state.loading) scheduleLoaded(tab, url)
    emit(tab)
    return clone(state)
  },

  async close(tabId: string): Promise<void> {
    const tab = tabs.get(tabId)
    if (!tab) return
    if (tab.timer !== null) window.clearTimeout(tab.timer)
    tabs.delete(tabId)
  },

  // mock 没有原生表面：bounds / 可见性都是 no-op。
  async setBounds(_tabId: string, _bounds: Bounds, _zoom: number | null): Promise<void> {},

  async setVisible(_tabId: string, _visible: boolean): Promise<void> {},

  async navigate(tabId: string, input: string): Promise<BrowserTabState> {
    const tab = requireTab(tabId)
    const url = normalize(input)
    tab.history = tab.history.slice(0, tab.index + 1)
    tab.history.push(url)
    tab.index = tab.history.length - 1
    loadHistoryEntry(tab, url)
    return clone(tab.state)
  },

  async reload(tabId: string): Promise<void> {
    const tab = requireTab(tabId)
    loadHistoryEntry(tab, tab.history[tab.index] ?? 'about:blank')
  },

  async stop(tabId: string): Promise<void> {
    const tab = requireTab(tabId)
    if (tab.timer !== null) {
      window.clearTimeout(tab.timer)
      tab.timer = null
    }
    tab.state.loading = false
    emit(tab)
  },

  async goBack(tabId: string): Promise<void> {
    const tab = requireTab(tabId)
    if (tab.index <= 0) return
    tab.index -= 1
    loadHistoryEntry(tab, tab.history[tab.index])
  },

  async goForward(tabId: string): Promise<void> {
    const tab = requireTab(tabId)
    if (tab.index >= tab.history.length - 1) return
    tab.index += 1
    loadHistoryEntry(tab, tab.history[tab.index])
  },

  async listTabs(): Promise<BrowserTabState[]> {
    return [...tabs.values()].map((tab) => clone(tab.state))
  },

  async getState(tabId: string): Promise<BrowserTabState> {
    return clone(requireTab(tabId).state)
  },

  async openDevtools(_tabId: string): Promise<void> {
    // 浏览器环境没有原生 inspector；保持接口同形。
  },

  /** 设置/撤销共享级别：none 幂等清空；read/control 需已提交 http(s) origin。 */
  async agentGrant(tabId: string, level: GrantLevel): Promise<BrowserTabState> {
    const tab = requireTab(tabId)
    if (level === 'none') {
      tab.state.agentGrant = null
      emit(tab)
      return clone(tab.state)
    }
    if (tab.state.loading) throw grantRequired('页面仍在加载')
    if (!grantableOrigin(tab.state.origin)) throw grantRequired('当前页面不可授权')
    tab.state.agentGrant = {
      level,
      origin: tab.state.origin as string,
      listener: null,
    }
    emit(tab)
    return clone(tab.state)
  },

  async agentSnapshot(tabId: string, maxChars?: number): Promise<PageSnapshot> {
    const tab = requireTab(tabId)
    requireGrant(tab, 'read')
    const lines = [
      '- heading "示例页面" [level=1]',
      '- link "了解更多" [ref=e1]',
    ]
    let tree = lines.join('\n')
    let truncated = false
    // 与 Rust 相同的按整行截断语义（0 = 不截断）。
    if (maxChars !== undefined && maxChars > 0 && tree.length > maxChars) {
      const kept: string[] = []
      let length = 0
      for (const line of lines) {
        const next = kept.length === 0 ? line.length : length + 1 + line.length
        if (next > maxChars) break
        kept.push(line)
        length = next
      }
      tree = kept.join('\n')
      truncated = true
    }
    recordActivity(tab.state.id, 'read', 'done')
    return {
      tabId: tab.state.id,
      generation: `mock.${Date.now().toString(36)}`,
      tree,
      truncated,
      url: tab.state.url ?? 'about:blank',
    }
  },

  async agentConsole(tabId: string, since?: number): Promise<ConsoleReadout> {
    const tab = requireTab(tabId)
    requireGrant(tab, 'console')
    recordActivity(tab.state.id, 'console', 'done')
    return {
      url: tab.state.url ?? 'about:blank',
      entries: [],
      dropped: 0,
      nextSince: since ?? 0,
      more: false,
    }
  },

  async agentCapture(
    tabId: string,
    ref?: string,
    generation?: string,
  ): Promise<CaptureOutcome> {
    const tab = requireTab(tabId)
    // 参数成对校验在授权检查之前：Rust 命令层先构造 target，参数错误不产生
    // activity，也不泄露标签是否存在授权。
    if ((ref && !generation) || (!ref && generation)) {
      throw staleRef('ref 与 generation 必须同时出现或同时缺省')
    }
    requireGrant(tab, 'capture')
    recordActivity(tab.state.id, 'capture', 'done')
    return {
      mime: 'image/png',
      data: MOCK_PNG_1X1,
      width: 1,
      height: 1,
      url: tab.state.url ?? 'about:blank',
      region: { x: 0, y: 0, width: 1, height: 1 },
      clipped: false,
    }
  },

  async agentAct(
    tabId: string,
    _generation: string,
    _ref: string | undefined,
    action: ActionRequest,
  ): Promise<ActionOutcome> {
    const tab = requireTab(tabId)
    const slug = actionSlug(action)
    requireControl(tab, slug)
    recordActivity(tab.state.id, slug, 'done')
    return { ok: true, fidelity: 'synthetic', error: null, detail: null, note: null }
  },

  async agentEval(tabId: string, code: string): Promise<EvalOutcome> {
    const tab = requireTab(tabId)
    if (!settings.toolsEnabled) {
      return evalFailure('browser_unavailable', '浏览器工具组已关闭；请让用户在设置中开启。')
    }
    if (!settings.evalEnabled) {
      return evalFailure('browser_eval_disabled', '浏览器脚本执行未开启。')
    }
    const grant = tab.state.agentGrant
    if (!grant) {
      recordActivity(tab.state.id, 'eval', 'refused')
      return evalFailure('browser_grant_required', '尚未共享给 Agent。')
    }
    if (grant.level !== 'control') {
      recordActivity(tab.state.id, 'eval', 'refused')
      return evalFailure('browser_control_required', '当前标签仅为可读，不能执行脚本。')
    }
    if (!code.trim()) {
      recordActivity(tab.state.id, 'eval', 'failed')
      return evalFailure('browser_action_failed', '代码不能为空。')
    }
    recordActivity(tab.state.id, 'eval', 'done')
    return {
      ok: true,
      kind: 'string',
      value: `浏览器开发模式不执行脚本；当前地址 ${tab.state.url ?? 'about:blank'}`,
      truncated: false,
      url: tab.state.url ?? 'about:blank',
    }
  },

  async decideEval(_requestId: string, _accept: boolean): Promise<void> {
    // mock 不产生确认请求；保留同形接口。
  },

  async getSettings(): Promise<BrowserSettings> {
    return { ...settings }
  },

  async setSettings(next: BrowserSettings): Promise<void> {
    // 保存完整对象：只传 enabled 会把工具组/默认授权/预算重置为默认值。
    settings = { ...next }
    for (const listener of settingsListeners) listener({ ...settings })
  },

  /** 订阅状态事件，返回卸载函数（与 Tauri `listen` 的返回形状一致）。 */
  onState(handler: (tab: BrowserTabState) => void): () => void {
    listeners.add(handler)
    return () => listeners.delete(handler)
  },

  onSettings(handler: (settings: BrowserSettings) => void): () => void {
    settingsListeners.add(handler)
    return () => settingsListeners.delete(handler)
  },

  onActivity(handler: (activity: BrowserActivity) => void): () => void {
    activityListeners.add(handler)
    return () => activityListeners.delete(handler)
  },

  onEvalRequest(handler: (request: EvalRequestEvent) => void): () => void {
    evalListeners.add(handler)
    return () => evalListeners.delete(handler)
  },
}
