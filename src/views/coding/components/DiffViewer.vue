<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ChevronRight, FileCode2, Folder, FolderOpen, List, ListTree, RefreshCw } from 'lucide-vue-next'
import { buildChangeTree, changeRows } from '../gitChangeTree'
import { useWorkspaceStore } from '../../../stores/workspace'
import { useSessionStore } from '../../../stores/session'
import { listChanges, openComparison, type Change } from '../../../services/gitChanges'

const workspace = useWorkspaceStore()
const sessions = useSessionStore()
const root = computed(() => sessions.get(workspace.activeSessionId)?.cwd)
const files = ref<Change[]>([])
const expanded = ref(true)
const grouped = ref(false)
const collapsed = ref(new Set<string>())
const tree = computed(() => buildChangeTree(files.value))
const rows = computed(() => grouped.value
  ? changeRows(tree.value, collapsed.value)
  : files.value.map(file => ({ kind: 'file' as const, file, depth: 0 })))

function toggleFolder(path: string) {
  if (!collapsed.value.delete(path)) collapsed.value.add(path)
}
const selected = ref('')
const error = ref('')
const loading = ref(false)
let request = 0

async function refresh() {
  const id = ++request
  error.value = ''
  loading.value = !!root.value
  if (!root.value) return
  try {
    const result = await listChanges(root.value)
    if (id === request) files.value = result
  } catch (e) {
    if (id !== request) return
    files.value = []
    error.value = String(e).includes('not a git repository') ? '当前目录不是 Git 仓库' : String(e)
  } finally {
    if (id === request) loading.value = false
  }
}

watch(root, () => {
  expanded.value = true
  collapsed.value.clear()
  files.value = []
  selected.value = ''
  void refresh()
}, { immediate: true })
onMounted(() => window.addEventListener('focus', refresh))
onUnmounted(() => window.removeEventListener('focus', refresh))

async function open(path: string) {
  if (!root.value) return
  selected.value = path
  try {
    await openComparison(root.value, path)
  } catch (e) {
    error.value = String(e)
  }
}

function style(status: string) {
  if (status.includes('U') || ['AA', 'DD'].includes(status)) return 'text-orange-600'
  if (status.includes('D')) return 'text-red-600'
  if (status.includes('A') || status === '??') return 'text-emerald-600'
  return 'text-blue-600'
}
</script>

<template>
  <section class="flex h-full flex-col text-xs">
    <div class="flex items-center px-2 py-1">
      <button class="flex flex-1 items-center gap-1 py-1 font-medium" :aria-expanded="expanded" @click="expanded = !expanded">
        <ChevronRight class="size-4" :class="{ 'rotate-90': expanded }" />
        更改 <span class="text-neutral-500">{{ files.length }} 个文件</span>
      </button>
      <button :title="grouped ? '切换为平铺列表' : '按目录显示'" class="rounded p-1 hover:bg-surface-hover"
        @click="grouped = !grouped">
        <List v-if="grouped" class="size-3.5" />
        <ListTree v-else class="size-3.5" />
      </button>
      <button title="刷新 Git 变更" class="rounded p-1 hover:bg-surface-hover" :disabled="loading" @click="refresh">
        <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" />
      </button>
    </div>
    <p v-if="error" class="break-all p-3 text-neutral-500">{{ error }}</p>
    <p v-else-if="!files.length" class="p-3 text-neutral-500">
      {{ !root ? '请先选择项目会话' : loading ? '正在读取变更…' : '工作区没有变更' }}
    </p>
    <div v-if="expanded" class="min-h-0 overflow-auto px-1">
      <template v-for="row in rows" :key="row.kind === 'folder' ? 'dir:' + row.path : row.file.status + row.file.path">
        <button v-if="row.kind === 'folder'" class="flex h-7 w-full items-center gap-1 rounded pr-2 hover:bg-surface-hover"
          :style="{ paddingLeft: 6 + row.depth * 14 + 'px' }" :title="row.path"
          :aria-expanded="!collapsed.has(row.path)" @click="toggleFolder(row.path)">
          <ChevronRight class="size-3.5 shrink-0" :class="{ 'rotate-90': !collapsed.has(row.path) }" />
          <component :is="collapsed.has(row.path) ? Folder : FolderOpen" class="size-3.5 shrink-0 text-amber-600" />
          <span class="truncate">{{ row.name }}</span>
          <span class="ml-auto text-neutral-500">{{ row.count }}</span>
        </button>
        <button v-else class="flex h-7 w-full items-center gap-1.5 rounded pr-2 text-left"
          :style="{ paddingLeft: 24 + row.depth * 14 + 'px' }"
          :class="selected === row.file.path ? 'bg-blue-100' : 'hover:bg-surface-hover'"
          :title="(row.file.previous ? row.file.previous + ' → ' : '') + row.file.path + ' · 双击查看对比'"
          @click="selected = row.file.path" @dblclick="open(row.file.path)" @keydown.enter.prevent="open(row.file.path)">
          <FileCode2 class="size-3.5 shrink-0 text-neutral-500" />
          <span class="truncate" :class="[style(row.file.status), { 'max-w-[70%]': !grouped }]">{{ row.file.path.split('/').pop() }}</span>
          <span v-if="!grouped" class="flex-1 truncate text-neutral-400">{{ row.file.path.slice(0, row.file.path.lastIndexOf('/') + 1) }}</span>
          <span class="ml-auto font-mono" :class="style(row.file.status)">{{ row.file.status.trim() }}</span>
        </button>
      </template>
    </div>
  </section>
</template>
