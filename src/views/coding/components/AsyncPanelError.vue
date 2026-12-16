<script setup lang="ts">
// 异步面板（编辑器/差异视图）chunk 加载失败时的兜底：展示原因并提供重试。
// 由 defineAsyncComponent 注入 error / retry props。
import { TriangleAlert } from 'lucide-vue-next'

const props = defineProps<{
  error?: Error
  retry?: () => void
}>()
</script>

<template>
  <div class="flex h-full w-full flex-col items-center justify-center gap-2 bg-white px-6 text-center">
    <TriangleAlert class="h-6 w-6 text-amber-400" />
    <p class="text-body-sm text-neutral-500">模块加载失败{{ props.error ? `：${props.error.message}` : '' }}</p>
    <button
      v-if="props.retry"
      class="cursor-pointer rounded-md border border-line bg-white px-3 py-1 text-body-sm text-neutral-700 hover:bg-surface-panel"
      @click="props.retry?.()"
    >
      点击重试
    </button>
  </div>
</template>
