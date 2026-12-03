<script setup lang="ts">
// 浏览器标签条：多标签、标题、加载态、关闭与新建。
import { Globe, LoaderCircle, Plus, X } from 'lucide-vue-next'
import type { BrowserTabState } from '../../../../types/browser'
import { useBrowserStore } from '../../../../stores/browser'

const store = useBrowserStore()

/** 标题回退顺序：页面标题 → URL host → 新标签页。 */
function title(tab: BrowserTabState): string {
  const text = tab.title?.trim()
  if (text) return text
  if (tab.url && tab.url !== 'about:blank') {
    try {
      const host = new URL(tab.url).host
      if (host) return host
    } catch {
      // 非法 URL 直接显示原文
    }
    return tab.url
  }
  return '新标签页'
}
</script>

<template>
  <div
    class="flex h-8 shrink-0 items-stretch gap-1 overflow-x-auto border-b border-line px-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
  >
    <div
      v-for="tab in store.tabs"
      :key="tab.id"
      class="group flex min-w-0 max-w-56 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2"
      :class="
        tab.id === store.activeTabId
          ? 'bg-surface-active text-neutral-900'
          : 'text-neutral-500 hover:bg-surface-hover'
      "
      :title="title(tab)"
      @click="store.activateTab(tab.id)"
    >
      <LoaderCircle v-if="tab.loading" class="h-3 w-3 shrink-0 animate-spin text-blue-500" />
      <Globe v-else class="h-3 w-3 shrink-0 text-neutral-500" />
      <span class="min-w-0 flex-1 truncate text-body-sm">{{ title(tab) }}</span>
      <button
        class="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-neutral-500 opacity-0 hover:bg-neutral-300/70 hover:text-neutral-800 group-hover:opacity-100 focus-visible:opacity-100"
        title="关闭标签"
        @click.stop="store.closeTab(tab.id)"
      >
        <X class="h-3 w-3" />
      </button>
    </div>

    <button
      class="flex h-8 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-500 hover:bg-surface-hover"
      title="新建标签页"
      @click="store.openTab()"
    >
      <Plus class="h-3.5 w-3.5" />
    </button>
  </div>
</template>
