<script setup lang="ts">
// 知识库页（/knowledge）：文件管理器式布局。
// 参考设计：标题下拉切换知识库 + 说明/Token 提示 + 刷新/视图切换/添加资料/搜索。
// 资料管理留在工作区，加工配置由设置窗口承载。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useMessage } from 'naive-ui'
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  FileUp,
  FolderOpen,
  FolderPlus,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  Upload,
  WandSparkles,
  X,
} from 'lucide-vue-next'
import GlobalHeader from '../../components/GlobalHeader.vue'
import { useWorkbenchNavigation } from '../../utils/workbenchWindow'
import FileTypeIcon from '../../components/FileTypeIcon.vue'
import { useKnowledgeStore } from '../../stores/knowledge'
import { canPickFolder } from '../../services/fsService'
import { isTauri } from '../../utils/isTauri'
import type { KnowledgeNode, KnowledgeProcessStatus } from '../../types/knowledge'

const store = useKnowledgeStore()
const { go } = useWorkbenchNavigation()
const message = useMessage()

const canPick = canPickFolder()
const busy = ref(false)
const query = ref('')
const viewMode = ref<'grid' | 'list'>('grid')

const kbMenuOpen = ref(false)
const addMenuOpen = ref(false)
const emptyAddOpen = ref(false)
const creatingKb = ref(false)
const newKbName = ref('')

const addOpen = ref(false)
const pendingPaths = ref<string[]>([])
const targetKb = ref('')
const createInAdd = ref(false)
const newNameInAdd = ref('')

const selected = ref<KnowledgeNode | null>(null)
const preview = ref<{ title: string; content: string } | null>(null)
const dragOver = ref(false)
let unlistenDrag: (() => void) | null = null

const statusText: Record<KnowledgeProcessStatus, string> = {
  processed: '已加工',
  stale: '待更新',
  failed: '失败',
  unprocessed: '未加工',
}

const statusClass: Record<KnowledgeProcessStatus, string> = {
  processed: 'bg-emerald-50 text-emerald-700',
  stale: 'bg-amber-50 text-amber-700',
  failed: 'bg-rose-50 text-rose-700',
  unprocessed: 'bg-neutral-100 text-neutral-500',
}

const filteredNodes = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return store.currentNodes
  return store.currentNodes.filter((node) => node.name.toLowerCase().includes(keyword))
})

const selectedStatus = computed(() => (selected.value ? store.statusOf(selected.value) : null))

function formatSize(size?: number): string {
  if (size == null) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function closeMenus(): void {
  kbMenuOpen.value = false
  addMenuOpen.value = false
  emptyAddOpen.value = false
}

async function openNode(node: KnowledgeNode): Promise<void> {
  closeMenus()
  if (node.type === 'directory') {
    selected.value = null
    await store.enterDir(node.id)
    return
  }
  selected.value = node
}

async function refresh(): Promise<void> {
  await store.refresh()
}

function beginAdd(paths: string[]): void {
  if (paths.length === 0) return
  pendingPaths.value = paths
  targetKb.value = store.activeBaseId
  createInAdd.value = false
  newNameInAdd.value = ''
  addOpen.value = true
  closeMenus()
}

async function pickFiles(): Promise<void> {
  addMenuOpen.value = false
  emptyAddOpen.value = false
  if (!canPick) return
  const { open } = await import('@tauri-apps/plugin-dialog')
  const picked = await open({ multiple: true })
  if (!Array.isArray(picked) || picked.length === 0) return
  beginAdd(picked)
}

async function pickFolder(): Promise<void> {
  addMenuOpen.value = false
  emptyAddOpen.value = false
  if (!canPick) return
  const { open } = await import('@tauri-apps/plugin-dialog')
  const picked = await open({ directory: true, multiple: false })
  if (typeof picked !== 'string') return
  beginAdd([picked])
}

async function confirmAdd(): Promise<void> {
  let kbId = targetKb.value
  if (createInAdd.value) {
    const name = newNameInAdd.value.trim()
    if (!name) {
      message.warning('请输入新知识库名称')
      return
    }
    try {
      await store.createBase(name)
      kbId = name
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e))
      return
    }
  }
  busy.value = true
  try {
    await store.addFiles(pendingPaths.value, false, kbId)
    if (store.settings.processingModelKey) {
      message.success(`已导入 ${pendingPaths.value.length} 个项目，正在后台整理…`)
    } else {
      message.warning(
        `已导入 ${pendingPaths.value.length} 个项目；请到「知识库设置」选择加工模型后自动整理`,
      )
    }
    addOpen.value = false
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  } finally {
    busy.value = false
  }
}

