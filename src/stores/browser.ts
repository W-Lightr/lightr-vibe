// 内置浏览器 store：标签投影 + 命令编排（design §9.2）。
// 约定：service 返回的状态是唯一事实来源；不做乐观更新，失败写 lastError 供 UI
// 显示一行错误。onState 订阅放在模块级，保证 HMR / 重复初始化不会叠加监听。

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  BrowserActivity,
  BrowserCommandError,
  BrowserSettings,
  BrowserTabState,
  EvalRequestEvent,
  GrantLevel,
} from '../types/browser'
import { browserErrorMessage } from '../types/browser'
import { DEFAULT_BROWSER_SETTINGS } from '../types/settings'
import { browserService } from '../services/browserService'

/** 模块级单例：同一次运行内 `browser://state` 只订阅一次。 */
let initPromise: Promise<void> | null = null
let unlisten: (() => void) | null = null
let settingsUnlisten: (() => void) | null = null
let activityUnlisten: (() => void) | null = null
let evalUnlisten: (() => void) | null = null
/** 最近一次 initialize 的 store 投影；HMR 后由新 store 接管事件。 */
let applyTarget: ((tab: BrowserTabState) => void) | null = null
let applySettingsTarget: ((settings: BrowserSettings) => void) | null = null
let applyActivityTarget: ((activity: BrowserActivity) => void) | null = null
let applyEvalTarget: ((request: EvalRequestEvent) => void) | null = null
let settingsCache: BrowserSettings = { ...DEFAULT_BROWSER_SETTINGS }
let tabsCache: BrowserTabState[] = []
/** 订阅与快照是否成功；失败时不得把 store 标成已初始化（否则设置页会用默认值覆盖磁盘）。 */
let initReady = false

/** 活动记录按 tab 分组的保留条数（design §10.2）。 */
const ACTIVITY_LIMIT = 50

