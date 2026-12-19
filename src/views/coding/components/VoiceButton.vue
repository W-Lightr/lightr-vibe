<script setup lang="ts">
import { computed, watch } from 'vue'
import { useMessage } from 'naive-ui'
import { LoaderCircle, Mic } from 'lucide-vue-next'
import { useVoiceInput } from '../../../composables/useVoiceInput'

const props = defineProps<{ context: string; disabled?: boolean }>()
const emit = defineEmits<{
  active: [value: boolean]
  insert: [text: string]
}>()
const message = useMessage()
const { state, start, stop, cancel } = useVoiceInput(
  () => props.context,
  text => emit('insert', text),
  reason => message.warning(reason),
)
watch(state, (value, _, onCleanup) => {
  emit('active', value !== 'idle')
  if (value === 'idle') return
  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    cancel()
  }
  window.addEventListener('keydown', escape, true)
  onCleanup(() => window.removeEventListener('keydown', escape, true))
}, { flush: 'sync' })
const label = computed(() => {
  if (state.value === 'recording') return '停止录音并填入草稿，按 Esc 取消'
  if (state.value === 'starting') return '取消启动麦克风'
  if (state.value === 'processing') return '取消语音识别'
  return '语音输入'
})
function toggle() {
  if (state.value === 'idle') void start()
  else if (state.value === 'recording') stop()
  else cancel()
}
function cancelOnRightClick(event: MouseEvent) {
  if (state.value === 'idle') return
  event.preventDefault()
  cancel()
}
</script>

<template>
  <div class="relative shrink-0">
    <button
      type="button"
      class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-neutral-100 transition-colors hover:bg-neutral-200 disabled:opacity-50"
      :class="state === 'recording' ? 'recording' : state === 'idle' ? 'text-neutral-500' : 'text-blue-500'"
      :disabled="disabled"
      :aria-label="label"
      @click="toggle"
      @contextmenu="cancelOnRightClick"
    >
      <span v-if="state === 'recording'" class="wave" aria-hidden="true">
        <i v-for="n in 5" :key="n" />
      </span>
      <Mic v-else-if="state === 'idle'" class="h-4 w-4" />
      <LoaderCircle v-else class="h-4 w-4 motion-safe:animate-spin" />
    </button>
  </div>
</template>

<style scoped>
.recording,
.recording:hover {
  background: #e8f3ff;
  color: #1473ed;
  box-shadow: 0 0 0 2px #3894ff24, 0 0 12px 2px #2585ff52;
}
.wave {
  display: flex;
  align-items: center;
  gap: 2px;
}
.wave i {
  width: 2px;
  height: 8px;
  border-radius: 2px;
  background: currentColor;
}
.wave i:nth-child(2n) { height: 14px; animation-delay: -0.32s; }
.wave i:nth-child(3) { height: 18px; animation-delay: -0.15s; }
.wave i:nth-child(4) { animation-delay: -0.55s; }
.wave i:nth-child(5) { animation-delay: -0.24s; }
@media (prefers-reduced-motion: no-preference) {
  .wave i { animation: level 0.72s ease-in-out infinite alternate; }
  @keyframes level {
    from { transform: scaleY(0.35); }
    to { transform: scaleY(1); }
  }
}
</style>
