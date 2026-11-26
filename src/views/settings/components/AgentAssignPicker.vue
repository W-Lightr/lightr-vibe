<script setup lang="ts">
// 引擎多选（技能 / MCP 共用）：四个内置引擎的图标 + 名称，受控组件。
// 纯展示与选择，不感知具体业务；父级通过 v-model 读写 agents。
import { computed } from 'vue'
import { Check } from 'lucide-vue-next'
import type { AssignableEngine, EngineWire } from '../../../types/engine'
import { ENGINE_LABELS } from '../../../types/engine'
import { engineIcon } from '../../../utils/engineIcons'

const props = defineProps<{
  modelValue: EngineWire[]
  /** 引擎选项（带 label / supported）；省略时回退四个内置引擎 */
  engines?: AssignableEngine[]
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: EngineWire[]]
}>()

/** 回退顺序与 Rust `engine_targets()` 一致 */
const FALLBACK_ENGINES: AssignableEngine[] = [
  { engine: 'lightr_agent', label: ENGINE_LABELS.lightr_agent, supported: true },
  { engine: 'claude_code', label: ENGINE_LABELS.claude_code, supported: true },
  { engine: 'open_code', label: ENGINE_LABELS.open_code, supported: true },
  { engine: 'codex', label: ENGINE_LABELS.codex, supported: true },
]

const options = computed<AssignableEngine[]>(() =>
  props.engines && props.engines.length > 0 ? props.engines : FALLBACK_ENGINES,
)

function isSelected(engine: EngineWire): boolean {
  return props.modelValue.includes(engine)
}

function toggle(engine: EngineWire) {
  if (props.disabled) return
  const selected = new Set(props.modelValue)
  if (selected.has(engine)) selected.delete(engine)
  else selected.add(engine)
  // 按选项顺序输出，避免保存顺序抖动
  const next = options.value
    .filter((option) => option.supported && selected.has(option.engine))
    .map((option) => option.engine)
  emit('update:modelValue', next)
}
</script>

<template>
  <div class="grid grid-cols-2 gap-1.5">
    <button
      v-for="option in options"
      :key="option.engine"
      type="button"
      class="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1.5 text-left transition-colors"
      :class="[
        isSelected(option.engine)
          ? 'border-neutral-900 bg-neutral-100 text-neutral-900'
          : 'border-neutral-200 text-neutral-600 hover:bg-neutral-50',
        option.supported && !props.disabled ? '' : 'cursor-not-allowed opacity-40',
      ]"
      :disabled="!option.supported || props.disabled"
      :title="option.supported ? option.label : `${option.label}（不支持技能目录）`"
      :aria-pressed="isSelected(option.engine)"
      @click="toggle(option.engine)"
    >
      <!-- lobehub 内联 SVG：选中保留品牌色，未选中灰化 -->
      <span
        class="flex h-4 w-4 shrink-0 items-center justify-center [&>svg]:h-4 [&>svg]:w-4"
        :class="isSelected(option.engine) ? 'text-neutral-700' : 'text-neutral-500 opacity-40 grayscale'"
        v-html="engineIcon(option.engine)"
      />
      <span class="min-w-0 flex-1 truncate text-[12px]">{{ option.label }}</span>
      <Check v-if="isSelected(option.engine)" class="h-3.5 w-3.5 shrink-0 text-neutral-900" />
    </button>
  </div>
</template>
