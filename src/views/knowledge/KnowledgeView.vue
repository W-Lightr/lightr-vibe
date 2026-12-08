<script setup lang="ts">
// 知识库页（/knowledge）：库列表 + 原始文件树 + 加工状态 + 设置。
// 边界：只调 knowledgeStore；文件/目录对话框走 dialog 插件（浏览器 dev 禁用）。
import { computed, onMounted, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import {
  BookOpen,
  ChevronRight,
  Database,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2,
  Upload,
} from 'lucide-vue-next'
import WindowControls from '../coding/components/WindowControls.vue'
import { useKnowledgeStore } from '../../stores/knowledge'
import { canPickFolder } from '../../services/fsService'
import type { KnowledgeNode, KnowledgeProcessStatus, KnowledgeSettings } from '../../types/knowledge'

const store = useKnowledgeStore()
const message = useMessage()

const canPick = canPickFolder()
const busy = ref(false)
const selected = ref<KnowledgeNode | null>(null)
const preview = ref<{ title: string; content: string } | null>(null)

const draft = ref<KnowledgeSettings>({ ...store.settings })
watch(
  () => store.settings,
  (value) => {
    draft.value = { ...value }
  },
  { deep: true },
)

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

const currentStatus = computed(() => (selected.value ? store.statusOf(selected.value) : null))

const hasModel = computed(
  () => (draft.value.processingModelKey ?? '').trim().length > 0,
)

function formatSize(size?: number): string {
  if (size == null) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

async function openNode(node: KnowledgeNode): Promise<void> {
  if (node.type === 'directory') {
    selected.value = null
    await store.enterDir(node.id)
    return
  }
  selected.value = node
}

async function pickFiles(): Promise<void> {
  if (!canPick) return
  const { open } = await import('@tauri-apps/plugin-dialog')
  const picked = await open({ multiple: true })
  if (!Array.isArray(picked) || picked.length === 0) return
  busy.value = true
  try {
    await store.addFiles(picked, false)
    message.success(`已导入 ${picked.length} 个文件`)
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  } finally {
    busy.value = false
  }
}

async function pickFolder(): Promise<void> {
  if (!canPick) return
  const { open } = await import('@tauri-apps/plugin-dialog')
  const picked = await open({ directory: true, multiple: false })
  if (typeof picked !== 'string') return
  busy.value = true
  try {
    await store.addFiles([picked], false)
    message.success('已导入文件夹')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  } finally {
    busy.value = false
  }
}

async function removeNode(node: KnowledgeNode): Promise<void> {
  try {
    await store.removeEntry(node.id)
    if (selected.value?.id === node.id) selected.value = null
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
          ? '未配置加工模型，已跳过'
          : result.reason === 'no-changes'
            ? '没有需要加工的文件'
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

async function retryFailed(): Promise<void> {
  busy.value = true
  try {
    const result = await store.retryFailed()
    message.success(result.skipped ? '没有可重试的文件' : '已重新整理失败文件')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  } finally {
    busy.value = false
  }
}

async function saveSettings(): Promise<void> {
  try {
    await store.saveSettings({
      ...draft.value,
      processingModelKey: (draft.value.processingModelKey ?? '').trim() || null,
    })
    message.success('设置已保存')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  }
}

async function clearWiki(): Promise<void> {
  try {
    await store.clearWiki()
    message.success('已清空 wiki 产物')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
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

async function createBase(): Promise<void> {
  const name = window.prompt('新知识库名称')
  if (!name?.trim()) return
  try {
    await store.createBase(name.trim())
    message.success('已创建')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  }
}

async function deleteBase(): Promise<void> {
  const base = store.activeBase
  if (!base || base.isDefault) return
  if (!window.confirm(`删除知识库「${base.name}」？原始文件会一并删除。`)) return
  try {
    await store.deleteBase(base.id)
    message.success('已删除')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  }
}

onMounted(() => {
  void store.init()
})
</script>

<template>
  <div class="relative flex h-full flex-col bg-white">
    <header class="flex h-12 shrink-0 items-center gap-2 border-b border-neutral-200 px-3">
      <BookOpen class="h-4 w-4 text-neutral-500" />
      <span class="text-body-lg font-medium text-neutral-900">知识库</span>
      <span
        v-if="store.processing"
        class="ml-1 flex items-center gap-1 rounded-md bg-blue-50 px-1.5 py-px text-body-sm text-blue-700"
      >
        <Loader2 class="h-3 w-3 animate-spin" />
        正在整理
      </span>
      <div class="ml-auto flex items-center gap-1.5">
        <button
          class="flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-body-sm text-neutral-700 hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="busy || store.processing"
          @click="scanNow"
        >
          <RefreshCw class="h-3.5 w-3.5" />
          立即整理
        </button>
        <button
          class="flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-body-sm text-neutral-700 hover:bg-surface-hover disabled:opacity-50"
          :disabled="busy || store.processing"
          @click="retryFailed"
        >
          <RotateCcw class="h-3.5 w-3.5" />
          重试失败
        </button>
      </div>
      <WindowControls />
    </header>

    <div class="flex min-h-0 flex-1">
      <!-- 库列表 -->
      <aside class="flex w-52 shrink-0 flex-col border-r border-neutral-200">
        <div class="flex items-center justify-between px-3 pt-3 pb-1">
          <span class="text-body-sm font-medium text-neutral-500">知识库</span>
          <button
            class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-neutral-500 hover:bg-surface-hover"
            title="新建知识库"
            @click="createBase"
          >
            <Plus class="h-3.5 w-3.5" />
          </button>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          <button
            v-for="base in store.bases"
            :key="base.id"
            class="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-body text-neutral-700 hover:bg-surface-hover"
            :class="base.id === store.activeBaseId && 'bg-surface-active font-medium text-neutral-900'"
            @click="store.selectBase(base.id)"
          >
            <Database class="h-3.5 w-3.5 text-neutral-500" />
            <span class="truncate">{{ base.name }}</span>
          </button>
        </div>
        <div v-if="store.activeBase && !store.activeBase.isDefault" class="border-t border-neutral-100 p-2">
          <button
            class="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-body-sm text-rose-600 hover:bg-rose-50"
            @click="deleteBase"
          >
            <Trash2 class="h-3.5 w-3.5" />
            删除当前库
          </button>
        </div>
      </aside>

      <!-- 文件区 -->
      <main class="flex min-w-0 flex-1 flex-col">
        <div class="flex h-10 shrink-0 items-center gap-1 border-b border-neutral-100 px-3 text-body-sm text-neutral-500">
          <button class="cursor-pointer hover:text-neutral-900" @click="store.goTo(-1)">全部文件</button>
          <template v-for="(part, index) in store.breadcrumb" :key="part">
            <ChevronRight class="h-3 w-3 text-neutral-300" />
            <button class="cursor-pointer hover:text-neutral-900" @click="store.goTo(index)">{{ part }}</button>
          </template>
          <div class="ml-auto flex items-center gap-1.5">
            <button
              class="flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-neutral-700 hover:bg-surface-hover disabled:opacity-40"
              :disabled="!canPick || busy"
              @click="pickFiles"
            >
              <Upload class="h-3.5 w-3.5" />
              导入文件
            </button>
            <button
              class="flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-neutral-700 hover:bg-surface-hover disabled:opacity-40"
              :disabled="!canPick || busy"
              @click="pickFolder"
            >
              <FolderOpen class="h-3.5 w-3.5" />
              导入文件夹
            </button>
          </div>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto">
          <div v-if="store.loading" class="flex h-32 items-center justify-center text-body text-neutral-400">
            <Loader2 class="mr-2 h-4 w-4 animate-spin" />
            加载中…
          </div>
          <div
            v-else-if="store.currentNodes.length === 0"
            class="flex h-full flex-col items-center justify-center gap-2 text-center"
          >
            <BookOpen class="h-8 w-8 text-neutral-300" />
            <p class="text-body text-neutral-500">这个知识库还是空的</p>
            <p class="text-body-sm text-neutral-400">把文档、PDF 或笔记导入进来，整理后会生成可检索的 wiki 页</p>
          </div>
          <div v-else class="py-1">
            <div
              v-for="node in store.currentNodes"
              :key="node.id"
              class="mx-2 flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-body text-neutral-700 hover:bg-surface-hover"
              :class="selected?.id === node.id && 'bg-surface-active'"
              @click="openNode(node)"
            >
              <component
                :is="node.type === 'directory' ? Folder : FileText"
                class="h-4 w-4 shrink-0 text-neutral-400"
              />
              <span class="truncate">{{ node.name }}</span>
              <span v-if="node.type === 'directory'" class="text-body-sm text-neutral-400">
                {{ node.childCount ?? 0 }} 项
              </span>
              <template v-else>
                <span class="ml-auto shrink-0 text-body-sm text-neutral-400">{{ formatSize(node.size) }}</span>
                <span
                  v-if="store.statusOf(node)"
                  class="shrink-0 rounded px-1.5 py-px text-body-sm"
                  :class="statusClass[store.statusOf(node)!.status]"
                >
                  {{ statusText[store.statusOf(node)!.status] }}
                </span>
              </template>
            </div>
          </div>
        </div>
      </main>

      <!-- 右侧：设置 / 详情 -->
      <aside class="flex w-80 shrink-0 flex-col border-l border-neutral-200">
        <div class="flex h-10 items-center gap-1.5 border-b border-neutral-100 px-3">
          <Settings2 class="h-3.5 w-3.5 text-neutral-500" />
          <span class="text-body font-medium text-neutral-800">加工设置</span>
        </div>
        <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          <label class="flex items-center justify-between text-body text-neutral-700">
            <span>启用知识库</span>
            <input v-model="draft.enabled" type="checkbox" class="h-4 w-4 accent-blue-600" />
          </label>

          <label class="block text-body-sm text-neutral-500">
            整理间隔
            <select
              v-model.number="draft.pollIntervalMinutes"
              class="mt-1 h-8 w-full rounded-md border border-neutral-200 bg-white px-2 text-body text-neutral-800"
            >
              <option :value="0">仅手动</option>
              <option :value="3">每 3 分钟</option>
              <option :value="5">每 5 分钟</option>
              <option :value="10">每 10 分钟</option>
              <option :value="30">每 30 分钟</option>
            </select>
          </label>

          <label class="block text-body-sm text-neutral-500">
            加工引擎
            <select
              v-model="draft.processingEngineId"
              class="mt-1 h-8 w-full rounded-md border border-neutral-200 bg-white px-2 text-body text-neutral-800"
            >
              <option value="lightr_agent">Lightr Agent</option>
              <option value="open_code">OpenCode</option>
              <option value="claude_code">Claude Code</option>
              <option value="codex">Codex</option>
            </select>
          </label>

          <label class="block text-body-sm text-neutral-500">
            加工模型
            <input
              v-model="draft.processingModelKey"
              placeholder="模型 id，例如 glm-5（与所选引擎的模型列表一致）"
              class="mt-1 h-8 w-full rounded-md border border-neutral-200 bg-white px-2 text-body text-neutral-800 placeholder:text-neutral-300"
            />
          </label>

          <label class="block text-body-sm text-neutral-500">
            并发数（1–8）
            <input
              v-model.number="draft.agentConcurrency"
              type="number"
              min="1"
              max="8"
              class="mt-1 h-8 w-full rounded-md border border-neutral-200 bg-white px-2 text-body text-neutral-800"
            />
          </label>

          <p v-if="!hasModel" class="rounded-md bg-amber-50 px-2 py-1.5 text-body-sm text-amber-700">
            未配置加工模型时，自动整理不会启动；仍可导入文件并手动整理。
          </p>

          <div class="flex gap-2">
            <button
              class="h-8 flex-1 cursor-pointer rounded-md bg-neutral-900 text-body text-white hover:bg-neutral-800"
              @click="saveSettings"
            >
              保存设置
            </button>
            <button
              class="h-8 cursor-pointer rounded-md border border-neutral-200 px-2 text-body text-neutral-600 hover:bg-surface-hover"
              title="清空全部 wiki 产物（原始文件保留）"
              @click="clearWiki"
            >
              清空 wiki
            </button>
          </div>

          <div v-if="selected" class="space-y-2 border-t border-neutral-100 pt-3">
            <p class="truncate text-body font-medium text-neutral-800">{{ selected.name }}</p>
            <p class="text-body-sm text-neutral-500">
              状态：{{ currentStatus ? statusText[currentStatus.status] : '未加工' }}
            </p>
            <button
              class="flex h-7 cursor-pointer items-center gap-1 rounded-md border border-neutral-200 px-2 text-body-sm text-neutral-700 hover:bg-surface-hover"
              @click="viewWiki"
            >
              <Eye class="h-3.5 w-3.5" />
              查看 wiki 页
            </button>
            <button
              class="flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-body-sm text-rose-600 hover:bg-rose-50"
              @click="removeNode(selected)"
            >
              <Trash2 class="h-3.5 w-3.5" />
              删除原始文件
            </button>
          </div>

          <p v-if="store.error" class="rounded-md bg-rose-50 px-2 py-1.5 text-body-sm text-rose-700">
            {{ store.error }}
          </p>
        </div>
      </aside>
    </div>

    <!-- wiki 预览 -->
    <div
      v-if="preview"
      class="absolute inset-0 z-30 flex items-center justify-center bg-black/30 p-6"
      @click.self="preview = null"
    >
      <div class="flex max-h-full w-full max-w-3xl flex-col rounded-xl bg-white shadow-xl">
        <div class="flex h-11 items-center justify-between border-b border-neutral-100 px-4">
          <span class="truncate text-body font-medium text-neutral-900">{{ preview.title }}</span>
          <button class="cursor-pointer text-body-sm text-neutral-500 hover:text-neutral-900" @click="preview = null">
            关闭
          </button>
        </div>
        <pre class="min-h-0 flex-1 overflow-auto whitespace-pre-wrap p-4 font-mono text-body-sm text-neutral-700">{{ preview.content }}</pre>
      </div>
    </div>
  </div>
</template>
