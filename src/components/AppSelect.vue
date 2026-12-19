<script setup lang="ts">
// Codex 风格下拉：自绘触发器 + 浮层菜单，替代原生 <select>（系统菜单太丑且不可控）。
// 单文件覆盖：浅色主题、圆角、hover 高亮、选中勾选、禁用项、键盘导航。
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Check, ChevronDown } from 'lucide-vue-next'
import type { AppSelectOption } from './appSelect'

const props = withDefaults(
  defineProps<{
    modelValue: string | number | null | undefined
    options: AppSelectOption[]
    placeholder?: string
    disabled?: boolean
    size?: 'sm' | 'md'
    ariaLabel?: string
    /** 菜单与触发器的对齐方式（默认左对齐） */
    align?: 'start' | 'end'
    /** 触发器是否撑满父容器 */
    block?: boolean
    /** 覆盖触发器显示文案（值仍由 modelValue 决定，如“3/7 个文件”） */
    triggerLabel?: string
  }>(),
  { placeholder: '请选择', disabled: false, size: 'md', align: 'start', block: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: string | number] }>()

const open = ref(false)
const activeIndex = ref(-1)
const triggerRef = ref<HTMLElement | null>(null)
const menuRef = ref<HTMLElement | null>(null)
const menuStyle = ref<Record<string, string>>({})

/** 当前选中项（找不到时回退 null，展示 placeholder） */
const selected = computed(() => props.options.find((option) => option.value === props.modelValue) ?? null)
/** 触发器展示文案：显式 triggerLabel 优先（文件切换这类长选项用） */
const triggerText = computed(() => props.triggerLabel ?? selected.value?.label ?? props.placeholder)

const triggerClass = computed(() => [
  'flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-white text-left transition-colors',
  props.size === 'sm' ? 'h-7 px-2 text-caption' : 'h-8 px-2.5 text-body-sm',
  props.block ? 'w-full' : 'min-w-[110px]',
  open.value ? 'border-line-strong' : 'hover:border-line-strong hover:bg-surface-hover/40',
  props.disabled ? 'cursor-not-allowed opacity-50' : '',
])

function optionClass(option: AppSelectOption, index: number): string[] {
  return [
    'flex w-full items-center gap-2 rounded-md px-2 text-left transition-colors',
    props.size === 'sm' ? 'h-7 text-caption' : 'h-8 text-body-sm',
    option.disabled
      ? 'cursor-not-allowed text-neutral-400'
      : index === activeIndex.value
        ? 'bg-surface-hover text-neutral-900'
        : 'text-neutral-700',
    option.value === props.modelValue && !option.disabled ? 'font-medium text-neutral-900' : '',
  ]
}

function placeMenu(): void {
  const trigger = triggerRef.value
  if (!trigger) return
  const rect = trigger.getBoundingClientRect()
  const width = Math.max(rect.width, 168)
  const viewportSpace = window.innerHeight - rect.bottom - 8
  const openUp = viewportSpace < 200 && rect.top > viewportSpace
  const style: Record<string, string> = {
    position: 'fixed',
    width: `${width}px`,
    'z-index': '2000',
    'max-height': `${Math.min(320, openUp ? rect.top - 8 : viewportSpace)}px`,
  }
  if (props.align === 'end') style.left = `${Math.max(8, rect.right - width)}px`
  else style.left = `${Math.max(8, rect.left)}px`
  if (openUp) style.bottom = `${window.innerHeight - rect.top + 4}px`
  else style.top = `${rect.bottom + 4}px`
  menuStyle.value = style
}

function firstEnabled(from: number, step: 1 | -1): number {
  const total = props.options.length
  for (let offset = 0; offset < total; offset += 1) {
    const index = (from + offset * step + total * 2) % total
    if (!props.options[index]?.disabled) return index
  }
  return -1
}

function currentIndex(): number {
  const index = props.options.findIndex((option) => option.value === props.modelValue)
  return index >= 0 ? index : -1
}

