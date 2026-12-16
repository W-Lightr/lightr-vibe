<script setup lang="ts">
// Codex 风格下拉选择器：圆角浮层 + 搜索 + 选中勾。
// why: 字体/字号/行距/纸张这类 Ribbon 下拉不要再用原生 select / datalist，
// 统一成与 Coding 面板模型选择器一致的交互与视觉。
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Check, ChevronDown, Search } from 'lucide-vue-next'
import type { PickerOption } from './pickerOption'

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: PickerOption[]
    placeholder?: string
    title?: string
    /** 触发按钮宽度 */
    width?: number
    /** 浮层宽度 */
    panelWidth?: number
    /** 是否显示搜索框；字体列表默认开启 */
    searchable?: boolean
    /** 触发按钮是否用所选字体的字形预览 */
    previewFont?: boolean
  }>(),
  {
    placeholder: '请选择',
    title: '',
    width: 148,
    panelWidth: 240,
    searchable: false,
    previewFont: false,
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: string]; open: [] }>()

const open = ref(false)
const search = ref('')
const activeIndex = ref(0)
const anchor = ref({ left: 0, top: 0 })
const triggerRef = ref<HTMLButtonElement | null>(null)
const panelRef = ref<HTMLDivElement | null>(null)

const selected = computed(() => props.options.find((item) => item.value === props.modelValue))
const selectedLabel = computed(
  () => selected.value?.label ?? props.modelValue ?? '',
)
const triggerFont = computed(() =>
  props.previewFont ? (selected.value?.family ?? '') : '',
)

const filtered = computed(() => {
  const query = search.value.trim().toLowerCase()
  if (!query) return props.options
  return props.options.filter(
    (item) =>
      item.label.toLowerCase().includes(query) ||
      item.value.toLowerCase().includes(query) ||
      (item.hint ?? '').toLowerCase().includes(query),
  )
})

const estimatedHeight = computed(() => {
  const rows = Math.min(8, Math.max(3, filtered.value.length || 3)) * 32
  return rows + (props.searchable ? 52 : 10) + 12
})

function openPanel(): void {
  const trigger = triggerRef.value
  if (!trigger) return
  const rect = trigger.getBoundingClientRect()
  const width = props.panelWidth
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
  let top = rect.bottom + 6
  if (top + estimatedHeight.value > window.innerHeight - 8 && rect.top > estimatedHeight.value + 8) {
    top = rect.top - estimatedHeight.value - 6
  }
  anchor.value = { left, top }
  search.value = ''
  activeIndex.value = Math.max(
    0,
    props.options.findIndex((item) => item.value === props.modelValue),
  )
  open.value = true
  emit('open')
  void nextTick(() => {
    if (props.searchable) {
      panelRef.value?.querySelector<HTMLInputElement>('.picker-search-input')?.focus()
    } else {
      panelRef.value?.querySelector<HTMLElement>('.picker-option')?.focus()
    }
  })
}

function toggle(): void {
  if (open.value) {
    open.value = false
    return
  }
  openPanel()
}

function choose(option: PickerOption): void {
  emit('update:modelValue', option.value)
  open.value = false
}

function move(delta: number): void {
  if (filtered.value.length === 0) return
  const next = (activeIndex.value + delta + filtered.value.length) % filtered.value.length
  activeIndex.value = next
  void nextTick(() => {
    const rows = panelRef.value?.querySelectorAll<HTMLElement>('.picker-option')
    rows?.[next]?.scrollIntoView({ block: 'nearest' })
  })
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (!open.value) return
  if (event.key === 'Escape') {
    open.value = false
    event.preventDefault()
    return
  }
  if (event.key === 'ArrowDown') {
    move(1)
    event.preventDefault()
    return
  }
  if (event.key === 'ArrowUp') {
    move(-1)
    event.preventDefault()
    return
  }
  if (event.key === 'Enter') {
    const option = filtered.value[activeIndex.value]
    if (option) {
      choose(option)
      event.preventDefault()
    }
  }
}

function onPointerDown(event: PointerEvent): void {
  if (!open.value) return
  const target = event.target as Node | null
  if (!target) return
  if (panelRef.value?.contains(target) || triggerRef.value?.contains(target)) return
  open.value = false
}

function onWindowScroll(event: Event): void {
  if (!open.value) return
  const target = event.target as Node | null
  // 选择器自身列表滚动不关闭浮层
  if (target && panelRef.value?.contains(target)) return
  open.value = false
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
  document.addEventListener('pointerdown', onPointerDown)
  window.addEventListener('scroll', onWindowScroll, true)
  window.addEventListener('resize', onWindowScroll)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
  document.removeEventListener('pointerdown', onPointerDown)
  window.removeEventListener('scroll', onWindowScroll, true)
  window.removeEventListener('resize', onWindowScroll)
})
</script>