export const useBrowserStore = defineStore('browser', () => {
  // state
  const enabled = ref(false)
  const tabs = ref<BrowserTabState[]>([])
  const activeTabId = ref<string | null>(null)
  /** 完整 `browser.json` 投影；`enabled` 是它的快捷别名。 */
  const settings = ref<BrowserSettings>({ ...DEFAULT_BROWSER_SETTINGS })
  /** 按 tabId 聚合的 Agent 活动；不持久化，重启/切页签后清空。 */
  const activityByTab = ref<Record<string, BrowserActivity[]>>({})
  /** 本批次结构来自 Rust 词表；前端本地异常的 slug 仅用于展示，不跨 wire。 */
  const lastError = ref<BrowserCommandError | null>(null)
  const initialized = ref(false)
  /**
   * 最近一次由状态事件**新插入**、尚未被工作区处理的标签 id。启动时的 listTabs
   * 快照合并不设置它，避免应用启动就展开右栏；工作区消费后清空，因此侧栏重新
   * 打开或组件重挂载时不会重放旧标签。
   */
  const lastAddedTabId = ref<string | null>(null)
  /** 当前等待用户回答的 eval 请求；全应用同一时刻最多一个。 */
  const pendingEvalRequest = ref<EvalRequestEvent | null>(null)
  /**
   * 「共享给 Agent」下拉菜单是否打开。菜单从工具栏向下展开，区域与原生表面
   * 重叠；子 webview 是独立 HWND，永远盖在 HTML 之上，因此打开期间必须隐藏
   * 表面，否则选项被页面遮住、点不到（与确认卡同一机制）。
   */
  const shareMenuOpen = ref(false)

  // getters
  const activeTab = computed(
    () => tabs.value.find((tab) => tab.id === activeTabId.value) ?? null,
  )
  const hasTabs = computed(() => tabs.value.length > 0)
  /** 确认卡或工具栏弹层站立期间原生表面必须隐藏，避免页面盖住它们或抢键盘焦点。 */
  const surfaceSuspended = computed(
    () => pendingEvalRequest.value !== null || shareMenuOpen.value,
  )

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
    if (index >= 0) {
      tabs.value.splice(index, 1, tab)
    } else {
      tabs.value.push(tab)
      lastAddedTabId.value = tab.id
    }
    if (!activeTabId.value) activeTabId.value = tab.id
  }

  /**
   * 取出并清空「新增标签」信号：每个标签只被消费一次。工作区无论是否展开右栏
   * 都应调用它，避免旧信号在开关变化或组件重挂载后再次触发自动展开。
   */
  function consumeLastAddedTabId(): string | null {
    const id = lastAddedTabId.value
    lastAddedTabId.value = null
    return id
  }

  /** 追加一条 Agent 活动；新记录在前，单标签最多 50 条。 */
  function recordActivity(activity: BrowserActivity): void {
    const list = activityByTab.value[activity.tabId] ?? []
    activityByTab.value[activity.tabId] = [activity, ...list].slice(0, ACTIVITY_LIMIT)
  }

  /** 当前标签的活动记录（新到旧）；组件只读。 */
  function activityFor(tabId: string): BrowserActivity[] {
    return activityByTab.value[tabId] ?? []
  }

  /** 把原生表面恢复为可见（标签已被关闭时无事可做）。 */
  function restoreSurface(tabId: string): Promise<void> {
    if (!tabs.value.some((tab) => tab.id === tabId)) return Promise.resolve()
    return browserService.setVisible(tabId, true).catch((err) => reportError(err))
  }

  /**
   * 工具栏弹层（当前只有「共享给 Agent」）开合：打开即挂起原生表面，
   * 关闭后由 `BrowserSurfaceHost` 重新测量并恢复。
   */
  function setShareMenuOpen(open: boolean): void {
    shareMenuOpen.value = open
  }

  /**
   * 收到逐条确认请求：占住确认卡、切到该标签并立刻隐藏原生表面。
   * 请求是宿主单槽的，正常不会重叠；这里仍防御性地收起上一个。
   */
  function applyEvalRequest(request: EvalRequestEvent): void {
    const previous = pendingEvalRequest.value
    if (previous && previous.requestId !== request.requestId) {
      void restoreSurface(previous.tabId)
    }
    // 确认卡与共享菜单不会同时存在：后者先收起，避免两层遮罩竞争。
    shareMenuOpen.value = false
    pendingEvalRequest.value = request
    if (tabs.value.some((tab) => tab.id === request.tabId)) activateTab(request.tabId)
    void browserService.setVisible(request.tabId, false).catch((err) => reportError(err))
  }

  /**
   * 回答当前确认。先清空本地单槽让卡片立刻消失，再通知 Rust；
   * 命令失败（例如请求已超时）不再打扰用户，Rust 侧已按拒绝处理。
   */
  async function decideEval(accept: boolean): Promise<void> {
    const request = pendingEvalRequest.value
    if (!request) return
    pendingEvalRequest.value = null
    await restoreSurface(request.tabId)
    try {
      await browserService.decideEval(request.requestId, accept)
    } catch {
      // 未知/已超时的 requestId 是预期竞态，静默即可。
    }
  }

  /** 面板关闭或标签消失时丢弃确认卡；不代用户回答，Rust 会按超时拒绝。 */
  function clearEvalRequest(): void {
    pendingEvalRequest.value = null
  }

  /**
   * 首次初始化：先订阅事件，再并行读开关与标签快照。list 只补缺失项，
   * 避免订阅后已到达的较新状态被快照覆盖。重复调用复用同一 Promise。
   */
  function initialize(): Promise<void> {
    applyTarget = applyState
    applySettingsTarget = applySettings
    applyActivityTarget = recordActivity
    applyEvalTarget = applyEvalRequest
    let pending = initPromise
    if (!pending) {
      pending = (async () => {
        // 状态 / 开关 / 活动 / eval 确认事件各订阅一次（模块级单例，HMR 不叠加）。
        ;[unlisten, settingsUnlisten, activityUnlisten, evalUnlisten] = await Promise.all([
          browserService.onState((tab) => applyTarget?.(tab)),
          browserService.onSettings((next) => applySettingsTarget?.(next)),
          browserService.onActivity((activity) => applyActivityTarget?.(activity)),
          browserService.onEvalRequest((request) => applyEvalTarget?.(request)),
        ])
        const [nextSettings, nextTabs] = await Promise.all([
          browserService
            .getSettings()
            .catch(() => ({ ...DEFAULT_BROWSER_SETTINGS })),
          browserService.listTabs().catch(() => [] as BrowserTabState[]),
        ])
        settingsCache = nextSettings
        tabsCache = nextTabs
        initReady = true
      })().catch((err) => {
        // 订阅失败允许下次重试；不让调用方出现未处理拒绝。
        initReady = false
        initPromise = null
        applyTarget = null
        applySettingsTarget = null
        applyActivityTarget = null
        applyEvalTarget = null
        fail(err)
      })
      initPromise = pending
    }
    return pending.then(() => {
      if (!initReady) return
      settings.value = { ...settingsCache }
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
    if (pendingEvalRequest.value?.tabId === tabId) clearEvalRequest()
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
   * 应用一次完整设置快照。设置窗口与工作区是两个 webview、两个 store，
   * 关闭总开关时隐藏全部标签但保留数组（整体隐藏，不销毁进程）。
   */
  function applySettings(next: BrowserSettings): void {
    settingsCache = { ...next }
    settings.value = { ...next }
    enabled.value = next.enabled
    if (!next.enabled) {
      clearEvalRequest()
      for (const tab of tabs.value) {
        void browserService.setVisible(tab.id, false).catch(() => {})
      }
    }
  }

  /**
   * 局部更新设置：合并完整对象后写盘（绝不只写 patch，否则 Rust 侧会
   * 用 serde 默认值覆盖未传字段）。失败不改本地状态。
   */
  async function updateSettings(patch: Partial<BrowserSettings>): Promise<void> {
    lastError.value = null
    const next: BrowserSettings = { ...settings.value, ...patch }
    try {
      await browserService.setSettings(next)
    } catch (err) {
      throw fail(err)
    }
    applySettings(next)
    // 回读落盘结果（其他窗口可能并发写入），以 Rust 为准。
    const saved = await browserService.getSettings().catch(() => next)
    settingsCache = { ...saved }
    settings.value = { ...saved }
    enabled.value = saved.enabled
  }

  /** 兼容旧调用点：总开关就是完整设置里的一个字段。 */
  async function setEnabled(value: boolean): Promise<void> {
    await updateSettings({ enabled: value })
  }

  /**
   * 设置/撤销标签共享级别；以命令返回的 `BrowserTabState` 为准，不乐观更新。
   * 失败时抛出 Error，由组件用 `browserErrorMessage` 展示。
   */
  async function setAgentGrant(tabId: string, level: GrantLevel): Promise<BrowserTabState> {
    lastError.value = null
    try {
      const tab = await browserService.agentGrant(tabId, level)
      applyState(tab)
      return tab
    } catch (err) {
      throw fail(err)
    }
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
    settings,
    activityByTab,
    lastError,
    initialized,
    lastAddedTabId,
    pendingEvalRequest,
    surfaceSuspended,
    shareMenuOpen,
    setShareMenuOpen,
    consumeLastAddedTabId,
    initialize,
    activateTab,
    openTab,
    closeTab,
    navigate,
    reload,
    stop,
    goBack,
    goForward,
    recordActivity,
    activityFor,
    setAgentGrant,
    decideEval,
    clearEvalRequest,
    updateSettings,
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
  if (activityUnlisten) {
    activityUnlisten()
    activityUnlisten = null
  }
  if (evalUnlisten) {
    evalUnlisten()
    evalUnlisten = null
  }
  initPromise = null
  initReady = false
  applyTarget = null
  applySettingsTarget = null
  applyActivityTarget = null
  applyEvalTarget = null
}

// 模块热替换时先退订旧监听，新模块会重新订阅，避免 `browser://*` 监听叠加。
if (import.meta.hot) {
  import.meta.hot.dispose(() => disposeBrowserStore())
}
