<script setup lang="ts">
// Word 功能区（Ribbon）：文件 / 开始 / 插入 / 视图 四个标签页。
// why: 仿 Office 的功能区结构，但只放真实可用的命令，不摆不可点击的装饰按钮。
import { computed, ref } from 'vue'
import { useMessage } from 'naive-ui'
import type { Editor } from '@tiptap/core'
import {
  AArrowDown,
  AArrowUp,
  Baseline,
  Bold,
  ClipboardPaste,
  Code2,
  Eraser,
  FileDown,
  Highlighter,
  Italic,
  Link2,
  List,
  ListIndentDecrease,
  ListIndentIncrease,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  Strikethrough,
  Subscript,
  Superscript,
  Table2,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignJustify,
  TextAlignStart,
  Underline,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-vue-next'

const props = defineProps<{
  editor: Editor | null
  /** 事务计数：仅用于触发 isActive / getAttributes 重新求值 */
  tick: number
  zoom: number
  saveLabel: string
  exporting: boolean
}>()

const emit = defineEmits<{
  home: []
  export: []
  'update:zoom': [value: number]
}>()

type Tab = 'home' | 'insert' | 'view'

const message = useMessage()
const activeTab = ref<Tab>('home')

const tabs: { id: Tab; label: string }[] = [
  { id: 'home', label: '开始' },
  { id: 'insert', label: '插入' },
  { id: 'view', label: '视图' },
]

const fontFamilies = [
  { label: 'Calibri', value: 'Calibri, "Segoe UI", sans-serif' },
  { label: 'Arial', value: 'Arial, "Helvetica Neue", sans-serif' },
  { label: 'Times New Roman', value: '"Times New Roman", Times, serif' },
  { label: '微软雅黑', value: '"Microsoft YaHei", "PingFang SC", sans-serif' },
  { label: '宋体', value: 'SimSun, "Songti SC", serif' },
  { label: '黑体', value: 'SimHei, "Heiti SC", sans-serif' },
]

const fontSizes = [
  '8pt', '9pt', '10pt', '11pt', '12pt', '14pt', '16pt', '18pt',
  '20pt', '24pt', '28pt', '32pt', '36pt', '48pt', '72pt',
]

const lineHeights = [
  { label: '1.0', value: '1' },
  { label: '1.15', value: '1.15' },
  { label: '1.5', value: '1.5' },
  { label: '2.0', value: '2' },
]

type Chain = ReturnType<Editor['chain']>

const textStyle = computed(() => {
  void props.tick
  return (props.editor?.getAttributes('textStyle') ?? {}) as Record<string, string>
})

const currentFamily = computed(() => textStyle.value.fontFamily ?? '')
const currentSize = computed(() => textStyle.value.fontSize ?? '')
const currentSizePt = computed(() => Number.parseFloat(currentSize.value) || 11)
const textColor = computed(() => textStyle.value.color ?? '#171717')
const highlightColor = computed(() => textStyle.value.backgroundColor ?? '#fff2cc')

const currentLineHeight = computed(() => {
  void props.tick
  const paragraph = props.editor?.getAttributes('paragraph') ?? {}
  const heading = props.editor?.getAttributes('heading') ?? {}
  return String(paragraph.lineHeight ?? heading.lineHeight ?? '')
})

function active(name: string | Record<string, unknown>, attrs?: Record<string, unknown>): boolean {
  void props.tick
  const current = props.editor
  if (!current) return false
  return typeof name === 'string' ? current.isActive(name, attrs) : current.isActive(name)
}

function run(fn: (chain: Chain) => Chain): void {
  const current = props.editor
  if (!current) return
  fn(current.chain().focus()).run()
}

function setFontFamily(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  run((chain) => (value ? chain.setFontFamily(value) : chain.unsetFontFamily()))
}

function setFontSize(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  run((chain) => (value ? chain.setFontSize(value) : chain.unsetFontSize()))
}

function stepFontSize(delta: number): void {
  const next = Math.min(72, Math.max(8, Math.round(currentSizePt.value + delta)))
  run((chain) => chain.setFontSize(`${next}pt`))
}

function setTextColor(event: Event): void {
  const value = (event.target as HTMLInputElement).value
  run((chain) => chain.setColor(value))
}

function setHighlight(event: Event): void {
  const value = (event.target as HTMLInputElement).value
  run((chain) => chain.setBackgroundColor(value))
}

function setLineHeight(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  run((chain) => (value ? chain.setLineHeight(value) : chain.unsetLineHeight()))
}

function clearFormatting(): void {
  run((chain) => chain.unsetAllMarks().clearNodes())
}

function insertLink(): void {
  const current = props.editor
  if (!current) return
  const previous = current.getAttributes('link').href
  const href = window.prompt('输入链接 URL', typeof previous === 'string' ? previous : 'https://')
  if (href === null) return
  const chain = current.chain().focus()
  if (href.trim() === '') {
    chain.extendMarkRange('link').unsetLink().run()
    return
  }
  chain.extendMarkRange('link').setLink({ href: href.trim() }).run()
}

async function pastePlainText(): Promise<void> {
  const current = props.editor
  if (!current) return
  try {
    const text = await navigator.clipboard.readText()
    if (!text) {
      message.info('剪贴板里没有文本')
      return
    }
    current.chain().focus().insertContent(text).run()
  } catch {
    message.warning('无法读取剪贴板，请用 Ctrl+V 粘贴')
  }
}

function setZoom(value: number): void {
  emit('update:zoom', Math.min(200, Math.max(50, value)))
}
</script>

<template>
  <div class="shrink-0 border-b border-line bg-surface-raised">
    <!-- 标签页行 -->
    <div class="flex h-10 items-center gap-0.5 px-2">
      <button
        class="mr-1 flex h-7 cursor-pointer items-center gap-1 rounded-md bg-[#185abd] px-2.5 text-caption font-medium text-white transition-colors hover:bg-[#124a9c]"
        title="返回最近文件"
        @click="emit('home')"
      >
        文件
      </button>
      <button
        v-for="tab in tabs"
        :key="tab.id"
        class="relative h-7 cursor-pointer rounded-md px-3 text-body-sm transition-colors"
        :class="
          activeTab === tab.id
            ? 'font-medium text-[#185abd]'
            : 'text-neutral-600 hover:bg-surface-hover hover:text-neutral-900'
        "
        @click="activeTab = tab.id"
      >
        {{ tab.label }}
        <span
          v-if="activeTab === tab.id"
          class="absolute inset-x-2 -bottom-[9px] h-0.5 rounded-full bg-[#185abd]"
        />
      </button>

      <span class="flex-1" />

      <button
        class="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900"
        title="撤销"
        @mousedown.prevent
        @click="run((chain) => chain.undo())"
      >
        <Undo2 class="h-3.5 w-3.5" />
      </button>
      <button
        class="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900"
        title="重做"
        @mousedown.prevent
        @click="run((chain) => chain.redo())"
      >
        <Redo2 class="h-3.5 w-3.5" />
      </button>
      <span class="ml-1 text-caption text-neutral-500">{{ saveLabel }}</span>
      <button
        class="ml-2 flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-line px-2.5 text-caption font-medium text-neutral-700 transition-colors hover:bg-surface-hover hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="exporting"
        @click="emit('export')"
      >
        <FileDown class="h-3.5 w-3.5" />
        {{ exporting ? '导出中…' : '导出 Word' }}
      </button>
    </div>

    <!-- 功能区主体 -->
    <div class="flex h-[92px] items-stretch gap-0 overflow-x-auto px-2 py-1.5">
      <!-- 开始 -->
      <template v-if="activeTab === 'home'">
        <div class="ribbon-group">
          <div class="flex flex-col items-center gap-1">
            <button
              class="ribbon-big"
              title="粘贴（纯文本）"
              @mousedown.prevent
              @click="pastePlainText"
            >
              <ClipboardPaste class="h-5 w-5" />
              <span class="text-micro">粘贴</span>
            </button>
          </div>
          <span class="ribbon-label">剪贴板</span>
        </div>

        <div class="ribbon-group">
          <div class="flex flex-col gap-1">
            <div class="flex items-center gap-1">
              <select class="ribbon-select w-[132px]" :value="currentFamily" @change="setFontFamily">
                <option value="">默认字体</option>
                <option v-for="font in fontFamilies" :key="font.label" :value="font.value">
                  {{ font.label }}
                </option>
              </select>
              <select class="ribbon-select w-[62px]" :value="currentSize" @change="setFontSize">
                <option value="">字号</option>
                <option v-for="size in fontSizes" :key="size" :value="size">{{ size.replace('pt', '') }}</option>
              </select>
              <button class="ribbon-btn" title="增大字号" @mousedown.prevent @click="stepFontSize(1)">
                <AArrowUp class="h-4 w-4" />
              </button>
              <button class="ribbon-btn" title="减小字号" @mousedown.prevent @click="stepFontSize(-1)">
                <AArrowDown class="h-4 w-4" />
              </button>
              <button class="ribbon-btn" title="清除格式" @mousedown.prevent @click="clearFormatting">
                <Eraser class="h-4 w-4" />
              </button>
            </div>
            <div class="flex items-center gap-0.5">
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active('bold') }"
                title="加粗"
                @mousedown.prevent
                @click="run((chain) => chain.toggleBold())"
              >
                <Bold class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active('italic') }"
                title="斜体"
                @mousedown.prevent
                @click="run((chain) => chain.toggleItalic())"
              >
                <Italic class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active('underline') }"
                title="下划线"
                @mousedown.prevent
                @click="run((chain) => chain.toggleUnderline())"
              >
                <Underline class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active('strike') }"
                title="删除线"
                @mousedown.prevent
                @click="run((chain) => chain.toggleStrike())"
              >
                <Strikethrough class="h-4 w-4" />
              </button>
              <span class="mx-0.5 h-5 w-px bg-line-subtle" />
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active('superscript') }"
                title="上标"
                @mousedown.prevent
                @click="run((chain) => chain.toggleSuperscript())"
              >
                <Superscript class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active('subscript') }"
                title="下标"
                @mousedown.prevent
                @click="run((chain) => chain.toggleSubscript())"
              >
                <Subscript class="h-4 w-4" />
              </button>
              <span class="mx-0.5 h-5 w-px bg-line-subtle" />
              <label class="ribbon-btn relative cursor-pointer" title="文字颜色">
                <Baseline class="h-4 w-4" />
                <span
                  class="absolute inset-x-1 bottom-0.5 h-[3px] rounded-full"
                  :style="{ backgroundColor: textColor }"
                />
                <input type="color" class="sr-only" :value="textColor" @input="setTextColor" />
              </label>
              <label class="ribbon-btn relative cursor-pointer" title="高亮颜色">
                <Highlighter class="h-4 w-4" />
                <span
                  class="absolute inset-x-1 bottom-0.5 h-[3px] rounded-full"
                  :style="{ backgroundColor: highlightColor }"
                />
                <input type="color" class="sr-only" :value="highlightColor" @input="setHighlight" />
              </label>
            </div>
          </div>
          <span class="ribbon-label">字体</span>
        </div>

        <div class="ribbon-group">
          <div class="flex flex-col gap-1">
            <div class="flex items-center gap-0.5">
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active('bulletList') }"
                title="无序列表"
                @mousedown.prevent
                @click="run((chain) => chain.toggleBulletList())"
              >
                <List class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active('orderedList') }"
                title="有序列表"
                @mousedown.prevent
                @click="run((chain) => chain.toggleOrderedList())"
              >
                <ListOrdered class="h-4 w-4" />
              </button>
              <span class="mx-0.5 h-5 w-px bg-line-subtle" />
              <button
                class="ribbon-btn"
                title="减少缩进"
                @mousedown.prevent
                @click="run((chain) => chain.outdent())"
              >
                <ListIndentDecrease class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                title="增加缩进"
                @mousedown.prevent
                @click="run((chain) => chain.indent())"
              >
                <ListIndentIncrease class="h-4 w-4" />
              </button>
            </div>
            <div class="flex items-center gap-0.5">
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active({ textAlign: 'left' }) }"
                title="左对齐"
                @mousedown.prevent
                @click="run((chain) => chain.setTextAlign('left'))"
              >
                <TextAlignStart class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active({ textAlign: 'center' }) }"
                title="居中"
                @mousedown.prevent
                @click="run((chain) => chain.setTextAlign('center'))"
              >
                <TextAlignCenter class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active({ textAlign: 'right' }) }"
                title="右对齐"
                @mousedown.prevent
                @click="run((chain) => chain.setTextAlign('right'))"
              >
                <TextAlignEnd class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active({ textAlign: 'justify' }) }"
                title="两端对齐"
                @mousedown.prevent
                @click="run((chain) => chain.setTextAlign('justify'))"
              >
                <TextAlignJustify class="h-4 w-4" />
              </button>
              <select
                class="ribbon-select ml-1 w-[68px]"
                :value="currentLineHeight"
                title="行距"
                @change="setLineHeight"
              >
                <option value="">行距</option>
                <option v-for="item in lineHeights" :key="item.value" :value="item.value">
                  {{ item.label }}
                </option>
              </select>
            </div>
          </div>
          <span class="ribbon-label">段落</span>
        </div>

        <div class="ribbon-group">
          <div class="grid grid-cols-2 gap-1">
            <button
              class="ribbon-style"
              :class="{ 'is-active': active('paragraph') }"
              @mousedown.prevent
              @click="run((chain) => chain.setParagraph())"
            >
              正文
            </button>
            <button
              class="ribbon-style"
              :class="{ 'is-active': active('heading', { level: 1 }) }"
              @mousedown.prevent
              @click="run((chain) => chain.toggleHeading({ level: 1 }))"
            >
              标题 1
            </button>
            <button
              class="ribbon-style"
              :class="{ 'is-active': active('heading', { level: 2 }) }"
              @mousedown.prevent
              @click="run((chain) => chain.toggleHeading({ level: 2 }))"
            >
              标题 2
            </button>
            <button
              class="ribbon-style"
              :class="{ 'is-active': active('heading', { level: 3 }) }"
              @mousedown.prevent
              @click="run((chain) => chain.toggleHeading({ level: 3 }))"
            >
              标题 3
            </button>
          </div>
          <span class="ribbon-label">样式</span>
        </div>
      </template>

      <!-- 插入 -->
      <template v-else-if="activeTab === 'insert'">
        <div class="ribbon-group">
          <div class="flex flex-col items-center gap-1">
            <button
              class="ribbon-big"
              title="插入 3×3 表格"
              @mousedown.prevent
              @click="run((chain) => chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }))"
            >
              <Table2 class="h-5 w-5" />
              <span class="text-micro">表格</span>
            </button>
          </div>
          <span class="ribbon-label">表格</span>
        </div>

        <div class="ribbon-group">
          <div class="flex flex-col gap-1">
            <div class="flex items-center gap-0.5">
              <button class="ribbon-btn" title="插入链接" @mousedown.prevent @click="insertLink">
                <Link2 class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                title="分割线"
                @mousedown.prevent
                @click="run((chain) => chain.setHorizontalRule())"
              >
                <Minus class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active('blockquote') }"
                title="引用"
                @mousedown.prevent
                @click="run((chain) => chain.toggleBlockquote())"
              >
                <Quote class="h-4 w-4" />
              </button>
              <button
                class="ribbon-btn"
                :class="{ 'is-active': active('codeBlock') }"
                title="代码块"
                @mousedown.prevent
                @click="run((chain) => chain.toggleCodeBlock())"
              >
                <Code2 class="h-4 w-4" />
              </button>
            </div>
          </div>
          <span class="ribbon-label">插入</span>
        </div>
      </template>

      <!-- 视图 -->
      <template v-else>
        <div class="ribbon-group">
          <div class="flex flex-col gap-1">
            <div class="flex items-center gap-1">
              <button class="ribbon-btn" title="缩小" @click="setZoom(zoom - 10)">
                <ZoomOut class="h-4 w-4" />
              </button>
              <span class="tnum w-10 text-center text-caption text-neutral-600">{{ zoom }}%</span>
              <button class="ribbon-btn" title="放大" @click="setZoom(zoom + 10)">
                <ZoomIn class="h-4 w-4" />
              </button>
            </div>
            <div class="flex items-center gap-1">
              <button class="ribbon-style" @click="setZoom(100)">100%</button>
              <button class="ribbon-style" @click="setZoom(125)">125%</button>
              <button class="ribbon-style" @click="setZoom(150)">150%</button>
            </div>
          </div>
          <span class="ribbon-label">缩放</span>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ribbon-group {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 0 8px;
  border-right: 1px solid var(--color-line-subtle);
}

