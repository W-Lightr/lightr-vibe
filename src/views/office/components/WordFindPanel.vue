<script setup lang="ts">
// 查找 / 替换面板：右上浮层，仿 GenOffice FindPanel 的标签、选项与按钮布局。
// 真实执行基于 findInDoc 引擎 + Tiptap 事务，支持上一个/下一个/替换/全部替换。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-vue-next'
import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { findInDoc, isValidPattern, type FindMatch, type FindMode } from '../editor/find'

const props = defineProps<{ editor: Editor | null }>()
const emit = defineEmits<{ close: [] }>()

type Tab = 'find' | 'replace'

const tab = ref<Tab>('find')
const query = ref('')
const replacement = ref('')
const matchCase = ref(false)
const wholeWord = ref(false)
const mode = ref<FindMode>('literal')
const highlightAll = ref(true)
const matches = ref<FindMatch[]>([])
const activeIndex = ref(0)

const inputRef = ref<HTMLInputElement | null>(null)
const replaceRef = ref<HTMLInputElement | null>(null)

const options = computed(() => ({
  matchCase: matchCase.value,
  wholeWord: wholeWord.value,
  mode: mode.value,
}))

const patternValid = computed(() => isValidPattern(query.value, options.value))
const countLabel = computed(() => {
  if (!query.value) return ''
  if (!patternValid.value) return '?'
  return matches.value.length === 0 ? '0/0' : `${activeIndex.value + 1}/${matches.value.length}`
})

const activeMatch = computed(() => matches.value[activeIndex.value] ?? null)

function refresh(): void {
  const current = props.editor
  if (!current) return
  const found = findInDoc(current.state.doc, query.value, options.value)
  matches.value = found
  activeIndex.value = found.length > 0 ? Math.min(activeIndex.value, found.length - 1) : 0
  syncHighlight()
}

function syncHighlight(): void {
  const current = props.editor
  if (!current) return
  current.commands.setFindHighlights(matches.value, activeMatch.value?.from ?? -1, highlightAll.value)
}

function goTo(index: number): void {
  if (matches.value.length === 0) return
  const next = ((index % matches.value.length) + matches.value.length) % matches.value.length
  activeIndex.value = next
  const match = matches.value[next]
  if (!match || !props.editor) return
  props.editor
    .chain()
    .focus()
    .setTextSelection({ from: match.from, to: match.to })
    .scrollIntoView()
    .run()
  syncHighlight()
}

function step(delta: number): void {
  refresh()
  goTo(activeIndex.value + delta)
}

function replaceOne(): void {
  const current = props.editor
  const match = activeMatch.value
  if (!current || !match || !replacement.value) return
  // 用 chain 命令替换：tr.insertText 会丢掉 Tiptap 的 onUpdate（草稿不落盘）。
  // 先把选区设到命中区间，再 insertContent，让 Tiptap 走标准命令链。
  current
    .chain()
    .focus()
    .command(({ tr }) => {
      tr.insertText(replacement.value, match.from, match.to)
      tr.setSelection(TextSelection.create(tr.doc, Math.min(match.from + replacement.value.length, tr.doc.content.size)))
      return true
    })
    .run()
  refresh()
  if (matches.value.length > 0) goTo(Math.min(activeIndex.value, matches.value.length - 1))
}

function replaceAll(): void {
  const current = props.editor
  if (!current || matches.value.length === 0) return
  // 从后往前替换，位置不会因为前面的插入而失效
  const reversed = [...matches.value].reverse()
  const tr = current.state.tr
  for (const match of reversed) {
    tr.insertText(replacement.value, match.from, match.to)
  }
  current.view.dispatch(tr)
  refresh()
}

function setTab(next: Tab): void {
  tab.value = next
  void nextTick(() => {
    if (next === 'replace') replaceRef.value?.focus()
    else inputRef.value?.focus()
  })
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

watch([query, matchCase, wholeWord, mode], () => {
  activeIndex.value = 0
  refresh()
})
watch(highlightAll, syncHighlight)

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void nextTick(() => inputRef.value?.focus())
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  props.editor?.commands.clearFindHighlights()
})
</script>

