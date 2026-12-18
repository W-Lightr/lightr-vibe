<script setup lang="ts">
// 设置页全屏壳：顶部拖拽条 + 自绘窗口控件 + 左菜单 + 内容区。
// 同一 SFC 服务两种形态（PRD R1/R2）：
// - /settings-window：独立设置窗口（关闭按钮 = 关窗口）
// - /settings：浏览器 dev / 页内回退（返回上一页）
import { computed, defineAsyncComponent, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowLeft, Settings } from 'lucide-vue-next'
import AppearanceView from './components/AppearanceView.vue'
import SettingsMenu from './components/SettingsMenu.vue'
import WorkspacePreferencesView from './components/WorkspacePreferencesView.vue'
import { SECTION_EVENT } from '../../utils/settingsWindow'
import AgentManageView from './components/AgentManageView.vue'
import KnowledgeSettingsView from './components/KnowledgeSettingsView.vue'
import SkillsManageView from './components/SkillsManageView.vue'
import McpManageView from './components/McpManageView.vue'
import BrowserSettingsView from './components/BrowserSettingsView.vue'
import WindowControls from '../coding/components/WindowControls.vue'
import { getAppWindow } from '../../utils/window'
import type { SettingsSectionId } from '../../types/settings'

const ImageChannelsView = defineAsyncComponent(() => import('./components/ImageChannelsView.vue').then(m => m.default))
const route = useRoute()
const router = useRouter()
// 浏览器 dev 环境为 null：隐藏窗口三键（AC7）
const appWindow = getAppWindow()

/** 独立设置窗口形态（返回按钮语义变为「关闭窗口」） */
const isStandalone = computed(() => route.name === 'settings-window')

const activeSection = ref<SettingsSectionId>('workspace')
function selectSection(section: unknown) {
  if (section === 'appearance' || section === 'agent' || section === 'knowledge' || section === 'image') activeSection.value = section
}
watch(() => route.query.section, selectSection, { immediate: true })
function onSection(event: Event) { if (event instanceof CustomEvent) selectSection(event.detail) }
window.addEventListener(SECTION_EVENT, onSection)
onUnmounted(() => window.removeEventListener(SECTION_EVENT, onSection))

/** 独立窗口：关闭当前窗口；页内形态：返回上一页，无历史（直接打开 /settings）时兜底回首页 */
function goBack() {
  if (isStandalone.value && appWindow) {
    void appWindow.close()
    return
  }
  if (window.history.state?.back) router.back()
  else router.push('/')
}
</script>

<template>
  <div class="flex h-full flex-col bg-white">
    <!-- 顶部拖拽条：左返回按钮，右窗口三键（无边框窗口，浏览器环境隐藏） -->
    <!--
      单条 header：返回 / 标题 —— 窗口三键。

      与其他页面同版式；不再自带独立的 h-10 拖拽条 + 自带窗口三键，
      窗口三键每屏只出现一次（spec: tauri-bridge.md）。
    -->
    <header
      data-drag-region
      class="flex h-12 shrink-0 items-center gap-2 border-b border-line pr-2 pl-4"
    >
      <button
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-700"
        :title="isStandalone ? '关闭设置窗口' : '返回上一页'"
        data-no-drag
        @click="goBack"
      >
        <ArrowLeft class="h-4 w-4" />
      </button>
      <Settings class="h-4 w-4 shrink-0 text-neutral-500" />
      <h1 class="shrink-0 text-title font-semibold text-neutral-900">设置</h1>
      <span class="flex-1" />
      <WindowControls />
    </header>


    <!-- 左菜单 + 右内容区 -->
    <div class="flex min-h-0 flex-1">
      <SettingsMenu v-model:active-section="activeSection" />
      <!-- overflow-hidden + flex-col：滚动只发生在左右两列内部，外层不产生整页滚动条 -->
      <main class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-app">
        <WorkspacePreferencesView v-if="activeSection === 'workspace'" @manage="activeSection = 'agent'" />
        <AppearanceView v-else-if="activeSection === 'appearance'" />
        <AgentManageView v-else-if="activeSection === 'agent'" />
        <SkillsManageView v-else-if="activeSection === 'skills'" />
        <McpManageView v-else-if="activeSection === 'mcp'" />
        <BrowserSettingsView v-else-if="activeSection === 'browser'" />
        <KnowledgeSettingsView v-else-if="activeSection === 'knowledge'" />
        <ImageChannelsView v-else-if="activeSection === 'image'" />
      </main>
    </div>
  </div>
</template>
