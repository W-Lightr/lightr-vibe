<script setup lang="ts">
// 左侧导航：品牌 + 最近 / 收藏 + 我的文档（三类编辑器）+ Agent 状态。
// why: 首页与编辑器共用同一栏，用户在任何视图都能一键回到最近列表。
import { computed, onMounted, ref } from 'vue'
import {
  Bot,
  Clock3,
  FileText,
  FolderOpen,
  Layers,
  Presentation,
  Star,
  Table2,
} from 'lucide-vue-next'
import type { Component } from 'vue'
import { officeRecentEntries } from '../../../services/officeRecent'
import type { OfficeMode, OfficeView } from '../../../types/office'
import { isTauri } from '../../../utils/isTauri'

const view = defineModel<OfficeView>('view', { required: true })
const filter = defineModel<'recent' | 'starred'>('filter', { required: true })

const kinds: { kind: OfficeMode; label: string; icon: Component }[] = [
  { kind: 'doc', label: '文档', icon: FileText },
  { kind: 'sheet', label: '表格', icon: Table2 },
  { kind: 'slide', label: '演示', icon: Presentation },
]

const recentCount = computed(() => officeRecentEntries.value.length)
const starredCount = computed(() => officeRecentEntries.value.filter((entry) => entry.starred).length)
// 新 WebView 首次 setup 可能早于 Tauri internals 注入，挂载后再确认一次
const desktop = ref(isTauri())
onMounted(() => {
  desktop.value = isTauri()
})

// Tailwind 需要完整类名出现在源码里，这里集中成常量复用
const itemBase =
  'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-body-sm transition-colors'
const itemActive = 'bg-surface-active font-medium text-neutral-900'
const itemIdle = 'text-neutral-600 hover:bg-surface-hover hover:text-neutral-900'

function openHome(next: 'recent' | 'starred'): void {
  filter.value = next
  view.value = 'home'
}
</script>

<template>
  <aside class="flex w-60 shrink-0 flex-col border-r border-line-subtle bg-surface-panel">
    <div class="flex items-center gap-2 px-4 pt-4 pb-1">
      <span class="flex h-7 w-7 items-center justify-center rounded-lg bg-neutral-900 text-white">
        <Layers class="h-4 w-4" />
      </span>
      <span class="text-title font-semibold tracking-tight text-neutral-900">Lightr Office</span>
    </div>

    <nav class="mt-3 flex flex-col gap-0.5 px-2">
      <button
        :class="[itemBase, view === 'home' && filter === 'recent' ? itemActive : itemIdle]"
        @click="openHome('recent')"
      >
        <Clock3 class="h-4 w-4 shrink-0" :class="view === 'home' && filter === 'recent' ? '' : 'text-neutral-500'" />
        <span class="flex-1 text-left">最近</span>
        <span class="tnum text-caption text-neutral-400">{{ recentCount }}</span>
      </button>
      <button
        :class="[itemBase, view === 'home' && filter === 'starred' ? itemActive : itemIdle]"
        @click="openHome('starred')"
      >
        <Star class="h-4 w-4 shrink-0" :class="view === 'home' && filter === 'starred' ? '' : 'text-neutral-500'" />
        <span class="flex-1 text-left">收藏</span>
        <span class="tnum text-caption text-neutral-400">{{ starredCount }}</span>
      </button>
    </nav>

    <div class="mt-4 border-t border-line-subtle pt-3">
      <p class="px-4 text-micro font-medium tracking-wide text-neutral-400">文件夹</p>
      <nav class="mt-1 flex flex-col gap-0.5 px-2">
        <button
          :class="[itemBase, itemIdle]"
          @click="openHome('recent')"
        >
          <FolderOpen class="h-4 w-4 shrink-0 text-neutral-400" />
          <span class="flex-1 text-left">我的文档</span>
        </button>
        <button
          v-for="item in kinds"
          :key="item.kind"
          :class="[itemBase, 'pl-8', view === item.kind ? itemActive : itemIdle]"
          @click="view = item.kind"
        >
          <component
            :is="item.icon"
            class="h-3.5 w-3.5 shrink-0"
            :class="view === item.kind ? 'text-neutral-500' : 'text-neutral-400'"
          />
          <span class="flex-1 text-left">{{ item.label }}</span>
        </button>
      </nav>
    </div>

    <div class="mt-auto p-3">
      <div
        class="flex items-center gap-2 rounded-lg border border-line-subtle bg-surface-raised px-2.5 py-2 shadow-elev-1"
      >
        <Bot class="h-4 w-4 shrink-0 text-neutral-500" />
        <div class="min-w-0 flex-1">
          <p class="truncate text-caption font-medium text-neutral-700">Lightr Agent</p>
          <p class="truncate text-micro text-neutral-500">
            {{ desktop ? '随文档实时读写' : '浏览器预览不启动' }}
          </p>
        </div>
        <span
          class="h-1.5 w-1.5 shrink-0 rounded-full"
          :class="desktop ? 'bg-green-500' : 'bg-neutral-300'"
        />
      </div>
    </div>
  </aside>
</template>
