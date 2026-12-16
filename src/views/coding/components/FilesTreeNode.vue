<script setup lang="ts">
// 文件树节点（递归组件）：目录行 + 懒加载子级 / 文件行（双击打开）。
// 展开、缓存、loading、错误状态经 filesTreeState 控制器（inject）共享。
import { computed, inject } from 'vue'
import {
  Folder,
  FolderCode,
  FolderCog,
  FolderGit,
  FolderPen,
  FolderCheck,
  FolderArchive,
  FolderOpen,
  ChevronRight,
  LoaderCircle,
  RefreshCw,
} from 'lucide-vue-next'
import type { DirEntry } from '../../../types/project'
import FileTypeIcon from '../../../components/FileTypeIcon.vue'
import { treeControllerKey } from './filesTreeState'

const props = defineProps<{ entry: DirEntry; absPath: string; depth: number }>()

const tree = inject(treeControllerKey)
const expanded = computed(() => tree?.isExpanded(props.absPath))
const folder = computed(() => {
  switch (props.entry.name.toLowerCase()) {
    case 'src':
    case 'components':
      return { icon: FolderCode, color: 'text-blue-600' }
    case 'docs':
    case 'doc':
      return { icon: FolderPen, color: 'text-cyan-600' }
    case 'config':
    case '.vscode':
      return { icon: FolderCog, color: 'text-slate-500' }
    case '.git':
    case '.github':
      return { icon: FolderGit, color: 'text-orange-600' }
    case 'tests':
    case 'test':
      return { icon: FolderCheck, color: 'text-emerald-600' }
    case 'node_modules':
    case 'dist':
    case 'target':
      return { icon: FolderArchive, color: 'text-violet-500' }
    default:
      return { icon: Folder, color: 'text-amber-600' }
  }
})

function onRowClick() {
  if (props.entry.type === 'dir') tree?.toggle(props.absPath)
}

function onFileDblClick() {
  if (props.entry.type === 'file') tree?.openFile(props.absPath, props.entry.name)
}
</script>

<template>
  <div>
    <!-- 节点行 -->
    <div
      class="flex cursor-pointer items-center gap-1.5 rounded-md py-1 pr-2 text-body-lg text-neutral-700 hover:bg-surface-hover"
      :style="{ paddingLeft: `${depth * 14 + 8}px` }"
      :title="entry.type === 'file' ? `双击打开 ${entry.name}` : entry.name"
      @click="onRowClick"
      @dblclick="onFileDblClick"
    >
      <template v-if="entry.type === 'dir'">
        <ChevronRight
          class="h-3 w-3 shrink-0 text-neutral-500 transition-transform"
          :class="expanded && 'rotate-90'"
        />
        <component
          :is="expanded ? FolderOpen : folder.icon"
          class="h-4 w-4 shrink-0 fill-current"
          fill-opacity="0.2"
          :class="folder.color"
        />
      </template>
      <template v-else>
        <!-- 文件行占位缩进：与目录行的箭头对齐 -->
        <span class="w-3 shrink-0" />
        <FileTypeIcon :name="entry.name" type="file" size="inline" />
      </template>
      <span class="min-w-0 flex-1 truncate">{{ entry.name }}</span>
    </div>

    <!-- 目录子级：loading spin / 错误行内提示 + 重试 / 空占位 / 递归节点 -->
    <template v-if="entry.type === 'dir' && tree && expanded">
      <div
        v-if="tree.isLoading(absPath)"
        class="flex items-center gap-1.5 py-1 pr-2 text-body-sm text-neutral-500"
        :style="{ paddingLeft: `${(depth + 1) * 14 + 8}px` }"
      >
        <LoaderCircle class="h-3 w-3 animate-spin text-blue-500" />
        加载中…
      </div>
      <div
        v-else-if="tree.errorOf(absPath)"
        class="flex items-center gap-1.5 py-1 pr-2 text-body-sm text-red-500"
        :style="{ paddingLeft: `${(depth + 1) * 14 + 8}px` }"
      >
        <span class="min-w-0 flex-1 truncate">{{ tree.errorOf(absPath) }}</span>
        <button
          class="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-neutral-500 hover:bg-neutral-200 hover:text-neutral-700"
          title="重试"
          @click.stop="tree.retry(absPath)"
        >
          <RefreshCw class="h-3 w-3" />
        </button>
      </div>
      <template v-else-if="(tree.entriesOf(absPath) ?? []).length > 0">
        <FilesTreeNode
          v-for="child in tree.entriesOf(absPath)"
          :key="child.name"
          :entry="child"
          :abs-path="tree.joinPath(absPath, child.name)"
          :depth="depth + 1"
        />
      </template>
      <p
        v-else
        class="py-1 text-body-sm text-neutral-500"
        :style="{ paddingLeft: `${(depth + 1) * 14 + 8}px` }"
      >
        空
      </p>
    </template>
  </div>
</template>