<template>
  <div class="find-panel" role="dialog" aria-label="查找和替换">
    <div class="find-tabs">
      <button class="find-tab" :class="{ on: tab === 'find' }" @click="setTab('find')">查找</button>
      <button class="find-tab" :class="{ on: tab === 'replace' }" @click="setTab('replace')">替换</button>
      <span class="flex-1" />
      <button class="find-btn find-close" title="关闭 (Esc)" @click="emit('close')">
        <X class="h-3.5 w-3.5" />
      </button>
    </div>

    <div class="find-row">
      <input
        ref="inputRef"
        v-model="query"
        class="find-input"
        :class="{ invalid: !patternValid }"
        placeholder="查找内容"
        aria-label="查找内容"
        @keydown.enter.prevent="step($event.shiftKey ? -1 : 1)"
      />
      <span class="find-count tnum" aria-live="polite">{{ countLabel }}</span>
      <button class="find-btn" title="上一个 (Shift+Enter)" :disabled="matches.length === 0" @click="step(-1)">
        <ChevronUp class="h-4 w-4" />
      </button>
      <button class="find-btn" title="下一个 (Enter)" :disabled="matches.length === 0" @click="step(1)">
        <ChevronDown class="h-4 w-4" />
      </button>
    </div>

    <div class="find-row find-options">
      <button
        class="find-opt"
        :class="{ on: matchCase }"
        title="区分大小写"
        @mousedown.prevent
        @click="matchCase = !matchCase"
      >
        Aa
      </button>
      <button
        class="find-opt"
        :class="{ on: wholeWord }"
        title="全字匹配"
        @mousedown.prevent
        @click="wholeWord = !wholeWord"
      >
        W
      </button>
      <button
        class="find-opt"
        :class="{ on: mode === 'regex' }"
        title="使用正则表达式"
        @mousedown.prevent
        @click="mode = mode === 'regex' ? 'literal' : 'regex'"
      >
        .*
      </button>
      <span class="flex-1" />
      <label class="find-check">
        <input v-model="highlightAll" type="checkbox" />
        突出显示
      </label>
    </div>

    <p v-if="!patternValid" class="find-error">正则表达式无效</p>
    <p v-else-if="query && matches.length === 0" class="find-error">找不到匹配项</p>

    <div v-if="tab === 'replace'" class="find-row replace-row">
      <input
        ref="replaceRef"
        v-model="replacement"
        class="find-input"
        placeholder="替换为"
        aria-label="替换为"
        @keydown.enter.prevent="replaceOne"
      />
      <button class="find-action" :disabled="matches.length === 0" @click="replaceOne">替换</button>
      <button class="find-action" :disabled="matches.length === 0" @click="replaceAll">全部替换</button>
    </div>

    <p class="find-hint"><Search class="mr-1 inline h-3 w-3" />Enter 下一个 · Shift+Enter 上一个 · Esc 关闭</p>
  </div>
</template>

<style scoped>
.find-panel {
  position: absolute;
  top: 4px;
  right: 20px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 390px;
  border: 1px solid light-dark(#d9d9d9, var(--color-line-strong));
  border-radius: 6px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 8px 10px;
  box-shadow: 0 8px 24px rgb(0 0 0 / 18%);
  color: light-dark(#232425, var(--color-neutral-800));
}

.find-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
}

.find-tab {
  border: none;
  border-bottom: 2px solid transparent;
  background: none;
  padding: 2px 8px 4px;
  font-size: 12px;
  color: light-dark(#605e5c, var(--color-neutral-600));
  cursor: pointer;
}

.find-tab.on {
  color: light-dark(#232425, var(--color-neutral-800));
  border-bottom-color: light-dark(#185abd, var(--color-blue-300));
}

.find-btn {
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 4px;
  background: none;
  color: light-dark(#232425, var(--color-neutral-800));
  cursor: pointer;
}

.find-btn:hover:not(:disabled) {
  background: light-dark(#f5f5f5, var(--color-surface-panel));
}

.find-btn:disabled {
  color: light-dark(#d9d9d9, var(--color-line-strong));
  cursor: default;
}

.find-close {
  font-size: 12px;
}

.find-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.find-input {
  width: 200px;
  height: 28px;
  border: 1px solid light-dark(#d9d9d9, var(--color-line-strong));
  border-radius: 4px;
  padding: 0 8px;
  font-size: 13px;
  color: light-dark(#232425, var(--color-neutral-800));
  outline: none;
}

.find-input:focus {
  border-color: light-dark(#185abd, var(--color-blue-300));
}

.find-input.invalid {
  border-color: #d13438;
}

.find-count {
  min-width: 44px;
  font-size: 11px;
  color: light-dark(#605e5c, var(--color-neutral-600));
  text-align: center;
}

.find-opt {
  height: 22px;
  min-width: 28px;
  border: 1px solid light-dark(#e3e6ea, var(--color-line));
  border-radius: 4px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 0 6px;
  font-size: 12px;
  color: light-dark(#605e5c, var(--color-neutral-600));
  cursor: pointer;
}

.find-opt:hover {
  background: light-dark(#f5f5f5, var(--color-surface-panel));
}

.find-opt.on {
  border-color: light-dark(#185abd, var(--color-blue-300));
  background: light-dark(#e8f0fe, var(--color-blue-950));
  color: light-dark(#185abd, var(--color-blue-300));
}

.find-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: light-dark(#605e5c, var(--color-neutral-600));
  cursor: pointer;
}

.find-check input {
  accent-color: light-dark(#185abd, var(--color-blue-300));
}

.find-action {
  height: 26px;
  border: 1px solid light-dark(#d9d9d9, var(--color-line-strong));
  border-radius: 4px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 0 10px;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.find-action:hover:not(:disabled) {
  background: light-dark(#f5f5f5, var(--color-surface-panel));
}

.find-action:disabled {
  opacity: 0.45;
  cursor: default;
}

.find-error {
  font-size: 11px;
  color: #d13438;
}

.find-hint {
  font-size: 11px;
  color: light-dark(#605e5c, var(--color-neutral-600));
  opacity: 0.85;
}
</style>
