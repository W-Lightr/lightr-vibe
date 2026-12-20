<script setup lang="ts">
// 文档创作首页：问候语 + 新建卡片 + 最近文件列表（仿 GenOffice 首页布局）。
// why: 进入独立窗口先看到「最近 / 收藏」而不是直接落到空白编辑器，
// 三类文档与最近记录都在这一页完成选择。
import { computed, ref } from 'vue'
import { Clock3, FileText, FolderOpen, Presentation, Search, Star, Table2, Wand2, X } from 'lucide-vue-next'
import { useDialog } from 'naive-ui'
import type { Component } from 'vue'
import { officeRecentEntries, removeRecent, toggleRecentStar } from '../../../services/officeRecent'
import type { OfficeMode } from '../../../types/office'
import OoxmlToolDialog from './OoxmlToolDialog.vue'

const ooxmlOpen = ref(false)

const filter = defineModel<'recent' | 'starred'>('filter', { required: true })
const dialog = useDialog()
function forget(id: string, title: string) {
  dialog.warning({
    title: '从最近使用移除？',
    content: `「${title}」将从工作台、最近使用和收藏中移除。本地导出的文件不会删除。`,
    positiveText: '移除', negativeText: '取消', onPositiveClick: () => removeRecent(id),
  })
}
const emit = defineEmits<{ create: [kind: OfficeMode]; open: [kind: OfficeMode, id: string]; import: [] }>()

interface KindMeta {
  label: string
  icon: Component
  /** 卡片图标底色：沿用 Word / Excel / PowerPoint 的品牌色，便于一眼区分 */
  color: string
  ext: string
  cardTitle: string
}

const kindMeta: Record<OfficeMode, KindMeta> = {
  doc: {
    label: '文档',
    icon: FileText,
    color: 'bg-[#185abd]',
    ext: '.docx',
    cardTitle: 'AI 文档',
  },
  sheet: {
    label: '表格',
    icon: Table2,
    color: 'bg-[#217346]',
    ext: '.xlsx',
    cardTitle: 'AI 表格',
  },
  slide: {
    label: '演示',
    icon: Presentation,
    color: 'bg-[#c43e1c]',
    ext: '.pptx',
    cardTitle: 'AI 演示',
  },
}

const cards: OfficeMode[] = ['doc', 'sheet', 'slide']
const tabs: { value: 'all' | OfficeMode; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'doc', label: '文档' },
  { value: 'sheet', label: '表格' },
  { value: 'slide', label: '演示' },
]

const query = ref('')
const activeTab = ref<'all' | OfficeMode>('all')

const greeting = computed(() => {
  const hour = new Date().getHours()
  if (hour < 5) return '夜深了。'
  if (hour < 11) return '早上好。'
  if (hour < 13) return '中午好。'
  if (hour < 18) return '下午好。'
  return '晚上好。'
})

const visibleEntries = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return officeRecentEntries.value
    .filter((entry) => (filter.value === 'starred' ? entry.starred : true))
    .filter((entry) => (activeTab.value === 'all' ? true : entry.kind === activeTab.value))
    .filter((entry) => {
      if (!keyword) return true
      const meta = kindMeta[entry.kind]
      return (
        entry.title.toLowerCase().includes(keyword) ||
        meta.label.includes(keyword) ||
        meta.ext.includes(keyword)
      )
    })
})

const emptyText = computed(() => {
  if (query.value.trim()) return '没有匹配的文件 — 换个关键词试试。'
  if (filter.value === 'starred') return '还没有收藏的文件 — 在最近文件里点星标即可收藏。'
  return '暂无最近文件 — 新建一个文档开始创作。'
})

/** 最近时间：今天显示时刻，更早显示日期，和文件管理器的心智一致 */
function formatUpdatedAt(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) {
    return `今天 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return '昨天'
  }
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`
}
</script>

