<script setup lang="ts">
// 独立文档创作窗口：顶部窗口栏 + 左侧导航 + 主工作区（首页 / 编辑器）+ Lightr Agent 面板。
// 同一 SFC 服务 /office-window（桌面独立窗口）与 /office（浏览器回退）。
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowLeft, FileText } from 'lucide-vue-next'
import WindowControls from '../coding/components/WindowControls.vue'
import OfficeSidebar from './components/OfficeSidebar.vue'
import OfficeHome from './components/OfficeHome.vue'
import WordEditor from './components/WordEditor.vue'

// Univer / Konva 体积大，只有切到对应模式时才加载。
const SheetEditor = defineAsyncComponent(() => import('./components/SheetEditor.vue'))
const SlideEditor = defineAsyncComponent(() => import('./components/SlideEditor.vue'))
import { getAppWindow } from '../../utils/window'
import { openDocx, type ImportedDocx } from '../../services/openDocx'
import { useMessage } from 'naive-ui'
import { createRecentEntry, officeRecentEntries, OFFICE_KIND_TITLES } from '../../services/officeRecent'
import type { OfficeMode, OfficeView } from '../../types/office'

const router = useRouter()
const message = useMessage()
const appWindow = getAppWindow()
const view = ref<OfficeView>('home')
const filter = ref<'recent' | 'starred'>('recent')
/** 文档标题由编辑器回传，显示在窗口栏（仿 Office 标题栏） */
const docTitle = ref('')
/** 当前打开的文档：首页卡片每次新建一个 id，最近列表打开自己的 id */
const activeDoc = ref<{ kind: OfficeMode; id: string } | null>(null)

const activeTitle = computed(() => {
  if (!activeDoc.value) return ''
  const entry = officeRecentEntries.value.find((item) => item.id === activeDoc.value?.id)
  return entry?.title ?? OFFICE_KIND_TITLES[activeDoc.value.kind]
})

function goHome(): void {
  void router.push('/')
}

/** 首页卡片：每次都新建一份空文档（不被上一次编辑的草稿顶掉） */
function createDocument(kind: OfficeMode): void {
  const id = createRecentEntry(kind, OFFICE_KIND_TITLES[kind])
  if (kind === 'doc') {
    pendingImport.value = null
    // 清掉上一份文档的标题，避免新建文档继承旧标题
    docTitle.value = ''
  }
  activeDoc.value = { kind, id }
  view.value = kind
}

/** 最近文件：打开记录里的那份文档 */
function openDocument(kind: OfficeMode, id: string): void {
  if (!id) return
  if (kind === 'doc') {
    pendingImport.value = null
    // 先清空标题；WordEditor 会按该文档的草稿重新设置
    docTitle.value = ''
  }
  activeDoc.value = { kind, id }
  view.value = kind
}

function activeId(kind: OfficeMode): string {
  return activeDoc.value?.kind === kind ? activeDoc.value.id : ''
}

// 侧栏直接切 view（没有经过卡片）时，补一个新建文档，保证编辑器拿到 docId
watch(
  view,
  (next) => {
    if (next === 'home') return
    if (activeDoc.value?.kind !== next) createDocument(next)
  },
  { flush: 'sync' },
)

/** 首页「打开本地文件」：先选文件解析，再切进文档编辑器 */
const pendingImport = ref<ImportedDocx | null>(null)
async function importFromHome(): Promise<void> {
  try {
    const loaded = await openDocx()
    if (!loaded) return
    const id = createRecentEntry('doc', loaded.title)
    activeDoc.value = { kind: 'doc', id }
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
        · {{ activeTitle || '未命名表格' }}
      </span>
      <span v-else-if="view === 'slide'" class="text-caption text-neutral-500">
        · {{ activeTitle || '未命名演示' }}
      </span>
      <span v-else class="text-caption text-neutral-500">AI Office</span>
      <span class="flex-1" />
      <WindowControls />
    </header>

    <div class="flex min-h-0 flex-1">
      <!-- 文档 / 表格 / 演示编辑页仿 Office：不显示文件侧栏，AI 面板在编辑器内部 -->
      <OfficeSidebar v-if="view === 'home'" v-model:view="view" v-model:filter="filter" />
      <main class="flex min-h-0 min-w-0 flex-1 flex-col">
        <OfficeHome
          v-if="view === 'home'"
          v-model:filter="filter"
          @create="createDocument"
          @open="openDocument"
          @import="importFromHome"
        />
        <WordEditor
          v-else-if="view === 'doc'"
          :doc-id="activeId('doc')"
          v-model:title="docTitle"
          :initial-import="pendingImport"
          @home="view = 'home'; pendingImport = null"
        />
        <SheetEditor v-else-if="view === 'sheet'" :doc-id="activeId('sheet')" />
        <SlideEditor v-else-if="view === 'slide'" :doc-id="activeId('slide')" />
      </main>
    </div>
  </div>
</template>
