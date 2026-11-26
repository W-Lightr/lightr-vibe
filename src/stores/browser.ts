// 内置浏览器 store：标签投影 + 命令编排（design §9.2）。
// 约定：service 返回的状态是唯一事实来源；不做乐观更新，失败写 lastError 供 UI
// 显示一行错误。onState 订阅放在模块级，保证 HMR / 重复初始化不会叠加监听。

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { BrowserCommandError, BrowserSettings, BrowserTabState } from '../types/browser'
import { browserErrorMessage } from '../types/browser'
import { browserService } from '../services/browserService'

/** 模块级单例：同一次运行内 `browser://state` 只订阅一次。 */
let initPromise: Promise<void> | null = null
let unlisten: (() => void) | null = null
let settingsUnlisten: (() => void) | null = null
/** 最近一次 initialize 的 store 投影；HMR 后由新 store 接管事件。 */
let applyTarget: ((tab: BrowserTabState) => void) | null = null
let applySettingsTarget: ((settings: BrowserSettings) => void) | null = null
let settingsCache: BrowserSettings = { enabled: false }
let tabsCache: BrowserTabState[] = []

export const useBrowserStore = defineStore('browser', () => {
  // state
  const enabled = ref(false)
  const tabs = ref<BrowserTabState[]>([])
  const activeTabId = ref<string | null>(null)
  /** 本批次结构来自 Rust 词表；前端本地异常的 slug 仅用于展示，不跨 wire。 */
  const lastError = ref<BrowserCommandError | null>(null)
  const initialized = ref(false)

  // getters
  const activeTab = computed(
    () => tabs.value.find((tab) => tab.id === activeTabId.value) ?? null,
  )
  const hasTabs = computed(() => tabs.value.length > 0)

  function fail(err: unknown): Error {
    const text = browserErrorMessage(err)
    const slug =
      err && typeof err === 'object' && 'slug' in err && typeof (err as { slug?: unknown }).slug === 'string'
        ? (err as { slug: string }).slug
        : 'browser_error'
    lastError.value = { slug, message: text }
    return new Error(text)
  }

  /** 把一次状态快照并入列表：存在则替换，不存在则追加。 */
  function applyState(tab: BrowserTabState): void {
    const index = tabs.value.findIndex((item) => item.id === tab.id)
    if (index >= 0) tabs.value.splice(index, 1, tab)
    else tabs.value.push(tab)
    if (!activeTabId.value) activeTabId.value = tab.id
  }

  /**
   * 首次初始化：先订阅事件，再并行读开关与标签快照。list 只补缺失项，
   * 避免订阅后已到达的较新状态被快照覆盖。重复调用复用同一 Promise。
   */
  function initialize(): Promise<void> {
    applyTarget = applyState
    applySettingsTarget = applySettings
    let pending = initPromise
    if (!pending) {
      pending = (async () => {
        // 状态事件与开关事件各订阅一次（模块级单例，HMR 不叠加）。
        ;[unlisten, settingsUnlisten] = await Promise.all([
          browserService.onState((tab) => applyTarget?.(tab)),
          browserService.onSettings((next) => applySettingsTarget?.(next)),
        ])
        const [nextSettings, nextTabs] = await Promise.all([
          browserService.getSettings().catch(() => ({ enabled: false })),
          browserService.listTabs().catch(() => [] as BrowserTabState[]),
        ])
        settingsCache = nextSettings
        tabsCache = nextTabs
      })().catch((err) => {
        // 订阅失败允许下次重试；不让调用方出现未处理拒绝。
        initPromise = null
        applyTarget = null
        applySettingsTarget = null
        fail(err)
      })
      initPromise = pending
    }
    return pending.then(() => {
      enabled.value = settingsCache.enabled
      for (const tab of tabsCache) {
        if (!tabs.value.some((item) => item.id === tab.id)) tabs.value.push(tab)
      }
      initialized.value = true
    })
  }

  /** 切换活动标签：先隐藏旧标签，再设置新标签（同一时刻最多一个原生表面可见）。 */
  function activateTab(tabId: string): void {
    if (tabId === activeTabId.value) return
    const previous = activeTabId.value
    // 先发起旧标签隐藏，再切活动标签：避免两个原生表面短暂同时可见。
    if (previous) void browserService.setVisible(previous, false).catch((err) => reportError(err))
    activeTabId.value = tabId
  }

  /** 打开标签；失败写 lastError。 */
  async function openTab(url?: string): Promise<void> {
    lastError.value = null
    try {
      const tab = await browserService.openTab(url ? { url } : {})
      applyState(tab)
      activateTab(tab.id)
    } catch (err) {
      fail(err)
    }
  }

  /** 关闭标签；活动标签关闭后选相邻标签，最后一个关闭后回到空状态。 */
  async function closeTab(tabId: string): Promise<void> {
    lastError.value = null
    try {
      await browserService.close(tabId)
    } catch (err) {
      fail(err)
    }
    const index = tabs.value.findIndex((tab) => tab.id === tabId)
    if (index === -1) return
    const wasActive = activeTabId.value === tabId
    tabs.value.splice(index, 1)
    if (!wasActive) return
    activeTabId.value = tabs.value[index]?.id ?? tabs.value[index - 1]?.id ?? null
  }

  /** 地址栏导航；地址策略由 Rust 判定，失败只显示错误行。 */
  async function navigate(input: string): Promise<void> {
    const tabId = activeTabId.value
    if (!tabId) return
    lastError.value = null
    try {
      applyState(await browserService.navigate(tabId, input))
    } catch (err) {
      fail(err)
    }
  }

  function setLocalLoading(tabId: string, loading: boolean): void {
    const index = tabs.value.findIndex((tab) => tab.id === tabId)
    if (index < 0) return
    tabs.value.splice(index, 1, { ...tabs.value[index], loading })
  }

  /** 刷新 / 前进 / 后退先本地置 loading，随后由事件校正。 */
  async function reload(): Promise<void> {
    const tabId = activeTabId.value
    if (!tabId) return
    lastError.value = null
    setLocalLoading(tabId, true)
    try {
      await browserService.reload(tabId)
    } catch (err) {
      fail(err)
    }
  }

  async function stop(): Promise<void> {
    const tabId = activeTabId.value
    if (!tabId) return
    lastError.value = null
    setLocalLoading(tabId, false)
    try {
      await browserService.stop(tabId)
    } catch (err) {
      fail(err)
    }
  }

  async function goBack(): Promise<void> {
    const tabId = activeTabId.value
    if (!tabId) return
    lastError.value = null
    setLocalLoading(tabId, true)
    try {
      await browserService.goBack(tabId)
    } catch (err) {
      fail(err)
    }
  }

  async function goForward(): Promise<void> {
    const tabId = activeTabId.value
    if (!tabId) return
    lastError.value = null
    setLocalLoading(tabId, true)
    try {
      await browserService.goForward(tabId)
    } catch (err) {
      fail(err)
    }
  }

  /**
   * 应用一次开关快照。设置窗口与工作区是两个 webview、两个 store，
   * 关闭时隐藏全部标签但保留数组（整体隐藏，不销毁进程）。
   */
  function applySettings(next: BrowserSettings): void {
    settingsCache = next
    enabled.value = next.enabled
    if (!next.enabled) {
      for (const tab of tabs.value) {
        void browserService.setVisible(tab.id, false).catch(() => {})
      }
    }
  }

  /** 写入开关；写盘成功后由 Rust 广播事件，本窗口事件回环幂等。 */
  async function setEnabled(value: boolean): Promise<void> {
    lastError.value = null
    try {
      await browserService.setSettings({ enabled: value })
    } catch (err) {
      throw fail(err)
    }
    applySettings({ enabled: value })
  }

  /** 供 surface host 上报命令失败（bounds / visible），复用同一错误行。 */
  function reportError(err: unknown): void {
    fail(err)
  }

  function clearError(): void {
    lastError.value = null
  }

  return {
    enabled,
    tabs,
    activeTabId,
    activeTab,
    hasTabs,
    lastError,
    initialized,
    initialize,
    activateTab,
    openTab,
    closeTab,
    navigate,
    reload,
    stop,
    goBack,
    goForward,
    setEnabled,
    reportError,
    clearError,
  }
})

/** 预留的卸载入口（测试/HMR 用）：释放事件订阅。正常运行期不调用。 */
export function disposeBrowserStore(): void {
  if (unlisten) {
    unlisten()
    unlisten = null
  }
  if (settingsUnlisten) {
    settingsUnlisten()
    settingsUnlisten = null
  }
  initPromise = null
  applyTarget = null
  applySettingsTarget = null
}

// 模块热替换时先退订旧监听，新模块会重新订阅，避免 `browser://*` 监听叠加。
if (import.meta.hot) {
  import.meta.hot.dispose(() => disposeBrowserStore())
}
