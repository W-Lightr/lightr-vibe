<script setup lang="ts">
// 浏览器页签容器：标签条 → 工具栏 → 原生表面 → 一行错误提示。
// 首次进入且没有标签时自动开一个 blank 标签；关闭最后一个标签后保持空状态，
// 不自动重开（避免「关了又开」）。
// eval 逐条确认时，页面暂时隐藏（design §6.3），确认卡以居中弹层浮在表面区上，
// 工具栏保持可见；弹层是 HTML，必须等原生表面挂起后才能完整显示。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Globe, X } from 'lucide-vue-next'
import type { EvalRequestEvent } from '../../../../types/browser'
import { useBrowserStore } from '../../../../stores/browser'
import BrowserTabStrip from './BrowserTabStrip.vue'
import BrowserToolbar from './BrowserToolbar.vue'
import BrowserSurfaceHost from './BrowserSurfaceHost.vue'
import BrowserEvalConfirm from './BrowserEvalConfirm.vue'

const store = useBrowserStore()
/** 初始化是异步的：面板可能在这之前被切走，别留下一个没人看的原生表面。 */
let disposed = false
/** 提交回答期间禁用两个按钮，避免重复 decide。 */
const deciding = ref(false)

/**
 * 确认卡跟随宿主单槽，而不是当前标签：用户切走标签后卡片不能消失，否则
 * 倒计时停在半路、`surfaceSuspended` 会一直挂起所有表面。请求到达时 store
 * 已切到对应标签；卡片里的标题/origin 足以说明作用对象。
 */
const evalRequest = computed<EvalRequestEvent | null>(() => store.pendingEvalRequest)

async function onEvalDecide(accept: boolean): Promise<void> {
  if (deciding.value) return
  deciding.value = true
  try {
    await store.decideEval(accept)
  } finally {
    deciding.value = false
  }
}

onMounted(() => {
  void (async () => {
    await store.initialize()
    if (disposed || store.hasTabs) return
    await store.openTab()
  })()
})

onBeforeUnmount(() => {
  disposed = true
  // 不清 pendingEvalRequest：用户可能只是切到别的右栏页签再回来。
  // 面板不在时原生表面保持隐藏；Rust 侧 120 秒后仍会按拒绝收尾。
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <BrowserTabStrip v-if="store.hasTabs" />

    <!-- 命令失败只显示一行，不弹 toast -->
    <div
      v-if="store.lastError"
      class="flex shrink-0 items-center gap-2 border-b border-red-100 bg-red-50 px-2 py-1 text-caption text-red-600"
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
      <!-- 原生表面宿主：占位元素撑满剩余空间；确认卡浮在它上面，不改动布局 -->
      <div class="relative min-h-0 flex-1">
        <BrowserSurfaceHost />
        <div
          v-if="evalRequest"
          class="absolute inset-0 z-10 flex items-center justify-center bg-neutral-900/25 p-4"
        >
          <BrowserEvalConfirm
            :key="evalRequest.requestId"
            :request="evalRequest"
            :busy="deciding"
            @decide="onEvalDecide"
          />
        </div>
      </div>
    </template>

    <div v-else class="flex flex-1 flex-col items-center justify-center gap-3 text-neutral-500">
      <Globe class="h-8 w-8 text-neutral-300" />
      <p class="text-sm">还没有标签</p>
      <button
        class="cursor-pointer rounded-md border border-line bg-white px-3 py-1.5 text-body-sm text-neutral-700 hover:bg-surface-panel"
        @click="store.openTab()"
      >
        新建标签页
      </button>
    </div>
  </div>
</template>
