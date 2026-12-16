// 工作区 UI 状态：打开的标签（会话/文件）、活动标签、面板开关、模型与执行模式选择。
// 标签关闭不删除会话；删除会话时同步清理标签与活动状态。

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { ExecutionMode, OpenTab } from '../types/session'

export const MODELS = [
  'GS/Qwen3-Coder-Next-FP8 · medium',
  'GS/Qwen3-Coder-Next-FP8 · large',
  'OpenCode / Claude Sonnet 5',
] as const

export const EXECUTION_MODES: { value: ExecutionMode; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'confirm', label: '需确认' },
  { value: 'plan', label: '计划模式' },
]

/** 右侧栏页签：开始 / 文件 / 变更 / 详情 / 子任务 / 浏览器 / 终端。 */
export type RightTab = 'start' | 'files' | 'changes' | 'detail' | 'subtasks' | 'browser' | 'terminal'

/** 侧栏页签实例：同一功能只开一个，但「开始」页可以反复新建。 */
export interface SidebarTab {
  id: string
  kind: RightTab
}

export const useWorkspaceStore = defineStore('workspace', () => {
  const tabs = ref<OpenTab[]>([])
  const activeTabId = ref<string | null>(null)
  const sidebarVisible = ref(true)
  /** 右侧栏默认收起，首次手动展开时显示「开始」页。 */
  const inspectorVisible = ref(false)
  let nextSidebarTabSeq = 0
  function makeSidebarTab(kind: RightTab): SidebarTab {
    nextSidebarTabSeq += 1
    return { id: `rt-${nextSidebarTabSeq}`, kind }
  }
  /** 已打开的侧栏页签（按顺序渲染）。 */
  const rightTabs = ref<SidebarTab[]>([makeSidebarTab('start')])
  /** 当前激活的侧栏页签 id。 */
  const activeRightTabId = ref<string>(rightTabs.value[0].id)
  const activeRightTab = computed(
    () => rightTabs.value.find((tab) => tab.id === activeRightTabId.value) ?? rightTabs.value[0] ?? null,
  )
  /** 当前页签的功能类型（内容区按它渲染）。 */
  const rightTab = computed<RightTab>(() => activeRightTab.value?.kind ?? 'start')
  /** 委派卡片打开的只读子会话；显示在右侧栏「子任务」页签内，不污染普通标签历史。 */
  const delegatedChildSessionId = ref<string | null>(null)
  /** 左/右栏宽度（px），拖拽分隔条调整 */
  const leftWidth = ref(260)
  const rightWidth = ref(335)
  /** 侧栏搜索框开关（侧栏隐藏时由顶栏搜索按钮联动打开） */
  const sidebarSearchOpen = ref(false)
  const selectedModel = ref<string>(MODELS[0])
  const executionMode = ref<ExecutionMode>('auto')
  const generatingSessionIds = ref<string[]>([])
  /** dirty 文件标签集合（tabId）：编辑器内容偏离加载基线，标签显示圆点 */
  const dirtyFileTabs = ref<string[]>([])

  const activeTab = computed(() => tabs.value.find((t) => t.id === activeTabId.value) ?? null)
  const activeSessionId = computed(() =>
    activeTab.value?.kind === 'session' ? (activeTab.value.sessionId ?? null) : null,
  )

  let nextHomeId = 0
  function openHome() {
    const id = `tab-home-${++nextHomeId}`
    tabs.value.push({ id, kind: 'home' })
    activeTabId.value = id
  }

  /** 仅首页首发时原位转为会话，侧栏打开已有会话不占用首页。 */
  function startHomeSession(sessionId: string) {
    const tab = activeTab.value
    if (tab?.kind !== 'home') return openSession(sessionId)
    tab.sessionId = sessionId
    tab.kind = 'session'
  }

  /** 打开会话标签（已打开则复用），并设为活动标签 */
  function openSession(sessionId: string) {
    let tab = tabs.value.find((t) => t.kind === 'session' && t.sessionId === sessionId)
    if (!tab) {
      tab = { id: `tab-ses-${sessionId}`, kind: 'session', sessionId }
      tabs.value.push(tab)
    }
    activeTabId.value = tab.id
  }

  /** 保证激活项存在；页签全部关闭时回到「无页签」状态，内容区展示默认首页。 */
  function reconcileActiveRightTab() {
    if (!rightTabs.value.length) {
      activeRightTabId.value = ''
      return
    }
    if (!rightTabs.value.some((tab) => tab.id === activeRightTabId.value)) {
      activeRightTabId.value = rightTabs.value[0].id
    }
  }

  /** 激活某个已打开的页签。 */
  function activateRightTab(id: string) {
    if (rightTabs.value.some((tab) => tab.id === id)) activeRightTabId.value = id
  }

  /**
   * 从开始页点击功能：**直接占用当前开始页标签**（开始页不再单独保留），
   * 已打开同一功能时去掉开始页并切到那个标签。
   */
  function openFeature(kind: RightTab) {
    inspectorVisible.value = true
    if (kind === 'start') return
    const active = activeRightTab.value
    const existing = rightTabs.value.find((tab) => tab.kind === kind)
    if (active?.kind === 'start') {
      if (existing) {
        rightTabs.value = rightTabs.value.filter((tab) => tab.id !== active.id)
        activeRightTabId.value = existing.id
      } else {
        active.kind = kind
      }
      reconcileActiveRightTab()
      return
    }
    if (existing) {
      activeRightTabId.value = existing.id
      return
    }
    const tab = makeSidebarTab(kind)
    rightTabs.value.push(tab)
    activeRightTabId.value = tab.id
  }

  /**
   * 程序化打开功能页签（浏览器自动展开 / 子任务详情）：不占用开始页，
   * 已打开则复用，否则追加到末尾。
   */
  function openRightTab(kind: RightTab) {
    inspectorVisible.value = true
    const existing = rightTabs.value.find((tab) => tab.kind === kind)
    if (existing) {
      activeRightTabId.value = existing.id
      return
    }
    const tab = makeSidebarTab(kind)
    rightTabs.value.push(tab)
    activeRightTabId.value = tab.id
  }

  /** 标签旁的 +：新建一个开始页标签（已有开始页则直接切过去）。 */
  function newStartTab() {
    inspectorVisible.value = true
    const existing = rightTabs.value.find((tab) => tab.kind === 'start')
    if (existing) {
      activeRightTabId.value = existing.id
      return
    }
    const tab = makeSidebarTab('start')
    rightTabs.value.push(tab)
    activeRightTabId.value = tab.id
  }

  /** 关闭页签；关闭当前页签时切到左邻或右邻，最后一个也关掉则展示默认首页。 */
  function closeRightTab(id: string) {
    const idx = rightTabs.value.findIndex((tab) => tab.id === id)
    if (idx === -1) return
    rightTabs.value.splice(idx, 1)
    if (activeRightTabId.value === id) {
      const next = rightTabs.value[idx] ?? rightTabs.value[idx - 1]
      activeRightTabId.value = next?.id ?? ''
    }
    reconcileActiveRightTab()
  }

  /** 打开子任务详情：切到「子任务」页签并展开右栏（自动打开与卡片点击共用）。 */
  function openDelegatedChild(sessionId: string) {
    delegatedChildSessionId.value = sessionId
    openRightTab('subtasks')
  }

  /** 详情 → 列表（页签与右栏保持可见）。 */
  function closeDelegatedChild() {
    delegatedChildSessionId.value = null
  }

  /** 关闭整个右侧栏；保留 rightTab，便于顶栏按钮重新打开到上次页签。 */
  function closeInspector() {
    delegatedChildSessionId.value = null
    inspectorVisible.value = false
  }

  /** 打开文件编辑标签（同路径复用） */
  function openFile(filePath: string, fileName: string, projectId: string) {
    let tab = tabs.value.find((t) => t.kind === 'file' && t.filePath === filePath)
    if (!tab) {
      tab = { id: `tab-file-${filePath}`, kind: 'file', filePath, fileName, projectId }
      tabs.value.push(tab)
    }
    activeTabId.value = tab.id
  }

  /** 关闭标签（不删除会话/文件）；关闭活动标签时切换到相邻标签；清理 dirty 标记 */
  function closeTab(tabId: string) {
    const idx = tabs.value.findIndex((t) => t.id === tabId)
    if (idx === -1) return
    tabs.value.splice(idx, 1)
    dirtyFileTabs.value = dirtyFileTabs.value.filter((t) => t !== tabId)
    if (activeTabId.value === tabId) {
      activeTabId.value = tabs.value[idx]?.id ?? tabs.value[idx - 1]?.id ?? null
    }
  }

  /** 删除会话：同步清理其标签与活动状态 */
  function forgetSession(sessionId: string) {
    tabs.value = tabs.value.filter((t) => !(t.kind === 'session' && t.sessionId === sessionId))
    if (!tabs.value.some((t) => t.id === activeTabId.value)) {
      activeTabId.value = tabs.value[0]?.id ?? null
    }
  }

  function setGenerating(id: string, generating: boolean) {
    const has = generatingSessionIds.value.includes(id)
    if (generating && !has) generatingSessionIds.value.push(id)
    if (!generating && has) {
      generatingSessionIds.value = generatingSessionIds.value.filter((s) => s !== id)
    }
  }

  function isGenerating(id: string | null | undefined): boolean {
    return !!id && generatingSessionIds.value.includes(id)
  }

  /** 设置文件标签 dirty 状态（tabId） */
  function setFileDirty(tabId: string, dirty: boolean) {
    const has = dirtyFileTabs.value.includes(tabId)
    if (dirty && !has) dirtyFileTabs.value.push(tabId)
    if (!dirty && has) dirtyFileTabs.value = dirtyFileTabs.value.filter((t) => t !== tabId)
  }

  function isFileDirty(tabId: string | null | undefined): boolean {
    return !!tabId && dirtyFileTabs.value.includes(tabId)
  }

  return {
    tabs,
    activeTabId,
    activeTab,
    activeSessionId,
    sidebarVisible,
    inspectorVisible,
    rightTabs,
    activeRightTabId,
    activeRightTab,
    rightTab,
    delegatedChildSessionId,
    leftWidth,
    rightWidth,
    sidebarSearchOpen,
    selectedModel,
    executionMode,
    generatingSessionIds,
    dirtyFileTabs,
    openHome,
    startHomeSession,
    openSession,
    openFeature,
    openRightTab,
    newStartTab,
    activateRightTab,
    closeRightTab,
    openDelegatedChild,
    closeDelegatedChild,
    closeInspector,
    openFile,
    closeTab,
    forgetSession,
    setGenerating,
    isGenerating,
    setFileDirty,
    isFileDirty,
  }
})