.ribbon-group:last-child {
  border-right: none;
}

.ribbon-label {
  text-align: center;
  font-size: 10px;
  line-height: 14px;
  color: var(--color-neutral-400);
}

.ribbon-btn {
  display: inline-flex;
  height: 24px;
  min-width: 24px;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border-radius: 4px;
  padding: 0 4px;
  color: var(--color-neutral-700);
  transition: background-color 120ms;
}

.ribbon-btn:hover {
  background-color: var(--color-surface-hover);
}

.ribbon-btn.is-active {
  background-color: var(--color-surface-active);
  color: var(--color-neutral-900);
}

.ribbon-big {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border-radius: 4px;
  padding: 4px 10px;
  color: var(--color-neutral-700);
  transition: background-color 120ms;
}

.ribbon-big:hover {
  background-color: var(--color-surface-hover);
}

.ribbon-select {
  height: 24px;
  border: 1px solid var(--color-line);
  border-radius: 4px;
  background-color: var(--color-surface-raised);
  padding: 0 4px;
  font-size: 12px;
  color: var(--color-neutral-700);
  outline: none;
}

.ribbon-select:focus {
  border-color: var(--color-neutral-500);
}

.ribbon-style {
  height: 24px;
  border: 1px solid var(--color-line);
  border-radius: 4px;
  padding: 0 8px;
  font-size: 12px;
  color: var(--color-neutral-700);
  transition:
    background-color 120ms,
    border-color 120ms;
}

.ribbon-style:hover {
  background-color: var(--color-surface-hover);
}

.ribbon-style.is-active {
  border-color: var(--color-neutral-400);
  background-color: var(--color-surface-active);
  color: var(--color-neutral-900);
}
</style>