async function createBaseFromMenu(): Promise<void> {
  const name = newKbName.value.trim()
  if (!name) return
  try {
    await store.createBase(name)
    creatingKb.value = false
    newKbName.value = ''
    kbMenuOpen.value = false
    await store.selectBase(name)
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  }
}

async function renameCurrentBase(): Promise<void> {
  const base = store.activeBase
  if (!base || base.isDefault) return
  const name = window.prompt('重命名知识库', base.name)
  if (!name?.trim() || name.trim() === base.name) return
  try {
    await store.renameBase(base.id, name.trim())
    message.success('已重命名')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  }
}

async function deleteCurrentBase(): Promise<void> {
  const base = store.activeBase
  if (!base || base.isDefault) return
  if (!window.confirm(`删除知识库「${base.name}」？原始文件会一并删除。`)) return
  try {
    await store.deleteBase(base.id)
    kbMenuOpen.value = false
    message.success('已删除')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  }
}

async function scanNow(): Promise<void> {
  busy.value = true
  try {
    const result = await store.scanNow()
    if (result.skipped) {
      message.info(
        result.reason === 'no-model'
          ? '未配置加工模型，请到「知识库设置」选择模型'
          : result.reason === 'no-changes'
            ? '没有需要整理的文件'
            : '本轮已跳过',
      )
    } else {
      message.success(
        `整理完成：新增 ${result.added}，更新 ${result.changed}，批次 ${result.batches}`,
      )
    }
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  } finally {
    busy.value = false
  }
}

async function viewWiki(): Promise<void> {
  if (!selected.value) return
  const content = await store.readWikiPage(selected.value.id)
  if (!content) {
    message.info('该文件还没有 wiki 页')
    return
  }
  preview.value = { title: selected.value.name, content }
}

/** 删除旧 wiki 页并重新解析（修复占位页/旧解析结果）。 */
async function reprocessSelected(): Promise<void> {
  if (!selected.value) return
  busy.value = true
  try {
    await store.reprocessSource(selected.value.id)
    selected.value = null
    message.success('已开始重新解析')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  } finally {
    busy.value = false
  }
}

async function removeSelected(): Promise<void> {
  if (!selected.value) return
  if (!window.confirm(`删除「${selected.value.name}」？`)) return
  try {
    await store.removeEntry(selected.value.id)
    selected.value = null
    message.success('已删除')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  }
}

onMounted(async () => {
  void store.init()
  if (!isTauri()) return
  try {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview')
    unlistenDrag = await getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload
      if (payload.type === 'enter' || payload.type === 'over') {
        dragOver.value = true
        return
      }
      if (payload.type === 'drop') {
        dragOver.value = false
        const paths = 'paths' in payload ? payload.paths : []
        beginAdd(paths)
        return
      }
      dragOver.value = false
    })
  } catch {
    // 拖拽能力不可用（旧 WebView/浏览器）时静默；仍可用「添加资料」。
  }
})

onBeforeUnmount(() => {
  unlistenDrag?.()
})
</script>

