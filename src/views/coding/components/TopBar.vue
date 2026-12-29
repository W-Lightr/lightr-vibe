<script setup lang="ts">
import {
  ArrowUpCircle,
  LoaderCircle,
  Minus,
  Square,
  X,
  Plus,
  PanelRight,
  PanelLeftOpen,
  Search,
  ListTodo,
} from 'lucide-vue-next'
import { inject } from 'vue'
import { updatePanelKey } from '../../../components/updatePanelKey'
import { useRouter } from 'vue-router'
import SessionTabs from './SessionTabs.vue'
import WorkbenchMenu from '../../../components/WorkbenchMenu.vue'
import { useWorkspaceStore } from '../../../stores/workspace'
import { getAppWindow } from '../../../utils/window'

const router = useRouter()
const updatePanel = inject(updatePanelKey, null)
const workspace = useWorkspaceStore()
// 浏览器 dev 环境为 null：窗口三键隐藏（tauri-bridge gotcha：getCurrentWindow 会抛错）
const appWindow = getAppWindow()
</script>

<template>
  <!-- 标签条：浅灰底，仅覆盖中央+右侧区域；左侧栏独立顶到窗口顶部 -->
  <!-- 底部 1px 分隔线用 ::before 绘制，激活标签的白底可将其"切断"（Chrome 效果） -->
  <div
    data-drag-region
    class="relative flex h-10 shrink-0 items-stretch bg-surface-panel before:absolute before:inset-x-0 before:bottom-0 before:h-px before:bg-line-subtle before:content-['']"
  >
    <!-- 侧栏隐藏时：左缘显示展开侧栏与搜索入口 -->
    <div v-if="!workspace.sidebarVisible" class="flex shrink-0 items-center gap-0.5 pl-1.5" data-no-drag>
      <WorkbenchMenu />
      <button
        class="tb"
        title="展开侧栏"
        @click="workspace.sidebarVisible = true"
      >
        <PanelLeftOpen class="h-4 w-4" />
      </button>
      <button
        class="tb"
        title="搜索会话"
        @click="
          () => {
            workspace.sidebarVisible = true
            workspace.sidebarSearchOpen = true
          }
        "
      >
        <Search class="h-4 w-4" />
      </button>
    </div>

    <!-- 会话标签 -->
    <SessionTabs />

    <!-- 新建首页标签 -->
    <button
      class="ml-2 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center self-center rounded-lg text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-700"
      title="新建首页标签"
      data-no-drag
      @click="workspace.openHome()"
    >
      <Plus class="h-4 w-4" />
    </button>

    <div class="min-w-2 flex-1" />

    <!-- 右侧功能区 + 窗口控制 -->
    <div class="flex shrink-0 items-center gap-0.5 self-center pr-1" data-no-drag>
      <button
        v-if="updatePanel?.upgradeLabel"
        type="button"
        class="mr-2 flex h-6 cursor-pointer items-center gap-1 rounded-md bg-red-600 px-2.5 text-xs font-medium text-white hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500"
        :title="updatePanel.upgradeLabel"
        :aria-label="updatePanel.upgradeLabel"
        @click="updatePanel.upgrade()"
      >
        <LoaderCircle v-if="updatePanel.phase === 'downloading'" class="size-3.5 animate-spin" />
        <ArrowUpCircle v-else class="size-3.5" />
        {{ updatePanel.phase === 'downloading' ? '下载中' : updatePanel.phase === 'ready' ? '安装更新' : '升级' }}
      </button>
      <button
        class="tb"
        :class="workspace.inspectorVisible && 'bg-surface-active text-neutral-800'"
        :title="workspace.inspectorVisible ? '隐藏侧栏' : '显示侧栏'"
        @click="workspace.inspectorVisible = !workspace.inspectorVisible"
      >
        <PanelRight class="h-4 w-4" />
      </button>
      <!-- 任务看板入口（/tasks，PRD R1） -->
      <button class="tb" title="任务看板" @click="router.push('/tasks')">
        <ListTodo class="h-4 w-4" />
      </button>

      <div class="mx-1 h-4 w-px bg-line" />

      <!-- 窗口控制（无边框自绘）；浏览器 dev 环境隐藏 -->
      <template v-if="appWindow">
        <button
          class="tb"
          title="最小化"
          @click="appWindow.minimize()"
        >
          <Minus class="h-4 w-4" />
        </button>
        <button
          class="tb"
          title="最大化 / 还原"
          @click="appWindow.toggleMaximize()"
        >
          <Square class="h-3.5 w-3.5" />
        </button>
        <button
          class="tb cursor-pointer hover:bg-red-500 hover:text-white"
          title="关闭"
          @click="appWindow.close()"
        >
          <X class="h-4 w-4" />
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.tb {
  display: flex;
  height: 2rem;
  width: 2rem;
  cursor: pointer;
  align-items: center;
  justify-content: center;
  border-radius: 0.5rem;
  color: #525252;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.tb:hover {
  background-color: rgba(17, 24, 39, 0.045);
  color: #262626;
}
</style>
