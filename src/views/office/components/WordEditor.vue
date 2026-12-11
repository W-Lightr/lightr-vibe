<script setup lang="ts">
// 轻量可视化 Word 编辑器：原生 contenteditable + 工具栏 + 本地草稿。
// why: 本阶段先验证 Office 窗口与编辑交互，不引入 Tiptap 等重依赖；
// 后续替换为 Tiptap 时保留标题/字数/草稿契约即可。
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Heading1,
  Heading2,
  Italic,
  List,
  ListOrdered,
  Redo2,
  Type,
  Underline,
  Undo2,
} from 'lucide-vue-next'
import type { Component } from 'vue'

const DRAFT_KEY = 'lightr.office.docDraft.v1'

interface DocDraft {
  title: string
  html: string
  updatedAt: number
}

type SaveState = 'idle' | 'saving' | 'saved'

interface FormatAction {
  id: string
  label: string
  icon: Component
  command: string
  value?: string
}

const title = ref('未命名文档')
const editorEl = ref<HTMLDivElement | null>(null)
const wordCount = ref(0)
const saveState = ref<SaveState>('idle')
let saveTimer: ReturnType<typeof setTimeout> | null = null
/** 有未落盘的编辑：只有此时才在卸载/关窗时补写，避免「打开即关闭」写入空草稿 */
let dirty = false

const formatActions: FormatAction[] = [
  { id: 'undo', label: '撤销', icon: Undo2, command: 'undo' },
  { id: 'redo', label: '重做', icon: Redo2, command: 'redo' },
  { id: 'bold', label: '加粗', icon: Bold, command: 'bold' },
  { id: 'italic', label: '斜体', icon: Italic, command: 'italic' },
  { id: 'underline', label: '下划线', icon: Underline, command: 'underline' },
  { id: 'h1', label: '一级标题', icon: Heading1, command: 'formatBlock', value: 'H1' },
  { id: 'h2', label: '二级标题', icon: Heading2, command: 'formatBlock', value: 'H2' },
  { id: 'body', label: '正文', icon: Type, command: 'formatBlock', value: 'P' },
  { id: 'ul', label: '无序列表', icon: List, command: 'insertUnorderedList' },
  { id: 'ol', label: '有序列表', icon: ListOrdered, command: 'insertOrderedList' },
  { id: 'left', label: '左对齐', icon: AlignLeft, command: 'justifyLeft' },
  { id: 'center', label: '居中', icon: AlignCenter, command: 'justifyCenter' },
  { id: 'right', label: '右对齐', icon: AlignRight, command: 'justifyRight' },
]

const saveLabel = computed(() => {
  if (saveState.value === 'saving') return '保存中…'
  if (saveState.value === 'saved') return '已自动保存'
  return '本地草稿'
})

function isDocDraft(value: unknown): value is DocDraft {
  if (!value || typeof value !== 'object') return false
  const draft = value as Partial<DocDraft>
  return (
    typeof draft.title === 'string' &&
    typeof draft.html === 'string' &&
    typeof draft.updatedAt === 'number'
  )
}

function loadDraft(): DocDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isDocDraft(parsed) ? parsed : null
  } catch {
    return null
  }
}

function updateCount(): void {
  const text = editorEl.value?.innerText ?? ''
  wordCount.value = text.replace(/\s/g, '').length
}

function persistDraft(): void {
  const draft: DocDraft = {
    title: title.value.trim() || '未命名文档',
    html: editorEl.value?.innerHTML ?? '',
    updatedAt: Date.now(),
  }
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft))
    saveState.value = 'saved'
  } catch {
    saveState.value = 'idle'
  }
  dirty = false
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
}

function scheduleSave(): void {
  dirty = true
  saveState.value = 'saving'
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(persistDraft, 400)
}

/** 窗口关闭 / 组件卸载前补写防抖窗口内的编辑（AC7：重开窗口恢复草稿） */
function flushDraft(): void {
  if (!dirty) return
  persistDraft()
}

function runAction(action: FormatAction): void {
  editorEl.value?.focus()
  document.execCommand(action.command, false, action.value)
  updateCount()
  scheduleSave()
}

/** 工具栏按钮按下时不抢走编辑区焦点/选区，否则格式命令作用不到选中文本 */
function keepEditorSelection(): void {
  // 空实现：仅借 mousedown.prevent 阻止默认的焦点转移
}

function onEditorInput(): void {
  updateCount()
  scheduleSave()
}

onMounted(async () => {
  // 关闭独立窗口时 Vue 卸载钩子不保证执行，补一层 beforeunload 落盘
  window.addEventListener('beforeunload', flushDraft)
  const draft = loadDraft()
  if (draft) {
    title.value = draft.title || '未命名文档'
  }
  await nextTick()
  if (editorEl.value && draft) {
    editorEl.value.innerHTML = draft.html
  }
  updateCount()
})

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', flushDraft)
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  flushDraft()
})
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col bg-surface-app">
    <div class="flex h-12 shrink-0 items-center gap-3 border-b border-line-subtle bg-surface-raised px-4">
      <input
        v-model="title"
        class="field-focus min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-title font-semibold text-neutral-900 outline-none hover:border-line-subtle"
        aria-label="文档标题"
        placeholder="未命名文档"
        @input="scheduleSave"
      />
      <span class="shrink-0 text-caption text-neutral-500">{{ saveLabel }}</span>
    </div>

    <div class="flex h-10 shrink-0 items-center gap-0.5 border-b border-line-subtle bg-surface-raised px-3">
      <button
        v-for="action in formatActions"
        :key="action.id"
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900"
        :title="action.label"
        :aria-label="action.label"
        @mousedown.prevent="keepEditorSelection"
        @click="runAction(action)"
      >
        <component :is="action.icon" class="h-4 w-4" />
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-8 py-8">
      <div class="mx-auto min-h-[720px] w-full max-w-[820px] rounded-card border border-line-subtle bg-surface-raised px-16 py-14 shadow-elev-1">
        <div
          ref="editorEl"
          class="doc-editor min-h-[560px] text-body text-neutral-800 outline-none"
          contenteditable="true"
          role="textbox"
          aria-multiline="true"
          aria-label="文档正文"
          data-placeholder="开始写作，或让 Lightr Agent 帮你起草…"
          spellcheck="false"
          @input="onEditorInput"
        />
      </div>
    </div>

    <footer class="flex h-8 shrink-0 items-center justify-between border-t border-line-subtle bg-surface-raised px-4 text-caption text-neutral-500">
      <span>文档模式 · 轻量可视化编辑器</span>
      <span class="tnum">{{ wordCount }} 字</span>
    </footer>
  </section>
</template>

<style scoped>
.doc-editor:empty::before {
  content: attr(data-placeholder);
  color: var(--color-neutral-400);
  pointer-events: none;
}

.doc-editor :deep(h1) {
  margin: 1.2em 0 0.5em;
  font-size: 28px;
  line-height: 1.35;
  font-weight: 600;
  color: var(--color-neutral-900);
}

.doc-editor :deep(h2) {
  margin: 1em 0 0.45em;
  font-size: 22px;
  line-height: 1.4;
  font-weight: 600;
  color: var(--color-neutral-900);
}

.doc-editor :deep(p) {
  margin: 0.55em 0;
  line-height: 1.8;
}

.doc-editor :deep(ul),
.doc-editor :deep(ol) {
  margin: 0.6em 0;
  padding-left: 1.6em;
}

.doc-editor :deep(li) {
  margin: 0.25em 0;
  line-height: 1.8;
}
</style>
