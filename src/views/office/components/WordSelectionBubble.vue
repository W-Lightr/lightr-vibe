<script setup lang="ts">
// 选区气泡：显示选中文字的字体/字号，并提供「AI 修改」入口。
// AI 修改的输入框在气泡里，提交后交给左侧 OfficeAiPanel 发送给 Agent。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Editor } from '@tiptap/core'
import { Send, Sparkles, X } from 'lucide-vue-next'
import { familyFromStack } from '../systemFonts'
import type { SelectionEditRequest } from './selectionEdit'

const props = defineProps<{ editor: Editor | null }>()
const emit = defineEmits<{ 'ai-edit': [request: SelectionEditRequest] }>()

const visible = ref(false)
const mode = ref<'bubble' | 'edit'>('bubble')
const instruction = ref('')
const selectedText = ref('')
const blockFrom = ref(0)
const blockTo = ref(0)
const fontLabel = ref('')
const fontStack = ref('')
const sizeLabel = ref('')
const bubblePos = ref({ left: 0, top: 0 })
const cardPos = ref({ left: 0, top: 0, above: false })
const inputRef = ref<HTMLTextAreaElement | null>(null)
const rootRef = ref<HTMLElement | null>(null)
const dismissed = ref(false)

let lastRect: DOMRect | null = null
let detach: (() => void) | null = null

/** 选区贴顶时气泡翻到下方，需要在 style 里换一个 transform */
const bubbleStyleTransformOverride = ref(false)

const bubbleStyle = computed(() => ({
  left: `${bubblePos.value.left}px`,
  top: `${bubblePos.value.top}px`,
  transform: bubbleStyleTransformOverride.value ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
}))

const cardStyle = computed(() => ({
  left: `${cardPos.value.left}px`,
  top: `${cardPos.value.top}px`,
  transform: cardPos.value.above ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
}))

const canSend = computed(() => instruction.value.trim().length > 0)

function selectionRect(editor: Editor): DOMRect | null {
  // 优先用 DOM Selection：多行选区的联合包围盒更稳
  const selection = window.getSelection()
  if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    if (rect.width > 0 || rect.height > 0) return rect
  }
  if (!editor.state.selection.empty) {
    const { from, to } = editor.state.selection
    const start = editor.view.coordsAtPos(from)
    const end = editor.view.coordsAtPos(to)
    return new DOMRect(
      Math.min(start.left, end.left),
      Math.min(start.top, end.top),
      Math.max(1, Math.abs(end.left - start.left)),
      Math.max(1, Math.abs(end.bottom - start.top)),
    )
  }
  return null
}

function place(rect: DOMRect): void {
  const clampPill = 150
  const pillLeft = Math.min(
    Math.max(rect.left + rect.width / 2, clampPill),
    window.innerWidth - clampPill,
  )
  const above = rect.top - 10
  bubblePos.value = {
    left: pillLeft,
    top: above < 70 ? rect.bottom + 10 : above,
  }
  if (above < 70) {
    // 贴近顶部时气泡放到选区下方
    bubbleStyleTransformOverride.value = true
  } else {
    bubbleStyleTransformOverride.value = false
  }

  const clampCard = 210
  const cardLeft = Math.min(
    Math.max(rect.left + rect.width / 2, clampCard),
    window.innerWidth - clampCard,
  )
  const cardBelow = rect.bottom + 10
  const estimatedCardHeight = 240
  const cardAbove = cardBelow + estimatedCardHeight > window.innerHeight - 8
  cardPos.value = {
    left: cardLeft,
    top: cardAbove ? rect.top - 10 : cardBelow,
    above: cardAbove,
  }
}

function refresh(): void {
  const editor = props.editor
  if (!editor) return
  const { from, to, empty } = editor.state.selection
  if (empty || dismissed.value) {
    hide()
    return
  }
  const text = editor.state.doc.textBetween(from, to, ' ').trim()
  if (!text) {
    hide()
    return
  }
  const attrs = editor.getAttributes('textStyle') as Record<string, string>
  const family = familyFromStack(attrs.fontFamily)
  fontLabel.value = family || '默认字体'
  fontStack.value = attrs.fontFamily ?? ''
  const size = Number.parseFloat(attrs.fontSize ?? '')
  sizeLabel.value = Number.isFinite(size) && size > 0 ? `${size} pt` : '默认字号'
  selectedText.value = text
  blockFrom.value = editor.state.selection.$from.index(0)
  blockTo.value = editor.state.selection.$to.index(0)

  const rect = selectionRect(editor)
  if (!rect) {
    hide()
    return
  }
  lastRect = rect
  place(rect)
  visible.value = true
}