async function openMenu(): Promise<void> {
  if (props.disabled || open.value) return
  open.value = true
  activeIndex.value = firstEnabled(Math.max(0, currentIndex()), 1)
  placeMenu()
  await nextTick()
  placeMenu()
}

function closeMenu(): void {
  open.value = false
  activeIndex.value = -1
}

function toggle(): void {
  if (open.value) closeMenu()
  else void openMenu()
}

function choose(option: AppSelectOption): void {
  if (option.disabled) return
  emit('update:modelValue', option.value)
  closeMenu()
  triggerRef.value?.focus()
}

function onKeydown(event: KeyboardEvent): void {
  if (props.disabled) return
  switch (event.key) {
    case 'ArrowDown':
    case 'ArrowUp': {
      event.preventDefault()
      if (!open.value) {
        void openMenu()
        return
      }
      const step = event.key === 'ArrowDown' ? 1 : -1
      activeIndex.value = firstEnabled(activeIndex.value + step, step)
      return
    }
    case 'Home':
      if (open.value) {
        event.preventDefault()
        activeIndex.value = firstEnabled(0, 1)
      }
      return
    case 'End':
      if (open.value) {
        event.preventDefault()
        activeIndex.value = firstEnabled(props.options.length - 1, -1)
      }
      return
    case 'Enter':
    case ' ': {
      event.preventDefault()
      if (!open.value) {
        void openMenu()
        return
      }
      const option = props.options[activeIndex.value]
      if (option) choose(option)
      return
    }
    case 'Escape':
      if (open.value) {
        event.preventDefault()
        closeMenu()
      }
      return
    case 'Tab':
      closeMenu()
      return
  }
}

function onPointerDown(event: MouseEvent): void {
  const target = event.target as Node
  if (triggerRef.value?.contains(target) || menuRef.value?.contains(target)) return
  closeMenu()
}

function onViewportChange(): void {
  if (open.value) closeMenu()
}

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) closeMenu()
  },
)

window.addEventListener('mousedown', onPointerDown, true)
window.addEventListener('resize', onViewportChange)
window.addEventListener('scroll', onViewportChange, true)
onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onPointerDown, true)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange, true)
})
</script>

<template>
  <div
    ref="triggerRef"
    role="combobox"
    :tabindex="disabled ? -1 : 0"
    :class="triggerClass"
    :aria-label="ariaLabel"
    :aria-disabled="disabled"
    :title="triggerText"
    aria-haspopup="listbox"
    :aria-expanded="open"
    @click="toggle"
    @keydown="onKeydown"
  >
    <span
      class="min-w-0 flex-1 truncate"
      :class="selected ? 'text-neutral-800' : 'text-neutral-400'"
    >
      {{ triggerText }}
    </span>
    <ChevronDown
      class="h-3.5 w-3.5 shrink-0 text-neutral-400 transition-transform"
      :class="open && 'rotate-180'"
    />
  </div>

  <Teleport to="body">
    <div
      v-if="open"
      ref="menuRef"
      class="overflow-y-auto rounded-xl border border-line bg-white p-1 shadow-[0_16px_40px_-12px_rgb(16_24_40/18%),0_6px_16px_-8px_rgb(16_24_40/10%)]"
      :style="menuStyle"
      role="listbox"
      :aria-label="ariaLabel"
    >
      <p v-if="options.length === 0" class="px-2 py-1.5 text-caption text-neutral-400">无选项</p>
      <button
        v-for="(option, index) in options"
        :key="option.value"
        type="button"
        role="option"
        :aria-selected="option.value === modelValue"
        :disabled="option.disabled"
        :class="optionClass(option, index)"
        @click="choose(option)"
        @mouseenter="!option.disabled && (activeIndex = index)"
      >
        <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
        <span v-if="option.hint" class="shrink-0 text-micro text-neutral-400">{{ option.hint }}</span>
        <Check
          v-if="option.value === modelValue && !option.disabled"
          class="h-3.5 w-3.5 shrink-0 text-neutral-700"
        />
      </button>
    </div>
  </Teleport>
</template>
