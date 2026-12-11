<script setup lang="ts">
// Tiptap Word 编辑器：JSON 文档模型 + 工具栏 + 本地草稿 + .docx 导出。
// why: contenteditable 只能验证交互；Tiptap JSON 才是后续 Lightr Agent
// 按节点/块做结构化编辑的基础。
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { Placeholder } from '@tiptap/extensions'
import TextAlign from '@tiptap/extension-text-align'
import { TableKit } from '@tiptap/extension-table'
import type { JSONContent } from '@tiptap/core'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Code2,
  FileDown,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  Strikethrough,
  Table2,
  Type,
  Underline,
  Undo2,
} from 'lucide-vue-next'
import type { Component } from 'vue'
import { buildDocxBlob, docxFilename } from '../../../services/officeDocx'
import { saveBlob } from '../../../services/fileSave'
import {
  onOfficeDocumentUpdated,
  registerOfficeDocument,
  updateOfficeDocument,
  type OfficeDocumentSnapshot,
} from '../../../services/officeService'
import type { OfficeDocDraft } from '../../../types/office'
import { touchRecent } from '../../../services/officeRecent'

const DRAFT_KEY = 'lightr.office.docDraft.v1'
/** POC 阶段单窗口单文档：固定 id 便于 Lightr Agent 定位当前文档 */
const OFFICE_DOC_ID = 'office-window-doc'

type SaveState = 'idle' | 'saving' | 'saved'

type ToolbarActionId =
  | 'undo'
  | 'redo'
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'paragraph'
  | 'bulletList'
  | 'orderedList'
  | 'blockquote'
  | 'codeBlock'
  | 'horizontalRule'
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'
  | 'link'
  | 'table'

interface ToolbarAction {
  id: ToolbarActionId
  label: string
  icon: Component
}

const toolbarActions: ToolbarAction[] = [
  { id: 'undo', label: '撤销', icon: Undo2 },
  { id: 'redo', label: '重做', icon: Redo2 },
  { id: 'bold', label: '加粗', icon: Bold },
  { id: 'italic', label: '斜体', icon: Italic },
  { id: 'underline', label: '下划线', icon: Underline },
  { id: 'strike', label: '删除线', icon: Strikethrough },
  { id: 'h1', label: '一级标题', icon: Heading1 },
  { id: 'h2', label: '二级标题', icon: Heading2 },
  { id: 'h3', label: '三级标题', icon: Heading3 },
  { id: 'paragraph', label: '正文', icon: Type },
  { id: 'bulletList', label: '无序列表', icon: List },
  { id: 'orderedList', label: '有序列表', icon: ListOrdered },
  { id: 'blockquote', label: '引用', icon: Quote },
  { id: 'codeBlock', label: '代码块', icon: Code2 },
  { id: 'horizontalRule', label: '水平线', icon: Minus },
  { id: 'alignLeft', label: '左对齐', icon: AlignLeft },
  { id: 'alignCenter', label: '居中', icon: AlignCenter },
  { id: 'alignRight', label: '右对齐', icon: AlignRight },
  { id: 'link', label: '链接', icon: Link2 },
  { id: 'table', label: '插入表格', icon: Table2 },
]

const message = useMessage()
const initialDraft = loadDraft()
const title = ref(initialDraft?.title ?? '未命名文档')
const saveState = ref<SaveState>('idle')
const exporting = ref(false)
/** Tiptap 事务计数：工具栏激活态与字数需要在每次选区/文档变化后重新渲染 */
const transactionTick = ref(0)
let saveTimer: ReturnType<typeof setTimeout> | null = null
let dirty = false
let unlistenDocument: (() => void) | null = null

// 卸载钩子按注册顺序执行：先补写草稿，useEditor 内部钩子随后销毁编辑器实例，
// 否则 flushDraft 拿到的已是销毁后的 editor。
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', flushDraft)
  unlistenDocument?.()
  unlistenDocument = null
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  flushDraft()
})

