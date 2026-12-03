<script setup lang="ts">
import { computed } from 'vue'
import type { TokenUsage } from '../../../types/session'
import { formatDuration, formatTokens } from '../../../utils/time'

const props = defineProps<{ usage: TokenUsage; durationMs: number }>()

const percent = computed(() =>
  props.usage.contextWindow > 0
    ? Math.min(100, (props.usage.total / props.usage.contextWindow) * 100)
    : 0,
)

const hasData = computed(() => props.usage.total > 0)

const barColor = computed(() => {
  if (percent.value > 85) return 'bg-red-400'
  if (percent.value > 60) return 'bg-amber-400'
  return 'bg-blue-400'
})
</script>

<template>
  <div>
    <div class="grid grid-cols-3 gap-2">
      <div class="rounded-md border border-line bg-surface-panel/60 px-2.5 py-2">
        <!-- total 的语义是当前上下文占用（usage_update.used），不是四项 token 之和 -->
        <div class="text-body-sm text-neutral-500">上下文占用</div>
        <div class="mt-0.5 text-title-sm font-semibold text-neutral-900">{{ formatTokens(usage.total) }}</div>
      </div>
      <div class="rounded-md border border-line bg-surface-panel/60 px-2.5 py-2">
        <div class="text-body-sm text-neutral-500">输入</div>
        <div class="mt-0.5 text-title-sm font-semibold text-neutral-900">{{ formatTokens(usage.input) }}</div>
      </div>
      <div class="rounded-md border border-line bg-surface-panel/60 px-2.5 py-2">
        <div class="text-body-sm text-neutral-500">输出</div>
        <div class="mt-0.5 text-title-sm font-semibold text-neutral-900">{{ formatTokens(usage.output) }}</div>
      </div>
    </div>

    <div class="mt-3">
      <div class="flex items-center justify-between text-body-sm">
        <span class="text-neutral-500">上下文窗口</span>
        <span class="text-neutral-700">
          {{ formatTokens(usage.total) }} / {{ formatTokens(usage.contextWindow) }}
          <span class="ml-1 font-medium" :class="percent > 85 ? 'text-red-500' : 'text-neutral-700'">
            {{ percent.toFixed(1) }}%
          </span>
        </span>
      </div>
      <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-neutral-200">
        <div
          class="h-full rounded-full transition-all"
          :class="barColor"
          :style="{ width: `${hasData ? Math.max(percent, 1) : 0}%` }"
        />
      </div>
      <p v-if="!hasData" class="mt-1.5 text-body-sm text-neutral-500">暂无用量数据</p>
    </div>

    <div class="mt-3 flex items-center justify-between text-body-sm">
      <span class="text-neutral-500">本次会话耗时</span>
      <span class="text-neutral-700">{{ formatDuration(durationMs) }}</span>
    </div>
  </div>
</template>
