<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, watch } from 'vue'
import { Bot, Compass, FolderOpen, GitBranch, Globe, Info, Plus, SquareTerminal, X } from 'lucide-vue-next'
import type { Session } from '../../../types/session'
import { useBrowserStore } from '../../../stores/browser'
import { useDelegationStore } from '../../../stores/delegation'
import { useSessionStore } from '../../../stores/session'
import { useWorkspaceStore, type RightTab } from '../../../stores/workspace'
import FilesTree from './FilesTree.vue'
import SidebarHome from './SidebarHome.vue'
import SessionInspector from './SessionInspector.vue'
import DelegationTaskList from './DelegationTaskList.vue'
import DelegatedChildView from './DelegatedChildView.vue'
import BrowserPanel from './browser/BrowserPanel.vue'
import EditorLoading from './EditorLoading.vue'
import TerminalLoading from './TerminalLoading.vue'
import AsyncPanelError from './AsyncPanelError.vue'
import { loadDiffViewer, loadTerminal } from '../lazyWorkspace'

const props = defineProps<{ session: Session | null }>()

const workspace = useWorkspaceStore()
const sessionStore = useSessionStore()
const delegation = useDelegationStore()
const browser = useBrowserStore()

// 变更页签内含 Monaco：异步加载，避免工作区首屏静态拉入编辑器核心。
const DiffViewer = defineAsyncComponent({
  loader: loadDiffViewer,
  loadingComponent: EditorLoading,
  errorComponent: AsyncPanelError,
  delay: 0,
  timeout: 30_000,
})
// 终端含 xterm：首次切到该页签才加载；KeepAlive 保留会话与滚动缓冲。
const TerminalView = defineAsyncComponent({
  loader: loadTerminal,
  loadingComponent: TerminalLoading,
  errorComponent: AsyncPanelError,
  delay: 0,
  timeout: 30_000,
})

/** 正在查看的子任务详情（来自拆出的子会话抽屉）。 */
const childSession = computed(() => sessionStore.get(workspace.delegatedChildSessionId))

/** 当前活动会话派生的子任务数（R6：只统计当前会话，详情态也沿用该计数）。 */
const subtaskCount = computed(() => {
  const id = props.session?.id
  if (!id) return 0
  return delegation.records.filter((record) => record.parentSessionId === id).length
})
const hasSubtasks = computed(() => subtaskCount.value > 0)
/** 有记录或正在看详情时才出现「子任务」页签（R2）。 */
const showSubtasks = computed(() => hasSubtasks.value || !!childSession.value)

/** 每个功能页签的图标与名称（只渲染已打开的页签）。 */
const TAB_META: Record<RightTab, { label: string; icon: typeof Info }> = {
  start: { label: '开始', icon: Compass },
  files: { label: '文件', icon: FolderOpen },
  changes: { label: '变更', icon: GitBranch },
  detail: { label: '详情', icon: Info },
  subtasks: { label: '子任务', icon: Bot },
  browser: { label: '浏览器', icon: Globe },
  terminal: { label: '终端', icon: SquareTerminal },
}

const tabs = computed(() =>
  workspace.rightTabs.map((tab) => ({
    ...TAB_META[tab.kind],
    id: tab.id,
    kind: tab.kind,
    count: tab.kind === 'subtasks' ? subtaskCount.value || undefined : undefined,
  })),
)

/** 页签是否仍然可用：浏览器开关关闭 / 子任务记录清空后就不再出现。 */
function isTabAvailable(tab: RightTab): boolean {
  if (tab === 'browser') return browser.enabled
  if (tab === 'subtasks') return showSubtasks.value
  return true
}

// 功能入口失效时收起对应页签；当前页签被关掉则由 store 切到相邻/新建开始页。
watch(
  [() => workspace.activeRightTabId, () => browser.enabled, showSubtasks],
  () => {
    for (const tab of [...workspace.rightTabs]) {
      if (!isTabAvailable(tab.kind)) workspace.closeRightTab(tab.id)
    }
  },
  { immediate: true },
)

/** 右栏常驻挂载：这里初始化一次，开关与既有标签在应用启动时开始加载。 */
onMounted(() => {
  void browser.initialize()
})

// eval 逐条确认：确认卡住在浏览器页签内，必须先把右栏和页签切过去，
// 否则卡片无处渲染而原生表面仍可见。设置未开启浏览器时保持原页签。
watch(
  () => browser.pendingEvalRequest,
  (request) => {
    if (!request || !browser.enabled) return
    workspace.openRightTab('browser')
  },
)
</script>

<template>
  <aside class="flex h-full w-full flex-col border-l border-line bg-white">
    <!-- 页签：开始页被功能占用后，+ 可再新建一个开始页 -->
    <div class="sidetabs flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-2">
      <div
        v-for="t in tabs"
        :key="t.id"
        class="flex h-7 shrink-0 items-center rounded-md"
        :class="workspace.activeRightTabId === t.id ? 'bg-blue-50 text-blue-600' : 'text-neutral-500 hover:bg-surface-hover'"
      >
        <button
          class="flex h-7 cursor-pointer items-center gap-1 rounded-md pl-1.5 pr-1 text-body-sm font-medium whitespace-nowrap"
          @click="workspace.activateRightTab(t.id)"
        >
          <component :is="t.icon" class="h-3.5 w-3.5" />
          {{ t.label }}
          <span
            v-if="t.count"
            class="rounded-full px-1 text-micro tabular-nums"
            :class="workspace.activeRightTabId === t.id ? 'bg-blue-100 text-blue-600' : 'bg-neutral-100 text-neutral-500'"
          >
            {{ t.count }}
          </span>
        </button>
        <button
          class="mr-1 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-neutral-200/70"
          title="关闭页签"
          @click="workspace.closeRightTab(t.id)"
        >
          <X class="h-3 w-3" />
        </button>
      </div>

      <!-- 新建开始页 -->
      <button
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-500 hover:bg-surface-hover hover:text-neutral-700"
        title="新建开始页"
        @click="workspace.newStartTab()"
      >
        <Plus class="h-3.5 w-3.5" />
      </button>
    </div>

    <div class="min-h-0 flex-1">
      <SidebarHome v-if="workspace.rightTab === 'start'" />
      <template v-else-if="workspace.rightTab === 'subtasks'">
        <DelegatedChildView v-if="childSession" :session="childSession" />
        <DelegationTaskList v-else-if="session" :parent-session-id="session.id" />
        <p v-else class="p-4 text-body-sm text-neutral-500">当前没有活动会话</p>
      </template>
      <BrowserPanel v-else-if="workspace.rightTab === 'browser' && browser.enabled" />
      <FilesTree v-else-if="workspace.rightTab === 'files'" />
      <DiffViewer v-else-if="workspace.rightTab === 'changes'" />
      <SessionInspector v-else-if="workspace.rightTab === 'detail' && session" :session="session" />
      <p v-else-if="workspace.rightTab === 'detail'" class="p-4 text-body-sm text-neutral-500">
        当前没有活动会话
      </p>
      <!-- 终端：KeepAlive 保留 shell 与滚动缓冲，切页签不杀进程 -->
      <KeepAlive>
        <TerminalView v-if="workspace.rightTab === 'terminal'" />
      </KeepAlive>
    </div>
  </aside>
</template>

<style scoped>
/* 页签可横向滚动但不显示滚动条，避免右栏出现第二条视觉线 */
.sidetabs {
  scrollbar-width: none;
}
.sidetabs::-webkit-scrollbar {
  display: none;
}
</style>