function hide(): void {
  visible.value = false
  mode.value = 'bubble'
  instruction.value = ''
}

function dismiss(): void {
  dismissed.value = true
  hide()
}

function openInput(): void {
  if (!selectedText.value) return
  mode.value = 'edit'
  instruction.value = ''
  void nextTick(() => inputRef.value?.focus())
}

function closeInput(): void {
  mode.value = 'bubble'
  instruction.value = ''
  // 从输入框回到气泡时，选区在编辑器里仍保留；沿用上次的位置
  if (lastRect) place(lastRect)
}

function submit(): void {
  const text = instruction.value.trim()
  if (!text) return
  emit('ai-edit', {
    instruction: text,
    text: selectedText.value,
    blockFrom: blockFrom.value,
    blockTo: blockTo.value,
  })
  dismiss()
}

function onSelectionUpdate(): void {
  dismissed.value = false
  if (mode.value === 'edit') {
    mode.value = 'bubble'
    instruction.value = ''
  }
  refresh()
}

function onTransaction(): void {
  if (visible.value && mode.value === 'bubble') refresh()
}

function onFocus(): void {
  dismissed.value = false
  refresh()
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!visible.value) return
  const target = event.target as Node | null
  if (!target) return
  if (rootRef.value?.contains(target)) return
  if (props.editor?.view.dom.contains(target)) return
  dismiss()
}

function onViewportChange(): void {
  if (visible.value) hide()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !visible.value) return
  if (mode.value === 'edit') closeInput()
  else hide()
}

function attach(editor: Editor | null): void {
  detach?.()
  detach = null
  if (!editor) return
  editor.on('selectionUpdate', onSelectionUpdate)
  editor.on('transaction', onTransaction)
  editor.on('focus', onFocus)
  detach = () => {
    editor.off('selectionUpdate', onSelectionUpdate)
    editor.off('transaction', onTransaction)
    editor.off('focus', onFocus)
  }
}

watch(
  () => props.editor,
  (editor) => attach(editor),
  { immediate: true },
)

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  window.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  detach?.()
  detach = null
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('scroll', onViewportChange, true)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="visible" ref="rootRef" class="selection-layer">
      <div
        v-if="mode === 'bubble'"
        class="selection-pill"
        :style="bubbleStyle"
        @mousedown.prevent
      >
        <span
          class="pill-font"
          :style="fontStack ? { fontFamily: fontStack } : undefined"
          :title="fontLabel"
        >
          {{ fontLabel }}
        </span>
        <span class="pill-sep" />
        <span class="pill-size">{{ sizeLabel }}</span>
        <span class="pill-sep" />
        <button class="pill-ai" title="让 AI 按你的要求修改选中内容" @click="openInput">
          <Sparkles class="h-3.5 w-3.5" />
          AI 修改
        </button>
      </div>

      <div v-else class="selection-card" :style="cardStyle" @mousedown.stop>
        <div class="card-head">
          <span class="card-title">AI 修改选中内容</span>
          <button class="card-close" title="关闭" @mousedown.prevent @click="closeInput">
            <X class="h-3.5 w-3.5" />
          </button>
        </div>
        <p class="card-quote" :title="selectedText">“{{ selectedText }}”</p>
        <textarea
          ref="inputRef"
          v-model="instruction"
          class="card-input"
          rows="3"
          placeholder="描述怎么改，例如：压缩到 50 字、改成正式语气、修正错别字…"
          @keydown.enter.exact.prevent="submit"
        />
        <div class="card-footer">
          <span class="card-hint">Enter 发送 · Shift+Enter 换行</span>
          <div class="card-actions">
            <button class="card-cancel" @mousedown.prevent @click="closeInput">取消</button>
            <button
              class="card-send"
              :disabled="!canSend"
              @mousedown.prevent
              @click="submit"
            >
              <Send class="h-3.5 w-3.5" />
              发送修改
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.selection-layer {
  position: fixed;
  inset: 0;
  z-index: 140;
  pointer-events: none;
}

