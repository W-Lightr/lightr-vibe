<script setup lang="ts">
// 表格公式栏：名称框 + fx + 编辑框，替代 Univer 自带 formulaBar。
// 名称框支持 A1 / A1:C3 跳转；编辑框以 = 开头写公式，否则写值。
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import { Check, FunctionSquare, X } from 'lucide-vue-next'
import type { FWorkbook } from '@univerjs/preset-sheets-core'

interface SheetApi {
  getActiveWorkbook(): FWorkbook | null
}

const props = defineProps<{ api: SheetApi | null; tick: number }>()
const toast = useMessage()

const nameDraft = ref('A1')
const valueDraft = ref('')
const editing = ref(false)
const valueRef = ref<HTMLInputElement | null>(null)

const worksheet = computed(() => {
  void props.tick
  return props.api?.getActiveWorkbook()?.getActiveSheet() ?? null
})

const activeRange = computed(() => {
  void props.tick
  return props.api?.getActiveWorkbook()?.getActiveRange() ?? null
})

function sync(): void {
  if (editing.value) return
  const range = activeRange.value
  if (!range) {
    nameDraft.value = ''
    valueDraft.value = ''
    return
  }
  nameDraft.value = range.getA1Notation()
  const formula = range.getFormula()
  valueDraft.value = formula || String(range.getValue() ?? '')
}

watch(() => props.tick, sync)

onMounted(sync)

function commitName(): void {
  const sheet = worksheet.value
  const name = nameDraft.value.trim()
  if (!sheet || !name) return
  try {
    sheet.getRange(name).activate()
  } catch {
    toast.warning('无效的单元格引用')
    nameDraft.value = activeRange.value?.getA1Notation() ?? ''
  }
}

function commitValue(): void {
  const range = activeRange.value
  if (!range) return
  const text = valueDraft.value
  if (text.startsWith('=')) range.setFormula(text)
  else range.setValue(text)
  editing.value = false
  valueRef.value?.blur()
}

function cancel(): void {
  editing.value = false
  sync()
}

function focusEditor(): void {
  editing.value = true
  if (!valueDraft.value.startsWith('=')) valueDraft.value = `=${valueDraft.value}`
  void nextTick(() => {
    valueRef.value?.focus()
    valueRef.value?.setSelectionRange(valueDraft.value.length, valueDraft.value.length)
  })
}
</script>

<template>
  <div class="formula-bar">
    <input
      v-model="nameDraft"
      class="name-box"
      title="名称框：输入 A1 或 A1:C3 跳转"
      @focus="editing = true"
      @blur="editing = false; sync()"
      @keydown.enter.prevent="commitName"
    />
    <span class="bar-sep" />
    <button class="bar-btn" title="取消" @mousedown.prevent @click="cancel">
      <X class="h-3.5 w-3.5" />
    </button>
    <button class="bar-btn" title="确认" @mousedown.prevent @click="commitValue">
      <Check class="h-3.5 w-3.5" />
    </button>
    <button class="bar-btn" title="插入公式" @mousedown.prevent @click="focusEditor">
      <FunctionSquare class="h-3.5 w-3.5" />
    </button>
    <input
      ref="valueRef"
      v-model="valueDraft"
      class="value-box"
      placeholder="输入内容或公式，如 =SUM(B2:B10)"
      @focus="editing = true"
      @blur="editing = false; sync()"
      @keydown.enter.prevent="commitValue"
      @keydown.esc.prevent="cancel"
    />
  </div>
</template>

<style scoped>
.formula-bar {
  display: flex;
  height: 32px;
  flex-shrink: 0;
  align-items: center;
  gap: 2px;
  border-bottom: 1px solid #e1e4e8;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 0 6px;
}

.name-box {
  width: 96px;
  height: 24px;
  border: 1px solid light-dark(#d0d3d8, var(--color-line-strong));
  border-radius: 3px;
  padding: 0 6px;
  font-size: 12px;
  color: light-dark(#232528, var(--color-neutral-800));
  outline: none;
}

.name-box:focus {
  border-color: light-dark(#185abd, var(--color-blue-300));
}

.bar-sep {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: light-dark(#e6e8eb, var(--color-surface-active));
}

.bar-btn {
  display: flex;
  height: 24px;
  width: 24px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 3px;
  color: light-dark(#5c6067, var(--color-neutral-600));
  cursor: pointer;
}

.bar-btn:hover {
  background: light-dark(#eef0f3, var(--color-surface-hover));
  color: light-dark(#185abd, var(--color-blue-300));
}

.value-box {
  min-width: 0;
  flex: 1;
  height: 24px;
  border: none;
  background: transparent;
  padding: 0 6px;
  font-size: 12.5px;
  color: light-dark(#232528, var(--color-neutral-800));
  outline: none;
}
</style>
