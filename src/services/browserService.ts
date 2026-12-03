// 浏览器服务层：browser_* 命令 invoke 与 `browser://state` listen 的唯一入口
// （tauri-bridge spec §2：组件与 store 都不直接 invoke）。
// isTauri() 双通道：Tauri 走 Rust 原生表面；浏览器 dev 走 browserMock。

import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  BROWSER_ACTIVITY_EVENT,
  BROWSER_EVAL_REQUEST_EVENT,
  BROWSER_SETTINGS_EVENT,
  BROWSER_STATE_EVENT,
  type ActionOutcome,
  type ActionRequest,
  type Bounds,
  type BrowserActivity,
  type BrowserSettings,
  type BrowserStatePayload,
  type BrowserTabState,
  type CaptureOutcome,
  type ConsoleReadout,
  type EvalOutcome,
  type EvalRequestEvent,
  type GrantLevel,
  type PageSnapshot,
  type TabKind,
} from '../types/browser'
import { DEFAULT_BROWSER_SETTINGS } from '../types/settings'
import { isTauri } from '../utils/isTauri'
import { browserMock } from './browserMock'

interface OpenTabArgs {
  url?: string
  kind?: TabKind
}

export const browserService = {
  /** 新建标签；不传 url 时是 blank 起始页。 */
  async openTab(args: OpenTabArgs = {}): Promise<BrowserTabState> {
    if (!isTauri()) return browserMock.openTab(args)
    return invoke<BrowserTabState>('browser_open_tab', {
      url: args.url ?? null,
      profileId: null,
      kind: args.kind ?? null,
    })
  },

  /** 关闭标签；对不存在的标签幂等成功。 */
  async close(tabId: string): Promise<void> {
    if (!isTauri()) return browserMock.close(tabId)
    await invoke('browser_close', { tabId })
  },

  /** 应用逻辑像素边界；zoom 本批次恒为 null。 */
  async setBounds(tabId: string, bounds: Bounds, zoom: number | null): Promise<void> {
    if (!isTauri()) return browserMock.setBounds(tabId, bounds, zoom)
    await invoke('browser_set_bounds', { tabId, bounds, zoom })
  },

  async setVisible(tabId: string, visible: boolean): Promise<void> {
    if (!isTauri()) return browserMock.setVisible(tabId, visible)
    await invoke('browser_set_visible', { tabId, visible })
  },

  async navigate(tabId: string, url: string): Promise<BrowserTabState> {
    if (!isTauri()) return browserMock.navigate(tabId, url)
    return invoke<BrowserTabState>('browser_navigate', { tabId, url })
  },

  async reload(tabId: string): Promise<void> {
    if (!isTauri()) return browserMock.reload(tabId)
    await invoke('browser_reload', { tabId })
  },

  async stop(tabId: string): Promise<void> {
    if (!isTauri()) return browserMock.stop(tabId)
    await invoke('browser_stop', { tabId })
  },

  async goBack(tabId: string): Promise<void> {
    if (!isTauri()) return browserMock.goBack(tabId)
    await invoke('browser_go_back', { tabId })
  },

  async goForward(tabId: string): Promise<void> {
    if (!isTauri()) return browserMock.goForward(tabId)
    await invoke('browser_go_forward', { tabId })
  },

  async listTabs(): Promise<BrowserTabState[]> {
    if (!isTauri()) return browserMock.listTabs()
    return invoke<BrowserTabState[]>('browser_list_tabs')
  },

  async getState(tabId: string): Promise<BrowserTabState> {
    if (!isTauri()) return browserMock.getState(tabId)
    return invoke<BrowserTabState>('browser_get_state', { tabId })
  },

  async openDevtools(tabId: string): Promise<void> {
    if (!isTauri()) return browserMock.openDevtools(tabId)
    await invoke('browser_open_devtools', { tabId })
  },

  /**
   * 读取开关。Rust 侧读盘失败时返回默认关闭；invoke 本身失败（例如非 Windows
   * 目标没有这些命令）也按默认值兜底，避免右栏初始化中断。
   */
  async getSettings(): Promise<BrowserSettings> {
    if (!isTauri()) return browserMock.getSettings()
    try {
      return await invoke<BrowserSettings>('browser_settings_get')
    } catch {
      return { ...DEFAULT_BROWSER_SETTINGS }
    }
  },

  async setSettings(settings: BrowserSettings): Promise<void> {
    if (!isTauri()) return browserMock.setSettings(settings)
    await invoke('browser_settings_set', { settings })
  },

  /**
   * 设置/撤销 Agent 共享级别。拒绝时 invoke 以 `"slug: message"` 字符串 reject，
   * 由 `browserErrorMessage` 统一转成中文。命令只注册给前端 UI，MCP 不可调用。
   */
  async agentGrant(tabId: string, level: GrantLevel): Promise<BrowserTabState> {
    if (!isTauri()) return browserMock.agentGrant(tabId, level)
    return invoke<BrowserTabState>('browser_agent_grant', { tabId, level })
  },

  /** 读取 aria 快照；`maxChars` 缺省由 Rust 用设置里的预算。 */
  async agentSnapshot(tabId: string, maxChars?: number): Promise<PageSnapshot> {
    if (!isTauri()) return browserMock.agentSnapshot(tabId, maxChars)
    return invoke<PageSnapshot>('browser_agent_snapshot', {
      tabId,
      maxChars: maxChars ?? null,
    })
  },

  /** 读取当前文档的 console 缓冲；`since=0` 表示全部。 */
  async agentConsole(tabId: string, since?: number): Promise<ConsoleReadout> {
    if (!isTauri()) return browserMock.agentConsole(tabId, since)
    return invoke<ConsoleReadout>('browser_agent_console', {
      tabId,
      since: since ?? null,
    })
  },

  /** 截图：不带 ref 截视口；带 ref 时 `generation` 必须同批。 */
  async agentCapture(
    tabId: string,
    ref?: string,
    generation?: string,
  ): Promise<CaptureOutcome> {
    if (!isTauri()) return browserMock.agentCapture(tabId, ref, generation)
    return invoke<CaptureOutcome>('browser_agent_capture', {
      tabId,
      ref: ref ?? null,
      generation: generation ?? null,
    })
  },

  /**
   * 执行一次 Agent 动作。业务失败仍是正常返回（`ok:false` + slug），
   * 只有命令本身不可用才 reject。
   */
  async agentAct(
    tabId: string,
    generation: string,
    ref: string | undefined,
    action: ActionRequest,
  ): Promise<ActionOutcome> {
    if (!isTauri()) return browserMock.agentAct(tabId, generation, ref, action)
    return invoke<ActionOutcome>('browser_agent_act', {
      tabId,
      generation,
      ref: ref ?? null,
      action,
    })
  },

  /** 在页面主世界执行函数体代码；门禁失败同样以 `EvalOutcome` 返回。 */
  async agentEval(tabId: string, code: string): Promise<EvalOutcome> {
    if (!isTauri()) return browserMock.agentEval(tabId, code)
    return invoke<EvalOutcome>('browser_agent_eval', { tabId, code })
  },

  /** 回答一次逐条确认；未知/已超时的 requestId 静默成功。 */
  async decideEval(requestId: string, accept: boolean): Promise<void> {
    if (!isTauri()) return browserMock.decideEval(requestId, accept)
    await invoke('browser_eval_decide', { requestId, accept })
  },

  /**
   * 订阅 `browser://state`，返回卸载函数。store 用模块级 initPromise 保证只订阅一次。
   */
  async onState(handler: (tab: BrowserTabState) => void): Promise<UnlistenFn> {
    if (!isTauri()) return browserMock.onState(handler)
    return listen<BrowserStatePayload>(BROWSER_STATE_EVENT, (event) => handler(event.payload.tab))
  },

  /** 订阅开关变化（设置窗口 → 工作区右栏）；返回卸载函数。 */
  async onSettings(handler: (settings: BrowserSettings) => void): Promise<UnlistenFn> {
    if (!isTauri()) return browserMock.onSettings(handler)
    return listen<BrowserSettings>(BROWSER_SETTINGS_EVENT, (event) => handler(event.payload))
  },

  /**
   * 订阅 Agent 读取活动。模块内不缓存 listen：单例由 store 的模块级
   * `initPromise` / HMR dispose 保证，避免开发期重复监听。
   */
  async onActivity(handler: (activity: BrowserActivity) => void): Promise<UnlistenFn> {
    if (!isTauri()) return browserMock.onActivity(handler)
    return listen<BrowserActivity>(BROWSER_ACTIVITY_EVENT, (event) => handler(event.payload))
  },

  /** 订阅 eval 逐条确认请求；返回卸载函数。 */
  async onEvalRequest(handler: (request: EvalRequestEvent) => void): Promise<UnlistenFn> {
    if (!isTauri()) return browserMock.onEvalRequest(handler)
    return listen<EvalRequestEvent>(BROWSER_EVAL_REQUEST_EVENT, (event) => handler(event.payload))
  },
}
