<script setup lang="ts">
import { EditorContent, useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import Image from '@tiptap/extension-image'
import { Markdown } from '@tiptap/markdown'
import { Bold, Code, Heading1, Heading2, Italic, List, ListOrdered, Quote, SquareCode } from 'lucide-vue-next'

const props = defineProps<{ initialContent: string }>()
const emit = defineEmits<{ change: [value: string] }>()

// 保留原始文件头与换行习惯，避免 YAML 元数据被解析为分隔线或标题。
const original = props.initialContent
const prefix = original.match(/^\uFEFF?(?:---[ \t]*\r?\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$))?/)?.[0] ?? ''
const body = original.slice(prefix.length)
const eol = original.includes('\r\n') ? '\r\n' : '\n'
let initialMarkdown: string | undefined

const editor = useEditor({
  content: body,
  contentType: 'markdown',
  extensions: [
    StarterKit.configure({ link: { openOnClick: false }, trailingNode: false }),
    TaskList, TaskItem.configure({ nested: true }), TableKit,
    Image.configure({ inline: true }), Markdown,
  ],
  editorProps: {
    attributes: {
      class: 'md-body md-document min-h-full outline-none',
      'aria-label': 'Markdown 正文',
      spellcheck: 'false',
    },
  },
  onCreate: ({ editor }) => { initialMarkdown = editor.getMarkdown() },
  onUpdate: ({ editor }) => {
    const markdown = editor.getMarkdown()
    if (markdown === initialMarkdown) {
      emit('change', original)
      return
    }
    const text = markdown.replace(/\r?\n/g, eol)
    emit('change', prefix + text + (text && body.endsWith('\n') && !text.endsWith('\n') ? eol : ''))
  },
})

const tools = [
  { name: '一级标题', icon: Heading1, run: () => editor.value?.chain().focus().toggleHeading({ level: 1 }).run() },
  { name: '二级标题', icon: Heading2, run: () => editor.value?.chain().focus().toggleHeading({ level: 2 }).run() },
  { name: '加粗', icon: Bold, run: () => editor.value?.chain().focus().toggleBold().run() },
  { name: '斜体', icon: Italic, run: () => editor.value?.chain().focus().toggleItalic().run() },
  { name: '无序列表', icon: List, run: () => editor.value?.chain().focus().toggleBulletList().run() },
  { name: '有序列表', icon: ListOrdered, run: () => editor.value?.chain().focus().toggleOrderedList().run() },
  { name: '引用', icon: Quote, run: () => editor.value?.chain().focus().toggleBlockquote().run() },
  { name: '行内代码', icon: Code, run: () => editor.value?.chain().focus().toggleCode().run() },
  { name: '代码块', icon: SquareCode, run: () => editor.value?.chain().focus().toggleCodeBlock().run() },
]
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-3 py-1" role="group" aria-label="Markdown 格式">
      <button
        v-for="tool in tools" :key="tool.name"
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-600 hover:bg-surface-hover"
        :title="tool.name" :aria-label="tool.name"
        @mousedown.prevent
        @click="tool.run"
      >
        <component :is="tool.icon" class="h-4 w-4" />
      </button>
    </div>
    <div class="min-h-0 flex-1 overflow-auto">
      <EditorContent :editor="editor" class="mx-auto h-full max-w-4xl px-6 py-6" />
    </div>
  </div>
</template>

<style>
.md-document :is(h1, h2, h3, h4, h5, h6) {
  margin: 1.4em 0 0.6em;
  font-weight: 600;
  line-height: 1.35;
}
.md-document :is(h1, h2) { padding-bottom: 0.35em; border-bottom: 1px solid #e5e5e5; }
.md-document h1 { font-size: 1.9em; }
.md-document h2 { font-size: 1.5em; }
.md-document h3 { font-size: 1.2em; }
.md-document ul { list-style: disc; }
.md-document ol { list-style: decimal; }
.md-document ul[data-type="taskList"] { list-style: none; padding-left: 0; }
.md-document li[data-type="taskItem"] { display: flex; align-items: baseline; gap: 8px; }
.md-document :is(p, pre, table, blockquote, hr) { margin: 1em 0; }
.md-document li > p, .md-document td > p, .md-document th > p { margin: 0; }
.md-document pre { white-space: pre; }
.md-document table { display: block; overflow-x: auto; }
</style>