<template>
  <section class="min-h-0 flex-1 overflow-y-auto bg-surface-raised">
    <div class="mx-auto w-full max-w-[900px] px-10 py-10">
      <header>
        <p class="text-[26px] leading-9 font-semibold tracking-tight text-neutral-900">
          {{ greeting }}
        </p>
        <p class="text-[26px] leading-9 font-semibold tracking-tight text-neutral-900">
          想做点什么新的？
        </p>
      </header>

      <!-- 新建卡片：三类文档各自独立入口 -->
      <div class="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <button
          v-for="kind in cards"
          :key="kind"
          class="group flex cursor-pointer flex-col items-start rounded-xl border border-line-subtle bg-surface-raised p-4 text-left transition-all hover:-translate-y-0.5 hover:border-line hover:shadow-elev-2"
          @click="emit('create', kind)"
        >
          <span
            class="flex h-9 w-9 items-center justify-center rounded-lg text-white shadow-elev-1"
            :class="kindMeta[kind].color"
          >
            <component :is="kindMeta[kind].icon" class="h-4.5 w-4.5" />
          </span>
          <span class="mt-3 flex items-center gap-1.5">
            <span class="text-body font-semibold text-neutral-900">
              {{ kindMeta[kind].cardTitle }}
            </span>
            <span class="rounded bg-[#e8f0fe] px-1 py-0.5 text-micro font-medium text-[#1a73e8]">
              AI
            </span>
          </span>
          <span class="mt-1 text-caption text-neutral-400">{{ kindMeta[kind].ext }}</span>
        </button>

        <!-- 本地文件按类型进入对应编辑器。 -->
        <button
          class="group flex cursor-pointer flex-col items-start rounded-xl border border-line-subtle bg-surface-raised p-4 text-left transition-all hover:-translate-y-0.5 hover:border-line hover:shadow-elev-2"
          @click="emit('import')"
        >
          <span
            class="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface-panel text-neutral-600"
          >
            <FolderOpen class="h-4.5 w-4.5" />
          </span>
          <span class="mt-3 text-body font-semibold text-neutral-900">打开本地文件</span>
          <span class="mt-1 text-caption text-neutral-400">文档、表格、演示等</span>
        </button>

        <!-- OOXML 样式工具：直接改 docx 样式定义（批量字体等）。 -->
        <button
          class="group flex cursor-pointer flex-col items-start rounded-xl border border-line-subtle bg-surface-raised p-4 text-left transition-all hover:-translate-y-0.5 hover:border-line hover:shadow-elev-2"
          @click="ooxmlOpen = true"
        >
          <span
            class="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface-panel text-neutral-600"
          >
            <Wand2 class="h-4.5 w-4.5" />
          </span>
          <span class="mt-3 text-body font-semibold text-neutral-900">Word 样式工具</span>
          <span class="mt-1 text-caption text-neutral-400">批量改字体（OOXML）</span>
        </button>
      </div>

      <!-- 过滤 / 搜索 -->
      <div class="mt-8 flex flex-wrap items-center gap-3">
        <div class="flex items-center gap-1 rounded-lg bg-surface-panel p-1">
          <button
            v-for="tab in tabs"
            :key="tab.value"
            class="cursor-pointer rounded-md px-3 py-1.5 text-body-sm transition-colors"
            :class="
              activeTab === tab.value
                ? 'bg-surface-raised font-medium text-neutral-900 shadow-elev-1'
                : 'text-neutral-500 hover:text-neutral-800'
            "
            @click="activeTab = tab.value"
          >
            {{ tab.label }}
          </button>
        </div>

        <div class="relative ml-auto w-full max-w-[280px]">
          <Search class="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
          <input
            v-model="query"
            class="field-focus h-9 w-full rounded-lg border border-line bg-surface-raised pr-3 pl-8 text-body-sm text-neutral-800 outline-none placeholder:text-neutral-400"
            placeholder="搜索文件名和内容…"
            aria-label="搜索文件"
          />
        </div>

        <span class="tnum shrink-0 text-caption text-neutral-500">
          {{ filter === 'starred' ? '收藏' : '最近使用' }} {{ visibleEntries.length }} 个文件
        </span>
      </div>

      <!-- 最近文件 -->
      <div v-if="visibleEntries.length > 0" class="mt-5 flex flex-col gap-2">
        <div
          v-for="entry in visibleEntries"
          :key="entry.id"
          class="group flex items-center gap-3 rounded-xl border border-line-subtle bg-surface-raised px-4 py-3 transition-colors hover:border-line hover:bg-surface-hover"
        >
          <button class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left" @click="emit('open', entry.kind, entry.id)">
            <span
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white"
              :class="kindMeta[entry.kind].color"
            >
              <component :is="kindMeta[entry.kind].icon" class="h-4 w-4" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-body-sm font-medium text-neutral-900">
                {{ entry.title }}
              </span>
              <span class="mt-0.5 flex items-center gap-1.5 text-caption text-neutral-500">
                <span>{{ kindMeta[entry.kind].label }}</span>
                <span class="text-neutral-300">·</span>
                <Clock3 class="h-3 w-3" />
                <span>{{ formatUpdatedAt(entry.updatedAt) }}</span>
              </span>
            </span>
          </button>
          <button
            class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-surface-active"
            :class="entry.starred ? 'text-amber-500' : 'text-neutral-300 hover:text-neutral-500'"
            :title="entry.starred ? '取消收藏' : '收藏'"
            @click="toggleRecentStar(entry.id)"
          >
            <Star class="h-4 w-4" :fill="entry.starred ? 'currentColor' : 'none'" />
          </button>
          <button v-if="filter === 'recent'" class="cursor-pointer rounded-md p-1.5 text-neutral-500 opacity-0 group-hover:opacity-100 hover:bg-surface-active focus:opacity-100" title="从最近使用移除" @click="forget(entry.id, entry.title)"><X class="size-4" /></button>
        </div>
      </div>

      <!-- 空状态 -->
      <div v-else class="mt-24 flex flex-col items-center justify-center gap-3 text-center">
        <FileText class="h-10 w-10 text-neutral-300" />
        <p class="text-caption text-neutral-400">{{ emptyText }}</p>
        <p v-if="filter === 'recent' && !query" class="text-micro text-neutral-400">
          新建文件后，点击保存或按 Ctrl+S，即可在这里继续编辑。
        </p>
      </div>
    </div>
  </section>

  <OoxmlToolDialog :open="ooxmlOpen" @close="ooxmlOpen = false" />
</template>