<template>
  <div class="relative flex h-full flex-col bg-white">
    <GlobalHeader title="知识库">
      <button class="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-body-sm hover:bg-surface-hover" @click="go('knowledge-settings')">
        <Settings class="size-4" />知识库设置
      </button>
    </GlobalHeader>
    <div class="relative flex min-h-0 flex-1 flex-col">
    <!-- 顶部：标题下拉 + 说明 —— 刷新 / 视图 / 添加资料 / 搜索 / 窗口三键 -->
    <header data-drag-region class="relative shrink-0 border-b border-line px-4 pt-3 pb-2">
      <div class="flex items-start gap-3">
        <div class="min-w-0 flex-1">
          <button
            class="flex max-w-full cursor-pointer items-center gap-1 rounded-md text-left"
            data-no-drag
            @click="kbMenuOpen = !kbMenuOpen; addMenuOpen = false"
          >
            <h1 class="truncate text-title font-semibold text-neutral-900">
              {{ store.activeBase?.name ?? '知识库' }}
            </h1>
            <ChevronDown class="h-4 w-4 shrink-0 text-neutral-500" />
            <span
              v-if="store.processing"
              class="ml-1 flex items-center gap-1 rounded-md bg-neutral-100 px-1.5 py-px text-caption text-neutral-600"
            >
              <Loader2 class="h-3 w-3 animate-spin" />
              整理中
            </span>
          </button>
          <p class="mt-1 text-body-sm text-neutral-500">
            以熟悉的文件与目录结构管理资料，新增内容会自动完成整理
          </p>
          <p class="mt-0.5 text-caption text-neutral-400">
            知识加工会消耗 Token，可在「知识库设置」调整加工模型
          </p>
        </div>

        <div class="flex shrink-0 items-center gap-2 pt-0.5" data-no-drag>
          <button
            class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-line bg-white text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-800"
            title="刷新"
            @click="refresh"
          >
            <RefreshCw class="h-4 w-4" />
          </button>
          <div class="flex h-8 items-center rounded-lg border border-line bg-white p-0.5">
            <button
              class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors"
              :class="viewMode === 'grid' ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-surface-hover'"
              title="网格视图"
              @click="viewMode = 'grid'"
            >
              <LayoutGrid class="h-4 w-4" />
            </button>
            <button
              class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors"
              :class="viewMode === 'list' ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-surface-hover'"
              title="列表视图"
              @click="viewMode = 'list'"
            >
              <List class="h-4 w-4" />
            </button>
          </div>

          <button
            class="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 text-body text-neutral-700 transition-colors hover:bg-surface-hover disabled:opacity-40"
            :disabled="busy || store.processing"
            title="立即整理新增资料"
            @click="scanNow"
          >
            <WandSparkles class="h-4 w-4" />
            整理
          </button>

          <div class="relative">
            <div class="flex h-8 items-center overflow-hidden rounded-lg bg-neutral-900 text-white">
              <button
                class="flex h-full cursor-pointer items-center gap-1.5 px-2.5 text-body transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
                :disabled="!canPick"
                @click="addMenuOpen = !addMenuOpen; kbMenuOpen = false"
              >
                <FolderPlus class="h-4 w-4" />
                添加资料
              </button>
              <button
                class="flex h-full cursor-pointer items-center border-l border-white/15 px-1.5 text-white/80 transition-colors hover:bg-neutral-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                :disabled="!canPick"
                @click="addMenuOpen = !addMenuOpen; kbMenuOpen = false"
              >
                <ChevronDown class="h-4 w-4" />
              </button>
            </div>
            <div
              v-if="addMenuOpen"
              class="absolute top-full right-0 z-30 mt-1 w-36 overflow-hidden rounded-lg border border-line bg-white py-1 shadow-lg"
            >
              <button class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-body-sm text-neutral-700 hover:bg-surface-hover" @click="pickFiles">
                <FileUp class="h-3.5 w-3.5" />
                导入文件
              </button>
              <button class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-body-sm text-neutral-700 hover:bg-surface-hover" @click="pickFolder">
                <FolderOpen class="h-3.5 w-3.5" />
                导入文件夹
              </button>
            </div>
          </div>

          <div class="flex h-8 w-56 items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 transition-colors focus-within:border-neutral-400">
            <Search class="h-4 w-4 shrink-0 text-neutral-400" />
            <input
              v-model="query"
              placeholder="搜索"
              class="min-w-0 flex-1 bg-transparent text-body text-neutral-800 outline-none placeholder:text-neutral-400"
            />
            <button v-if="query" class="cursor-pointer text-neutral-400 hover:text-neutral-700" @click="query = ''">
              <X class="h-3.5 w-3.5" />
            </button>
          </div>

        </div>
      </div>

      <!-- 知识库切换菜单 -->
      <div
        v-if="kbMenuOpen"
        class="absolute top-full left-4 z-30 mt-1 w-64 overflow-hidden rounded-lg border border-line bg-white py-1 shadow-lg"
        data-no-drag
      >
        <button
          v-for="base in store.bases"
          :key="base.id"
          class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-body text-neutral-700 hover:bg-surface-hover"
          @click="store.selectBase(base.id); kbMenuOpen = false"
        >
          <Database class="h-3.5 w-3.5 shrink-0 text-neutral-400" />
          <span class="min-w-0 flex-1 truncate">{{ base.name }}</span>
          <Check v-if="base.id === store.activeBaseId" class="h-3.5 w-3.5 text-neutral-900" />
        </button>

        <div class="my-1 h-px bg-line" />

        <div v-if="creatingKb" class="flex items-center gap-1 px-2 py-1">
          <input
            v-model="newKbName"
            autofocus
            placeholder="知识库名称"
            class="h-7 min-w-0 flex-1 rounded border border-line px-2 text-body-sm outline-none focus:border-neutral-500"
            @keydown.enter="createBaseFromMenu"
          />
          <button class="h-7 cursor-pointer rounded bg-neutral-900 px-2 text-body-sm text-white" @click="createBaseFromMenu">
            创建
          </button>
        </div>
        <button
          v-else
          class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-body-sm text-neutral-700 hover:bg-surface-hover"
          @click="creatingKb = true"
        >
          <Plus class="h-3.5 w-3.5" />
          新建知识库
        </button>

        <template v-if="store.activeBase && !store.activeBase.isDefault">
          <div class="my-1 h-px bg-line" />
          <button class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-body-sm text-neutral-700 hover:bg-surface-hover" @click="renameCurrentBase">
            <BookOpen class="h-3.5 w-3.5" />
            重命名当前库
          </button>
          <button class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-body-sm text-rose-600 hover:bg-rose-50" @click="deleteCurrentBase">
            <Trash2 class="h-3.5 w-3.5" />
            删除当前库
          </button>
        </template>
      </div>
    </header>

    <!-- 面包屑 -->
    <div v-if="store.breadcrumb.length > 0" class="flex h-9 shrink-0 items-center gap-1 border-b border-line px-4 text-body-sm text-neutral-500">
      <button class="cursor-pointer hover:text-neutral-900" @click="store.goTo(-1)">全部文件</button>
      <template v-for="(part, index) in store.breadcrumb" :key="part">
        <ChevronRight class="h-3 w-3 text-neutral-300" />
        <button class="cursor-pointer hover:text-neutral-900" @click="store.goTo(index)">{{ part }}</button>
      </template>
      <span class="flex-1" />
      <button
        class="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-body text-neutral-600 hover:bg-surface-hover"
        :disabled="busy || store.processing"
        @click="scanNow"
      >
        <RefreshCw class="h-4 w-4" />
        立即整理
      </button>
    </div>

    <!-- 内容 -->
    <main class="relative min-h-0 flex-1 overflow-y-auto">
      <div v-if="store.loading" class="flex h-40 items-center justify-center text-body text-neutral-400">
        <Loader2 class="mr-2 h-4 w-4 animate-spin" />
        加载中…
      </div>

      <!-- 空状态（参考设计图） -->
      <div
        v-else-if="store.currentNodes.length === 0"
        class="flex h-full flex-col items-center justify-center px-6 text-center"
      >
        <div class="flex h-16 w-16 items-center justify-center rounded-2xl bg-surface-hover">
          <FolderOpen class="h-7 w-7 text-neutral-500" />
        </div>
        <p class="mt-4 text-title-sm font-semibold text-neutral-900">这个知识库还是空的</p>
        <p class="mt-1 text-body text-neutral-500">拖入文件或文件夹，Lightr 会自动分析内容并整理归类</p>
        <div class="relative mt-4">
          <button
            class="flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-neutral-900 px-4 text-body text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="!canPick"
            @click="emptyAddOpen = !emptyAddOpen"
          >
            <FolderPlus class="h-4 w-4" />
            添加资料
            <ChevronDown class="h-4 w-4 text-white/70" />
          </button>
          <div
            v-if="emptyAddOpen"
            class="absolute top-full left-1/2 z-30 mt-1 w-36 -translate-x-1/2 overflow-hidden rounded-lg border border-line bg-white py-1 shadow-lg"
          >
            <button class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-body-sm text-neutral-700 hover:bg-surface-hover" @click="pickFiles">
              <FileUp class="h-3.5 w-3.5" />
              导入文件
            </button>
            <button class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-body-sm text-neutral-700 hover:bg-surface-hover" @click="pickFolder">
              <FolderOpen class="h-3.5 w-3.5" />
              导入文件夹
            </button>
          </div>
        </div>
      </div>

      <!-- 网格 -->
      <div
        v-else-if="viewMode === 'grid'"
        class="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3 p-4"
      >
        <button
          v-for="node in filteredNodes"
          :key="node.id"
          class="group flex min-h-[88px] cursor-pointer items-center gap-3 rounded-xl border border-line bg-white p-3.5 text-left transition-colors hover:border-line-strong hover:bg-surface-hover"
          @click="openNode(node)"
        >
          <FileTypeIcon :name="node.name" :type="node.type" />
          <div class="flex min-w-0 flex-1 flex-col justify-center">
            <p class="line-clamp-2 text-body-lg font-medium text-neutral-900">{{ node.name }}</p>
            <div class="mt-1.5 flex w-full items-center gap-2">
              <span v-if="node.type === 'directory'" class="text-body-sm text-neutral-500">
                {{ node.childCount ?? 0 }} 项
              </span>
              <template v-else>
                <span class="text-body-sm text-neutral-500">{{ formatSize(node.size) }}</span>
                <span
                  v-if="store.statusOf(node)"
                  class="ml-auto rounded px-1.5 py-px text-body-sm"
                  :class="statusClass[store.statusOf(node)!.status]"
                >
                  {{ statusText[store.statusOf(node)!.status] }}
                </span>
              </template>
            </div>
          </div>
        </button>
      </div>

      <!-- 列表 -->
      <div v-else class="py-1">
        <div
          v-for="node in filteredNodes"
          :key="node.id"
          class="mx-2 flex h-11 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-surface-hover"
          @click="openNode(node)"
        >
          <FileTypeIcon :name="node.name" :type="node.type" size="sm" />
          <span class="truncate text-body-lg text-neutral-800">{{ node.name }}</span>
          <span v-if="node.type === 'directory'" class="text-body-sm text-neutral-500">
            {{ node.childCount ?? 0 }} 项
          </span>
          <template v-else>
            <span class="ml-auto text-body-sm text-neutral-500">{{ formatSize(node.size) }}</span>
            <span
              v-if="store.statusOf(node)"
              class="rounded px-1.5 py-px text-body-sm"
              :class="statusClass[store.statusOf(node)!.status]"
            >
              {{ statusText[store.statusOf(node)!.status] }}
            </span>
          </template>
        </div>
      </div>

      <div v-if="filteredNodes.length === 0 && store.currentNodes.length > 0" class="py-10 text-center text-body-sm text-neutral-500">
        没有匹配「{{ query }}」的资料
      </div>
    </main>

    <!-- 拖拽提示 -->
    <div
      v-if="dragOver"
      class="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-2 border-dashed border-neutral-400 bg-neutral-100/70"
    >
      <div class="flex items-center gap-2 rounded-lg border border-line bg-white px-4 py-2 text-body text-neutral-700 shadow-lg">
        <Upload class="h-4 w-4" />
        松开以添加到「{{ store.activeBase?.name }}」
      </div>
    </div>

    <!-- 添加资料弹窗（参考设计图 1；无遮罩，保持页面可见） -->
    <div v-if="addOpen" class="absolute inset-0 z-40 flex items-center justify-center p-6" @click.self="addOpen = false">
      <div class="w-full max-w-md overflow-hidden rounded-xl border border-line bg-white shadow-2xl">
        <div class="flex items-start gap-3 px-5 pt-5">
          <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-hover">
            <FolderPlus class="h-4 w-4 text-neutral-600" />
          </div>
          <div class="min-w-0 flex-1">
            <p class="text-body-lg font-medium text-neutral-900">添加资料</p>
            <p class="mt-0.5 text-body-sm text-neutral-500">
              已选择 {{ pendingPaths.length }} 个项目，确认后平铺加入所选知识库。
            </p>
          </div>
          <button class="cursor-pointer text-neutral-400 hover:text-neutral-700" @click="addOpen = false">
            <X class="h-4 w-4" />
          </button>
        </div>

        <div class="px-5 pt-4 pb-5">
          <p class="mb-1.5 text-body-sm text-neutral-500">加入到</p>
          <div class="overflow-hidden rounded-lg border border-line">
            <button
              v-for="base in store.bases"
              :key="base.id"
              class="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-body text-neutral-700 hover:bg-surface-hover"
              @click="targetKb = base.id; createInAdd = false"
            >
              <BookOpen class="h-3.5 w-3.5 shrink-0 text-neutral-400" />
              <span class="min-w-0 flex-1 truncate">{{ base.name }}</span>
              <Check v-if="!createInAdd && targetKb === base.id" class="h-3.5 w-3.5 text-neutral-900" />
            </button>
            <div class="border-t border-line">
              <div v-if="createInAdd" class="flex items-center gap-1 px-3 py-2">
                <Plus class="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                <input
                  v-model="newNameInAdd"
                  autofocus
                  placeholder="新知识库名称"
                  class="h-7 min-w-0 flex-1 rounded border border-line px-2 text-body-sm outline-none focus:border-neutral-500"
                  @keydown.enter="confirmAdd"
                />
              </div>
              <button
                v-else
                class="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-body text-neutral-700 hover:bg-surface-hover"
                @click="createInAdd = true"
              >
                <Plus class="h-3.5 w-3.5 text-neutral-400" />
                新建知识库
              </button>
            </div>
          </div>
        </div>

        <div class="flex items-center justify-end gap-2 border-t border-line bg-surface-hover/50 px-5 py-3">
          <span v-if="!store.settings.processingModelKey" class="mr-auto text-caption text-amber-700">
            未配置加工模型，导入后不会自动整理
          </span>
          <button class="h-8 cursor-pointer rounded-md px-3 text-body text-neutral-600 hover:bg-surface-hover" @click="addOpen = false">
            取消
          </button>
          <button
            class="flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-body text-white hover:bg-neutral-800 disabled:opacity-50"
            :disabled="busy"
            @click="confirmAdd"
          >
            <FolderPlus class="h-3.5 w-3.5" />
            开始导入
          </button>
        </div>
      </div>
    </div>

    <!-- 文件详情 -->
    <div v-if="selected" class="absolute inset-0 z-30 flex items-center justify-center bg-black/20 p-6" @click.self="selected = null">
      <div class="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl">
        <div class="flex items-start gap-3">
          <FileTypeIcon :name="selected.name" type="file" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-body-lg font-medium text-neutral-900">{{ selected.name }}</p>
            <p class="mt-1 text-body-sm text-neutral-500">
              状态：{{ selectedStatus ? statusText[selectedStatus.status] : '未加工' }} · {{ formatSize(selected.size) }}
            </p>
            <p v-if="selectedStatus?.needsReparse" class="mt-1 text-caption text-amber-700">
              上次解析未成功（占位页），点「重新解析」重新生成
            </p>
          </div>
          <button class="cursor-pointer text-neutral-400 hover:text-neutral-700" @click="selected = null">
            <X class="h-4 w-4" />
          </button>
        </div>
        <div class="mt-4 flex items-center gap-2">
          <button class="flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-line px-3 text-body-sm text-neutral-700 hover:bg-surface-hover" @click="viewWiki">
            <Eye class="h-3.5 w-3.5" />
            查看 wiki 页
          </button>
          <button
            class="flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-line px-3 text-body-sm text-neutral-700 hover:bg-surface-hover disabled:opacity-50"
            :disabled="busy || store.processing"
            title="删除旧 wiki 页并按当前解析能力重新生成"
            @click="reprocessSelected"
          >
            <RefreshCw class="h-3.5 w-3.5" />
            重新解析
          </button>
          <button class="ml-auto flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-body-sm text-rose-600 hover:bg-rose-50" @click="removeSelected">
            <Trash2 class="h-3.5 w-3.5" />
            删除
          </button>
        </div>
      </div>
    </div>

    <!-- wiki 预览 -->
    <div v-if="preview" class="absolute inset-0 z-50 flex items-center justify-center bg-black/30 p-6" @click.self="preview = null">
      <div class="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line bg-white shadow-2xl">
        <div class="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line px-5">
          <span class="min-w-0 truncate text-body-lg font-medium text-neutral-900">{{ preview.title }}</span>
          <button
            class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900"
            title="关闭"
            aria-label="关闭"
            @click="preview = null"
          >
            <X class="h-4 w-4" />
          </button>
        </div>
        <pre class="min-h-0 flex-1 overflow-auto whitespace-pre-wrap p-5 font-mono text-body-sm text-neutral-700">{{ preview.content }}</pre>
      </div>
    </div>

    <!-- 点击空白关闭菜单 -->
    <div v-if="kbMenuOpen || addMenuOpen || emptyAddOpen" class="fixed inset-0 z-20" @click="closeMenus" />
    </div>
  </div>
</template>