const editor = useEditor({
  content: initialDraft?.content ?? '',
  extensions: [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      // 编辑态下点击链接不应跳转（Tauri 窗口里会直接导航走）
      link: { openOnClick: false },
    }),
    Placeholder.configure({ placeholder: '开始写作，或让 Lightr Agent 帮你起草…' }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    TableKit.configure({ table: { resizable: true } }),
  ],
  editorProps: {
    attributes: {
      class: 'doc-editor min-h-[560px] text-body text-neutral-800 outline-none',
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': '文档正文',
      spellcheck: 'false',
    },
  },
  onCreate: ({ editor: created }) => {
    // 编辑器就绪即注册，保证 Office AI 面板首次发送时 session/new 能注入 office MCP。
    void registerOfficeDocument(OFFICE_DOC_ID, title.value, created.getJSON()).catch(
      () => undefined,
    )
  },
  onTransaction: () => {
    transactionTick.value += 1
  },
  onUpdate: () => {
    scheduleSave()
  },
})

const wordCount = computed(() => {
  // getText() 不是响应式的，依赖事务计数才能在输入后重新计算
  void transactionTick.value
  const text = editor.value?.getText() ?? ''
  return text.replace(/\s/g, '').length
})

const saveLabel = computed(() => {
  if (saveState.value === 'saving') return '保存中…'
  if (saveState.value === 'saved') return '已自动保存'
  return '本地草稿'
})

function isJsonContent(value: unknown): value is JSONContent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  // Tiptap 草稿根节点必须是 doc；其他结构交给编辑器自身安全回退
  return (value as JSONContent).type === 'doc'
}

function isOfficeDocDraft(value: unknown): value is OfficeDocDraft {
  if (!value || typeof value !== 'object') return false
  const draft = value as Partial<OfficeDocDraft>
  return (
    draft.version === 1 &&
    typeof draft.title === 'string' &&
    typeof draft.updatedAt === 'number' &&
    isJsonContent(draft.content)
  )
}

function loadDraft(): OfficeDocDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isOfficeDocDraft(parsed) ? parsed : null
  } catch {
    return null
  }
}

function persistDraft(): void {
  const current = editor.value
  if (!current) return
  const draft: OfficeDocDraft = {
    version: 1,
    title: title.value.trim() || '未命名文档',
    content: current.getJSON(),
    updatedAt: Date.now(),
  }
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft))
    saveState.value = 'saved'
    dirty = false
    // 首页「最近使用」读这份元数据，标题随输入实时更新
    touchRecent('doc', draft.title)
  } catch {
    // 写入失败（隐私模式 / 配额）时保留 dirty，卸载时还能再试一次
    saveState.value = 'idle'
  }
  // 同步给主进程：Lightr Agent 的 office_get_document / office_apply_ops 读这份快照。
  void updateOfficeDocument(OFFICE_DOC_ID, draft.title, draft.content).catch(() => undefined)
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

function flushDraft(): void {
  if (!dirty) return
  persistDraft()
}

function isActionActive(action: ToolbarAction): boolean {
  // 读取事务计数，建立渲染依赖；否则 Tiptap 事务不会触发工具栏重绘。
  void transactionTick.value
  const current = editor.value
  if (!current) return false
  switch (action.id) {
    case 'bold':
      return current.isActive('bold')
    case 'italic':
      return current.isActive('italic')
    case 'underline':
      return current.isActive('underline')
    case 'strike':
      return current.isActive('strike')
    case 'h1':
      return current.isActive('heading', { level: 1 })
    case 'h2':
      return current.isActive('heading', { level: 2 })
    case 'h3':
      return current.isActive('heading', { level: 3 })
    case 'paragraph':
      return current.isActive('paragraph')
    case 'bulletList':
      return current.isActive('bulletList')
    case 'orderedList':
      return current.isActive('orderedList')
    case 'blockquote':
      return current.isActive('blockquote')
    case 'codeBlock':
      return current.isActive('codeBlock')
    case 'alignLeft':
      return current.isActive({ textAlign: 'left' })
    case 'alignCenter':
      return current.isActive({ textAlign: 'center' })
    case 'alignRight':
      return current.isActive({ textAlign: 'right' })
    case 'link':
      return current.isActive('link')
    default:
      return false
  }
}

