<script setup lang="ts">
// 右栏「开始」页：把侧栏功能以卡片形式列出，点击切到对应页签。
// 新会话 / 新项目入口不在这里伪造，只展示已有能力。
import { computed } from 'vue'
import { Bot, Compass, FolderOpen, GitBranch, Globe, SquareTerminal } from 'lucide-vue-next'
import { useBrowserStore } from '../../../stores/browser'
import { useDelegationStore } from '../../../stores/delegation'
import { useWorkspaceStore, type RightTab } from '../../../stores/workspace'
import { prefetchTerminal } from '../lazyWorkspace'

const workspace = useWorkspaceStore()
const browser = useBrowserStore()
const delegation = useDelegationStore()

/** 与右栏一致：当前会话有子任务记录才出现「子任务」页签。 */
const hasSubtasks = computed(() => {
  const id = workspace.activeSessionId
  if (!id) return false
  return delegation.records.some((record) => record.parentSessionId === id)
})

interface Entry {
  tab: RightTab
  label: string
  icon: typeof Compass
  iconClass: string
}

function go(entry: Entry): void {
  workspace.openFeature(entry.tab)
}

const entries: Entry[] = [
  { tab: 'files', label: '工作区文件', icon: FolderOpen, iconClass: 'text-amber-500' },
  { tab: 'terminal', label: '新建终端', icon: SquareTerminal, iconClass: 'text-blue-500' },
  { tab: 'changes', label: 'Git 变更', icon: GitBranch, iconClass: 'text-rose-500' },
  { tab: 'browser', label: '浏览器', icon: Globe, iconClass: 'text-sky-500' },
  { tab: 'subtasks', label: '子智能体', icon: Bot, iconClass: 'text-violet-500' },
]

function isDisabled(entry: Entry): boolean {
  if (entry.tab === 'browser') return !browser.enabled
  if (entry.tab === 'subtasks') return !hasSubtasks.value
  return false
}

function hintOf(entry: Entry): string | undefined {
  if (entry.tab === 'browser' && !browser.enabled) return '浏览器未开启，请到设置里打开'
  if (entry.tab === 'subtasks' && !hasSubtasks.value) return '当前会话还没有子任务'
  return undefined
}
</script>

<template>
  <div class="flex h-full flex-col overflow-y-auto px-3 py-4">
    <div class="my-auto flex flex-col gap-2.5">
      <!-- 居中标志 -->
      <div class="mb-3 flex justify-center">
        <span class="flex h-12 w-12 items-center justify-center rounded-full border border-line bg-white text-neutral-300 shadow-elev-1">
          <Compass class="h-6 w-6" />
        </span>
      </div>

      <button
        v-for="entry in entries"
        :key="entry.tab"
        class="flex w-full items-center gap-2.5 rounded-xl border border-line bg-white px-3 py-2.5 text-left text-body-sm font-medium text-neutral-700 transition-colors"
        :class="isDisabled(entry) ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:border-line-strong hover:bg-surface-hover'"
        :disabled="isDisabled(entry)"
        :title="hintOf(entry)"
        @pointerenter="entry.tab === 'terminal' && prefetchTerminal()"
        @click="go(entry)"
      >
        <component :is="entry.icon" class="h-4 w-4 shrink-0" :class="entry.iconClass" />
        <span class="min-w-0 flex-1 truncate">{{ entry.label }}</span>
      </button>
    </div>
  </div>
</template>
