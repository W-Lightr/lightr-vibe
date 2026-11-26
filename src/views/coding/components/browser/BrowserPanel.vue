<script setup lang="ts">
// 浏览器页签容器：标签条 → 工具栏 → 原生表面 → 一行错误提示。
// 首次进入且没有标签时自动开一个 blank 标签；关闭最后一个标签后保持空状态，
// 不自动重开（避免「关了又开」）。
import { onBeforeUnmount, onMounted } from 'vue'
import { Globe, X } from 'lucide-vue-next'
import { useBrowserStore } from '../../../../stores/browser'
import BrowserTabStrip from './BrowserTabStrip.vue'
import BrowserToolbar from './BrowserToolbar.vue'
import BrowserSurfaceHost from './BrowserSurfaceHost.vue'

const store = useBrowserStore()
/** 初始化是异步的：面板可能在这之前被切走，别留下一个没人看的原生表面。 */
let disposed = false

onMounted(() => {
  void (async () => {
    await store.initialize()
    if (disposed || store.hasTabs) return
    await store.openTab()
  })()
})

onBeforeUnmount(() => {
  disposed = true
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <BrowserTabStrip v-if="store.hasTabs" />

    <!-- 命令失败只显示一行，不弹 toast -->
    <div
      v-if="store.lastError"
      class="flex shrink-0 items-center gap-2 border-b border-red-100 bg-red-50 px-2 py-1 text-[11px] text-red-600"
    >
      <span class="min-w-0 flex-1 truncate">{{ store.lastError.message }}</span>
      <button
        class="shrink-0 cursor-pointer rounded p-0.5 hover:bg-red-100"
        title="关闭提示"
        @click="store.clearError()"
      >
        <X class="h-3 w-3" />
      </button>
    </div>

    <template v-if="store.hasTabs">
      <BrowserToolbar />
      <!-- 原生表面宿主：占位元素撑满剩余空间 -->
      <div class="min-h-0 flex-1">
        <BrowserSurfaceHost />
      </div>
    </template>

    <div v-else class="flex flex-1 flex-col items-center justify-center gap-3 text-neutral-400">
      <Globe class="h-8 w-8 text-neutral-300" />
      <p class="text-sm">还没有标签</p>
      <button
        class="cursor-pointer rounded-md border border-neutral-200 bg-white px-3 py-1.5 text-xs text-neutral-600 hover:bg-neutral-50"
        @click="store.openTab()"
      >
        新建标签页
      </button>
    </div>
  </div>
</template>
