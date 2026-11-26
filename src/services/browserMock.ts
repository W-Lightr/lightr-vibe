// 浏览器 mock：非 Tauri（`pnpm dev`）下与真实命令同形的内存实现。
// 不做真实网络、不占原生表面；只用定时器模拟「加载开始 → 结束」的状态事件，
// 让右栏 UI、多标签与地址栏能在浏览器里演示。
//
// 地址策略在这里只做近似（真实判定在 Rust 的 policy.rs）：mock 存在的意义是
// 开发期 UI 可用，不作为安全边界。

import type { Bounds, BrowserCommandError, BrowserSettings, BrowserTabState, TabKind } from '../types/browser'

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

const tabs = new Map<string, MockTab>()
const listeners = new Set<(tab: BrowserTabState) => void>()
const settingsListeners = new Set<(settings: BrowserSettings) => void>()
let seq = 0
let settings: BrowserSettings = { enabled: false }

function badAddress(message: string): BrowserCommandError {
  return { slug: 'browser_bad_address', message }
}

function noSuchTab(tabId: string): BrowserCommandError {
  return { slug: 'browser_no_such_tab', message: `标签 ${tabId} 不存在` }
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
  tab.state.url = entry
  tab.state.origin = originOf(entry)
  tab.state.kind = entry === 'about:blank' ? 'blank' : 'page'
  tab.state.loading = true
  tab.state.canGoBack = tab.index > 0
  tab.state.canGoForward = tab.index < tab.history.length - 1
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

  async getSettings(): Promise<BrowserSettings> {
    return { ...settings }
  },

  async setSettings(next: BrowserSettings): Promise<void> {
    settings = { enabled: next.enabled }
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
}