function runAction(action: ToolbarAction): void {
  const current = editor.value
  if (!current) return
  const chain = current.chain().focus()
  switch (action.id) {
    case 'undo':
      chain.undo().run()
      return
    case 'redo':
      chain.redo().run()
      return
    case 'bold':
      chain.toggleBold().run()
      return
    case 'italic':
      chain.toggleItalic().run()
      return
    case 'underline':
      chain.toggleUnderline().run()
      return
    case 'strike':
      chain.toggleStrike().run()
      return
    case 'h1':
      chain.toggleHeading({ level: 1 }).run()
      return
    case 'h2':
      chain.toggleHeading({ level: 2 }).run()
      return
    case 'h3':
      chain.toggleHeading({ level: 3 }).run()
      return
    case 'paragraph':
      chain.setParagraph().run()
      return
    case 'bulletList':
      chain.toggleBulletList().run()
      return
    case 'orderedList':
      chain.toggleOrderedList().run()
      return
    case 'blockquote':
      chain.toggleBlockquote().run()
      return
    case 'codeBlock':
      chain.toggleCodeBlock().run()
      return
    case 'horizontalRule':
      chain.setHorizontalRule().run()
      return
    case 'alignLeft':
      chain.setTextAlign('left').run()
      return
    case 'alignCenter':
      chain.setTextAlign('center').run()
      return
    case 'alignRight':
      chain.setTextAlign('right').run()
      return
    case 'link': {
      const previous = current.getAttributes('link').href
      const href = window.prompt('输入链接 URL', typeof previous === 'string' ? previous : 'https://')
      if (href === null) return
      if (href.trim() === '') {
        chain.extendMarkRange('link').unsetLink().run()
        return
      }
      chain.extendMarkRange('link').setLink({ href: href.trim() }).run()
      return
    }
    case 'table':
      chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
      return
  }
}

