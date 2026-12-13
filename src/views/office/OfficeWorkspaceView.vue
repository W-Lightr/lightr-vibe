<script setup lang="ts">
// 独立文档创作窗口：顶部窗口栏 + 左侧导航 + 主工作区（首页 / 编辑器）+ Lightr Agent 面板。
// 同一 SFC 服务 /office-window（桌面独立窗口）与 /office（浏览器回退）。
import { defineAsyncComponent, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowLeft, FileText } from 'lucide-vue-next'
import WindowControls from '../coding/components/WindowControls.vue'
import OfficeSidebar from './components/OfficeSidebar.vue'
import OfficeHome from './components/OfficeHome.vue'
import WordEditor from './components/WordEditor.vue'
import OfficeAiPanel from './components/OfficeAiPanel.vue'

// Univer / Konva 体积大，只有切到对应模式时才加载。
const SheetEditor = defineAsyncComponent(() => import('./components/SheetEditor.vue'))
const SlideEditor = defineAsyncComponent(() => import('./components/SlideEditor.vue'))
import { getAppWindow } from '../../utils/window'
import { openDocx, type ImportedDocx } from '../../services/openDocx'
import { useMessage } from 'naive-ui'
import type { OfficeMode, OfficeView } from '../../types/office'

const router = useRouter()
const message = useMessage()
const appWindow = getAppWindow()
const view = ref<OfficeView>('home')
const filter = ref<'recent' | 'starred'>('recent')
/** 文档标题由编辑器回传，显示在窗口栏（仿 Office 标题栏） */
const docTitle = ref('')

function goHome(): void {
  void router.push('/')
}

function openEditor(kind: OfficeMode): void {
  if (kind === 'doc') pendingImport.value = null
  view.value = kind
}

/** 首页「打开本地文件」：先选文件解析，再切进文档编辑器 */
const pendingImport = ref<ImportedDocx | null>(null)
async function importFromHome(): Promise<void> {
  try {
    const loaded = await openDocx()
    if (!loaded) return
    pendingImport.value = loaded
    docTitle.value = loaded.title
    view.value = 'doc'
  } catch (error) {
    message.error(`导入失败：${error instanceof Error ? error.message : String(error)}`)
  }
}
</script>

<template>
  <div class="flex h-full flex-col bg-surface-app">
    <header
      data-drag-region
      class="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface-raised pr-2 pl-3"
    >
      <button
        v-if="view !== 'home'"
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-700"
        title="返回最近文件"
        data-no-drag
        @click="view = 'home'"
      >
        <ArrowLeft class="h-4 w-4" />
      </button>
      <button
        v-else-if="!appWindow"
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-700"
        title="返回首页"
        data-no-drag
        @click="goHome"
      >
        <ArrowLeft class="h-4 w-4" />
      </button>
      <FileText class="h-4 w-4 shrink-0 text-neutral-500" />
      <h1 class="shrink-0 text-title font-semibold text-neutral-900">文档创作</h1>
      <span
        v-if="view === 'doc' && docTitle"
        class="min-w-0 truncate text-caption text-neutral-500"
      >
        · {{ docTitle }}
      </span>
      <span v-else-if="view === 'sheet'" class="text-caption text-neutral-500">
        · 未命名表格
      </span>
      <span v-else class="text-caption text-neutral-500">AI Office</span>
      <span class="flex-1" />
      <WindowControls />
    </header>

    <div class="flex min-h-0 flex-1">
      <!-- 文档/表格编辑页仿 Office：不显示文件侧栏，AI 面板在编辑器内部；演示仍用侧栏 -->
      <OfficeSidebar v-if="view === 'home' || view === 'slide'" v-model:view="view" v-model:filter="filter" />
      <main class="flex min-h-0 min-w-0 flex-1 flex-col">
        <OfficeHome
          v-if="view === 'home'"
          v-model:filter="filter"
          @open="openEditor"
          @import="importFromHome"
        />
        <WordEditor
          v-else-if="view === 'doc'"
          v-model:title="docTitle"
          :initial-import="pendingImport"
          @home="view = 'home'; pendingImport = null"
        />
        <SheetEditor v-else-if="view === 'sheet'" />
        <SlideEditor v-else-if="view === 'slide'" />
      </main>
      <OfficeAiPanel v-if="view === 'slide'" mode="slide" />
    </div>
  </div>
</template>
