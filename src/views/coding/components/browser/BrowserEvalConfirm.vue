<script setup lang="ts">
// `browser_eval` 的逐条确认卡（design §6.3）。
// 只展示宿主送来的原文：origin / title / code。页面在此期间已被隐藏，
// 卡片下方提示这一点；用户回答后由 store 恢复原生表面。
// 组件不做任何权限判断，只把「允许/拒绝」回传给 store。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Clock, ShieldAlert, SquareTerminal } from 'lucide-vue-next'
import type { EvalRequestEvent } from '../../../../types/browser'

const props = defineProps<{ request: EvalRequestEvent; busy?: boolean }>()
const emit = defineEmits<{ decide: [accept: boolean] }>()

/** 剩余毫秒；归零即按拒绝处理，与 Rust 侧 120 秒兜底一致。 */
const remaining = ref(props.request.expiresAt - Date.now())
let timer: number | null = null
/** 只回答一次：倒计时归零与按钮点击可能同帧发生。 */
let answered = false

const seconds = computed(() => Math.max(0, Math.ceil(remaining.value / 1000)))
const countdown = computed(() => {
  const whole = seconds.value
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
})

function stopTimer(): void {
  if (timer !== null) {
    window.clearInterval(timer)
    timer = null
  }
}

function tick(): void {
  remaining.value = props.request.expiresAt - Date.now()
  if (remaining.value <= 0) {
    answered = true
    stopTimer()
    emit('decide', false)
  }
}

function decide(accept: boolean): void {
  if (answered) return
  answered = true
  stopTimer()
  emit('decide', accept)
}

onMounted(() => {
  tick()
  timer = window.setInterval(tick, 1000)
})

onBeforeUnmount(stopTimer)
</script>

<template>
  <div
    role="dialog"
    aria-modal="true"
    class="flex max-h-full w-full max-w-md flex-col rounded-xl border border-line bg-white p-3 shadow-elev-3"
  >
    <div class="flex items-start gap-2">
      <ShieldAlert class="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
      <div class="min-w-0 flex-1">
        <p class="text-body font-medium text-neutral-800">Agent 请求在此标签执行脚本</p>
        <p class="mt-0.5 truncate text-caption text-neutral-500" :title="request.title || request.origin">
          {{ request.title || '（无标题）' }} · {{ request.origin }}
        </p>
      </div>
      <span
        class="flex shrink-0 items-center gap-1 rounded-md bg-neutral-100 px-1.5 py-0.5 text-caption tabular-nums text-neutral-500"
        :class="seconds <= 10 && 'bg-amber-100 text-amber-700'"
      >
        <Clock class="h-3 w-3" />
        {{ countdown }}
      </span>
    </div>

    <div class="mt-2 flex shrink-0 items-center gap-1.5 text-caption text-neutral-500">
      <SquareTerminal class="h-3 w-3 shrink-0" />
      <span>以下代码将作为函数体在页面主世界运行；页面已暂时隐藏，确认后恢复。</span>
    </div>

    <pre
      class="mt-2 max-h-60 overflow-auto whitespace-pre rounded-md border border-line bg-surface-panel p-2 font-mono text-caption leading-5 text-neutral-700"
    >{{ request.code }}</pre>

    <div class="mt-2 flex shrink-0 justify-end gap-2">
      <button
        class="flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-line-strong bg-white px-2.5 text-body-sm text-neutral-700 hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="busy"
        @click="decide(false)"
      >
        拒绝
      </button>
      <button
        class="flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-neutral-900 px-2.5 text-body-sm text-white hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="busy"
        @click="decide(true)"
      >
        允许执行
      </button>
    </div>
  </div>
</template>