async function exportWord(): Promise<void> {
  const current = editor.value
  if (!current || exporting.value) return
  exporting.value = true
  try {
    const blob = await buildDocxBlob({
      version: 1,
      title: title.value.trim() || '未命名文档',
      content: current.getJSON(),
      updatedAt: Date.now(),
    })
    const saved = await saveBlob(blob, docxFilename(title.value))
    if (saved) message.success('已导出 Word 文档')
  } catch (e) {
    message.error(`导出失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    exporting.value = false
  }
}

/** Agent 通过 lightr-office 修改文档后，主进程把新快照发回当前窗口 */
function applyRemoteSnapshot(snapshot: OfficeDocumentSnapshot): void {
  if (snapshot.docId !== OFFICE_DOC_ID) return
  if (snapshot.title !== title.value) title.value = snapshot.title
  const current = editor.value
  if (!current) return
  if (JSON.stringify(current.getJSON()) === JSON.stringify(snapshot.content)) return
  current.commands.setContent(snapshot.content, { emitUpdate: false })
  // Agent 修改后立即落本地草稿，避免关闭窗口后用旧草稿覆盖 Agent 结果。
  persistDraft()
}

onMounted(async () => {
  // 关闭独立窗口时 Vue 卸载钩子不保证执行，补一层 beforeunload 落盘
  window.addEventListener('beforeunload', flushDraft)
  await nextTick()
  const current = editor.value
  if (current) {
    await registerOfficeDocument(OFFICE_DOC_ID, title.value, current.getJSON()).catch(
      () => undefined,
    )
  }
  touchRecent('doc', title.value)
  unlistenDocument = await onOfficeDocumentUpdated(applyRemoteSnapshot)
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
      <button
        class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-surface-raised px-2.5 py-1.5 text-caption font-medium text-neutral-700 transition-colors hover:bg-surface-hover hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="exporting"
        @click="exportWord"
      >
        <FileDown class="h-3.5 w-3.5" />
        {{ exporting ? '导出中…' : '导出 Word' }}
      </button>
    </div>

    <div class="flex h-10 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line-subtle bg-surface-raised px-3">
      <button
        v-for="action in toolbarActions"
        :key="action.id"
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-surface-hover hover:text-neutral-900"
        :class="isActionActive(action) ? 'bg-surface-active text-neutral-900' : 'text-neutral-500'"
        :title="action.label"
        :aria-label="action.label"
        @mousedown.prevent
        @click="runAction(action)"
      >
        <component :is="action.icon" class="h-4 w-4" />
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-8 py-8">
      <div class="mx-auto min-h-[720px] w-full max-w-[820px] rounded-card border border-line-subtle bg-surface-raised px-16 py-14 shadow-elev-1">
        <EditorContent :editor="editor" />
      </div>
    </div>

    <footer class="flex h-8 shrink-0 items-center justify-between border-t border-line-subtle bg-surface-raised px-4 text-caption text-neutral-500">
      <span>文档模式 · Tiptap 富文本编辑器</span>
      <span class="tnum">{{ wordCount }} 字</span>
    </footer>
  </section>
</template>

<style scoped>
:deep(.doc-editor) {
  min-height: 560px;
  outline: none;
}

:deep(.doc-editor p.is-editor-empty:first-child::before) {
  content: attr(data-placeholder);
  float: left;
  height: 0;
  color: var(--color-neutral-400);
  pointer-events: none;
}

:deep(.doc-editor h1) {
  margin: 1.2em 0 0.5em;
  font-size: 28px;
  line-height: 1.35;
  font-weight: 600;
  color: var(--color-neutral-900);
}

:deep(.doc-editor h2) {
  margin: 1em 0 0.45em;
  font-size: 22px;
  line-height: 1.4;
  font-weight: 600;
  color: var(--color-neutral-900);
}

:deep(.doc-editor h3) {
  margin: 0.9em 0 0.4em;
  font-size: 18px;
  line-height: 1.45;
  font-weight: 600;
  color: var(--color-neutral-900);
}

:deep(.doc-editor p) {
  margin: 0.55em 0;
  line-height: 1.8;
}

:deep(.doc-editor ul),
:deep(.doc-editor ol) {
  margin: 0.6em 0;
  padding-left: 1.6em;
}

:deep(.doc-editor li) {
  margin: 0.25em 0;
  line-height: 1.8;
}

:deep(.doc-editor blockquote) {
  margin: 0.8em 0;
  border-left: 3px solid var(--color-line-strong);
  padding-left: 1em;
  color: var(--color-neutral-600);
}

:deep(.doc-editor pre) {
  margin: 0.8em 0;
  overflow-x: auto;
  border-radius: 8px;
  background: var(--color-surface-panel);
  padding: 0.8em 1em;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.65;
}

:deep(.doc-editor code) {
  border-radius: 4px;
  background: var(--color-surface-panel);
  padding: 0.1em 0.3em;
  font-family: var(--font-mono);
  font-size: 0.92em;
}

:deep(.doc-editor pre code) {
  background: transparent;
  padding: 0;
}

:deep(.doc-editor hr) {
  margin: 1.4em 0;
  border: 0;
  border-top: 1px solid var(--color-line);
}

:deep(.doc-editor table) {
  width: 100%;
  margin: 0.9em 0;
  border-collapse: collapse;
  table-layout: fixed;
}

:deep(.doc-editor .tableWrapper) {
  overflow-x: auto;
}

:deep(.doc-editor .column-resize-handle) {
  position: absolute;
  top: 0;
  bottom: -2px;
  width: 2px;
  background-color: var(--color-line-strong);
  pointer-events: none;
}

:deep(.doc-editor.resize-cursor) {
  cursor: col-resize;
}

:deep(.doc-editor .selectedCell::after) {
  position: absolute;
  inset: 0;
  z-index: 2;
  background: var(--color-surface-active);
  content: '';
  pointer-events: none;
}

:deep(.doc-editor th),
:deep(.doc-editor td) {
  position: relative;
  min-width: 1em;
  border: 1px solid var(--color-line);
  padding: 0.4em 0.6em;
  vertical-align: top;
}

:deep(.doc-editor th) {
  background: var(--color-surface-panel);
  font-weight: 600;
  text-align: left;
}

:deep(.doc-editor a) {
  color: var(--color-blue-600);
  text-decoration: underline;
}
</style>