.selection-pill,
.selection-card {
  position: absolute;
  pointer-events: auto;
}

.selection-pill {
  display: flex;
  height: 34px;
  align-items: center;
  gap: 2px;
  border: 1px solid light-dark(#e0e3e8, var(--color-line));
  border-radius: 9px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 3px 4px 3px 9px;
  box-shadow:
    0 8px 24px rgb(0 0 0 / 14%),
    0 2px 6px rgb(0 0 0 / 6%);
  white-space: nowrap;
}

.pill-font {
  max-width: 128px;
  overflow: hidden;
  font-size: 12px;
  color: light-dark(#2b2d31, var(--color-neutral-800));
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pill-size {
  font-size: 12px;
  color: light-dark(#5c6067, var(--color-neutral-600));
}

.pill-sep {
  width: 1px;
  height: 14px;
  margin: 0 4px;
  background: light-dark(#e6e8eb, var(--color-surface-active));
}

.pill-ai {
  display: inline-flex;
  height: 26px;
  align-items: center;
  gap: 4px;
  border-radius: 6px;
  padding: 0 8px;
  font-size: 12px;
  font-weight: 500;
  color: light-dark(#1f2328, var(--color-neutral-800));
  cursor: pointer;
}

.pill-ai:hover {
  background: light-dark(#f2f4f7, var(--color-surface-hover));
  color: light-dark(#185abd, var(--color-blue-300));
}

.selection-card {
  width: 380px;
  border: 1px solid light-dark(#e3e6ea, var(--color-line));
  border-radius: 12px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 10px;
  box-shadow:
    0 16px 40px rgb(0 0 0 / 16%),
    0 3px 10px rgb(0 0 0 / 6%);
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 2px 6px;
}

.card-title {
  font-size: 12.5px;
  font-weight: 600;
  color: light-dark(#232528, var(--color-neutral-800));
}

.card-close {
  display: flex;
  height: 22px;
  width: 22px;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  color: light-dark(#7a7f87, var(--color-neutral-400));
  cursor: pointer;
}

.card-close:hover {
  background: light-dark(#f2f4f7, var(--color-surface-hover));
  color: light-dark(#232528, var(--color-neutral-800));
}

.card-quote {
  display: -webkit-box;
  overflow: hidden;
  margin: 0 0 8px;
  border-radius: 8px;
  background: light-dark(#f6f7f9, var(--color-surface-panel));
  padding: 6px 9px;
  font-size: 12px;
  line-height: 1.55;
  color: light-dark(#6b7077, var(--color-neutral-600));
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.card-input {
  display: block;
  width: 100%;
  min-height: 66px;
  resize: none;
  border: 1px solid light-dark(#e3e6ea, var(--color-line));
  border-radius: 8px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 8px 9px;
  font-size: 13px;
  line-height: 1.55;
  color: light-dark(#232528, var(--color-neutral-800));
  outline: none;
}

.card-input::placeholder {
  color: light-dark(#9aa0a8, var(--color-neutral-400));
}

.card-input:focus {
  border-color: light-dark(#185abd, var(--color-blue-300));
  box-shadow: 0 0 0 1px rgb(24 90 189 / 16%);
}

.card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
}

.card-hint {
  min-width: 0;
  overflow: hidden;
  font-size: 10.5px;
  color: light-dark(#9aa0a8, var(--color-neutral-400));
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
}

.card-cancel {
  height: 28px;
  border: 1px solid light-dark(#e3e6ea, var(--color-line));
  border-radius: 6px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 0 10px;
  font-size: 12px;
  color: light-dark(#4b5057, var(--color-neutral-600));
  cursor: pointer;
}

.card-cancel:hover {
  background: light-dark(#f6f7f9, var(--color-surface-panel));
}

.card-send {
  display: inline-flex;
  height: 28px;
  align-items: center;
  gap: 4px;
  border-radius: 6px;
  background: #185abd;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 500;
  color: #fff;
  cursor: pointer;
}

.card-send:hover:not(:disabled) {
  background: #124a9e;
}

.card-send:disabled {
  opacity: 0.42;
  cursor: default;
}
</style>