<template>
  <button
    ref="triggerRef"
    type="button"
    class="picker-trigger"
    :class="{ empty: !selectedLabel }"
    :style="{ width: `${width}px` }"
    :title="title || placeholder"
    aria-haspopup="listbox"
    :aria-expanded="open"
    @mousedown.prevent
    @click.stop="toggle"
  >
    <span class="picker-value" :style="triggerFont ? { fontFamily: triggerFont } : undefined">
      {{ selectedLabel || placeholder }}
    </span>
    <ChevronDown class="picker-caret" />
  </button>

  <Teleport to="body">
    <div
      v-if="open"
      ref="panelRef"
      class="picker-panel"
      :style="{ left: `${anchor.left}px`, top: `${anchor.top}px`, width: `${panelWidth}px` }"
      role="listbox"
      @click.stop
    >
      <div v-if="searchable" class="picker-search">
        <Search class="picker-search-icon" />
        <input
          v-model="search"
          type="text"
          class="picker-search-input field-focus"
          placeholder="搜索"
          @input="activeIndex = 0"
        />
      </div>
      <div class="picker-list">
        <button
          v-for="(option, index) in filtered"
          :key="option.value || '__default'"
          type="button"
          class="picker-option"
          :class="{ active: option.value === modelValue, focus: index === activeIndex }"
          role="option"
          :aria-selected="option.value === modelValue"
          @mousemove="activeIndex = index"
          @click="choose(option)"
        >
          <span
            class="picker-option-label"
            :style="option.family ? { fontFamily: option.family } : undefined"
          >
            {{ option.label }}
          </span>
          <span v-if="option.hint" class="picker-option-hint">{{ option.hint }}</span>
          <Check v-if="option.value === modelValue" class="picker-check" />
        </button>
        <p v-if="filtered.length === 0" class="picker-empty">无匹配项</p>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.picker-trigger {
  display: inline-flex;
  height: 26px;
  align-items: center;
  gap: 4px;
  border: 1px solid light-dark(#d0d3d8, var(--color-line-strong));
  border-radius: 4px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 0 5px 0 7px;
  color: light-dark(#232528, var(--color-neutral-800));
  text-align: left;
  cursor: pointer;
}

.picker-trigger:hover {
  border-color: light-dark(#b9bec6, var(--color-line-strong));
}

.picker-trigger:focus-visible {
  border-color: light-dark(#185abd, var(--color-blue-300));
  outline: none;
  box-shadow: 0 0 0 1px rgb(24 90 189 / 22%);
}

.picker-trigger.empty .picker-value {
  color: light-dark(#9aa0a8, var(--color-neutral-400));
}

.picker-value {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  font-size: 12px;
  line-height: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.picker-caret {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  color: light-dark(#6b6f76, var(--color-neutral-600));
}

.picker-panel {
  position: fixed;
  z-index: 100;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid light-dark(#e3e6ea, var(--color-line));
  border-radius: 12px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 4px;
  box-shadow:
    0 12px 32px rgb(0 0 0 / 12%),
    0 2px 8px rgb(0 0 0 / 6%);
}

.picker-search {
  position: relative;
  padding: 2px 2px 4px;
}

.picker-search-icon {
  position: absolute;
  top: 50%;
  left: 11px;
  width: 13px;
  height: 13px;
  transform: translateY(-42%);
  color: light-dark(#8a8f99, var(--color-neutral-400));
  pointer-events: none;
}

.picker-search-input {
  width: 100%;
  border: 1px solid light-dark(#e3e6ea, var(--color-line));
  border-radius: 8px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 5px 8px 5px 28px;
  font-size: 12px;
  color: light-dark(#232528, var(--color-neutral-800));
  outline: none;
}

.picker-search-input:focus {
  border-color: light-dark(#185abd, var(--color-blue-300));
  box-shadow: 0 0 0 1px rgb(24 90 189 / 18%);
}

.picker-list {
  max-height: 264px;
  overflow-y: auto;
  padding: 1px;
}

.picker-option {
  display: flex;
  width: 100%;
  height: 30px;
  align-items: center;
  gap: 8px;
  border-radius: 7px;
  padding: 0 8px;
  text-align: left;
  cursor: pointer;
}

.picker-option:hover,
.picker-option.focus {
  background: light-dark(#f3f4f6, var(--color-surface-panel));
}

.picker-option-label {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  font-size: 13px;
  color: light-dark(#2b2d31, var(--color-neutral-800));
  text-overflow: ellipsis;
  white-space: nowrap;
}

.picker-option.active .picker-option-label {
  color: light-dark(#185abd, var(--color-blue-300));
  font-weight: 500;
}

.picker-option-hint {
  flex-shrink: 0;
  font-size: 11px;
  color: light-dark(#8a8f99, var(--color-neutral-400));
}

.picker-check {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  color: light-dark(#185abd, var(--color-blue-300));
}

.picker-empty {
  margin: 0;
  padding: 12px 8px;
  text-align: center;
  font-size: 12px;
  color: light-dark(#8a8f99, var(--color-neutral-400));
}
</style>
