<script setup lang="ts">
// Word 功能区：对齐 GenOffice 的 Office 风格骨架。
// 结构参考 apps/docs/src/renderer/components/Ribbon.tsx + styles.css：
// 灰色 ribbon 框 + 白色圆角命令卡、快速访问区、无分组标题、蓝色文件标签。
import { computed, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import type { Editor } from '@tiptap/core'
import {
  AArrowDown,
  AArrowUp,
  Baseline,
  Bold,
  Brush,
  ClipboardPaste,
  Code2,
  Copy,
  Eraser,
  FileDown,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListIndentDecrease,
  ListIndentIncrease,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  Save,
  Scissors,
  Search,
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

import WordSymbols from './WordSymbols.vue'

const props = defineProps<{
  editor: Editor | null
  /** 事务计数：仅用于触发 isActive / getAttributes 重新求值 */
  tick: number
  zoom: number
  exporting: boolean
  autosave: boolean
  showMarks: boolean
  showRuler: boolean
  brushActive: boolean
}>()

const emit = defineEmits<{
  home: []
  export: []
  save: []
  find: []
  import: []
  formatBrush: []
  'update:zoom': [value: number]
  'update:autosave': [value: boolean]
  'update:showMarks': [value: boolean]
  'update:showRuler': [value: boolean]
  pageSetup: []
  pageBreak: []
  image: []
}>()

type Tab = 'home' | 'insert' | 'view'

const message = useMessage()
const activeTab = ref<Tab>('home')
const fileOpen = ref(false)
const pasteOpen = ref(false)
const symbolsOpen = ref(false)

const tabs: { id: Tab; label: string }[] = [
  { id: 'home', label: '开始' },
  { id: 'insert', label: '插入' },
  { id: 'view', label: '视图' },
]

const FONT_STACKS: Record<string, string> = {
  Calibri: 'Calibri, "Segoe UI", sans-serif',
  Arial: 'Arial, "Helvetica Neue", sans-serif',
  'Times New Roman': '"Times New Roman", Times, serif',
  微软雅黑: '"Microsoft YaHei", "PingFang SC", sans-serif',
  宋体: 'SimSun, "Songti SC", serif',
  黑体: 'SimHei, "Heiti SC", sans-serif',
  仿宋: 'FangSong, "FangSong_GB2312", serif',
  楷体: 'KaiTi, "Kaiti SC", serif',
}

const fontNames = Object.keys(FONT_STACKS)
const fontSizes = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72]

const lineHeights = [
  { label: '1.0', value: '1' },
  { label: '1.15', value: '1.15' },
  { label: '1.5', value: '1.5' },
  { label: '2.0', value: '2' },
  { label: '2.5', value: '2.5' },
  { label: '3.0', value: '3' },
]

type Chain = ReturnType<Editor['chain']>

const textStyle = computed(() => {
  void props.tick
  return (props.editor?.getAttributes('textStyle') ?? {}) as Record<string, string>
})

/** 当前字体名（从 CSS 栈里取第一个族名，并映射回常用字体名） */
const currentFont = computed(() => {
  const stack = textStyle.value.fontFamily ?? ''
  const first = stack.split(',')[0]?.replace(/["']/g, '').trim() ?? ''
  if (!first) return ''
  const known = Object.entries(FONT_STACKS).find(([, value]) => {
    const family = value.split(',')[0]?.replace(/["']/g, '').trim()
    return family?.toLowerCase() === first.toLowerCase()
  })
  return known?.[0] ?? first
})

const currentSize = computed(() => {
  const size = textStyle.value.fontSize ?? ''
  return Number.parseFloat(size) || ''
})

/**
 * 字体 / 字号输入框用本地草稿：编辑器事务会触发重渲染，
 * 如果直接 :value 绑定 computed，聚焦时的输入会被下一次渲染清空。
 */
const fontDraft = ref(currentFont.value)
const sizeDraft = ref(currentSize.value ? String(currentSize.value) : '')
const editingFont = ref(false)
const editingSize = ref(false)

watch(currentFont, (value) => {
  if (!editingFont.value) fontDraft.value = value
})

watch(currentSize, (value) => {
  if (!editingSize.value) sizeDraft.value = value ? String(value) : ''
})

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

function applyFont(): void {
  const name = fontDraft.value.trim()
  if (!name) {
    run((chain) => chain.unsetFontFamily())
    return
  }
  run((chain) => chain.setFontFamily(FONT_STACKS[name] ?? name))
}

function applySize(): void {
  const raw = sizeDraft.value.trim().replace(/pt$/i, '')
  const value = Number.parseFloat(raw)
  if (!Number.isFinite(value) || value <= 0) {
    run((chain) => chain.unsetFontSize())
    return
  }
  run((chain) => chain.setFontSize(`${value}pt`))
}

function stepFontSize(delta: number): void {
  const base = Number(currentSize.value) || 11
  const next = Math.min(72, Math.max(8, Math.round((base + delta) * 2) / 2))
  run((chain) => chain.setFontSize(`${next}pt`))
}

function commitFontOnEnter(event: KeyboardEvent): void {
  applyFont()
  ;(event.target as HTMLInputElement | null)?.blur()
}

function commitSizeOnEnter(event: KeyboardEvent): void {
  applySize()
  ;(event.target as HTMLInputElement | null)?.blur()
}

function setTextColor(event: Event): void {
  run((chain) => chain.setColor((event.target as HTMLInputElement).value))
}

function setHighlight(event: Event): void {
  run((chain) => chain.setBackgroundColor((event.target as HTMLInputElement).value))
}

function setLineHeight(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  run((chain) => (value ? chain.setLineHeight(value) : chain.unsetLineHeight()))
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

async function pasteClipboard(mode: 'auto' | 'text'): Promise<void> {
  const current = props.editor
  if (!current) return
  pasteOpen.value = false
  try {
    if (mode === 'auto' && navigator.clipboard.read) {
      const items = await navigator.clipboard.read()
      for (const item of items) {
        if (item.types.includes('text/html')) {
          const html = await (await item.getType('text/html')).text()
          current.chain().focus().insertContent(html).run()
          return
        }
      }
    }
    const text = await navigator.clipboard.readText()
    if (!text) {
      message.info('剪贴板里没有可粘贴的内容')
      return
    }
    current.chain().focus().insertContent(text).run()
  } catch {
    message.warning('无法读取剪贴板，请用 Ctrl+V 粘贴')
  }
}

function copySelection(cut: boolean): void {
  const current = props.editor
  if (!current) return
  const { from, to } = current.state.selection
  if (from === to) {
    message.info('请先选中要复制的内容')
    return
  }
  const text = current.state.doc.textBetween(from, to, '\n')
  void navigator.clipboard
    .writeText(text)
    .then(() => {
      if (cut) current.chain().focus().deleteSelection().run()
    })
    .catch(() => message.warning('无法写入剪贴板'))
}

function setZoom(value: number): void {
  emit('update:zoom', Math.min(200, Math.max(50, value)))
}

function closeMenus(): void {
  fileOpen.value = false
  pasteOpen.value = false
}
</script>

<template>
  <div class="ribbon" @click.self="closeMenus">
    <!-- 标签行：文件 / 快速访问 / 自动保存 / 标签页 -->
    <div class="ribbon-tabs">
      <div class="relative">
        <button class="tab-file" @click.stop="fileOpen = !fileOpen">文件</button>
        <div v-if="fileOpen" class="file-menu" @click.stop>
          <button @click="emit('home'); closeMenus()">返回最近文件</button>
          <button @click="emit('import'); closeMenus()">打开 Word 文档…</button>
          <button @click="emit('save'); closeMenus()">保存草稿</button>
          <button @click="emit('export'); closeMenus()">导出 Word</button>
        </div>
      </div>

      <button class="qa-btn" title="保存草稿" @mousedown.prevent @click="emit('save')">
        <Save class="h-4 w-4" />
      </button>
      <button class="qa-btn" title="撤销" @mousedown.prevent @click="run((chain) => chain.undo())">
        <Undo2 class="h-4 w-4" />
      </button>
      <button class="qa-btn" title="重做" @mousedown.prevent @click="run((chain) => chain.redo())">
        <Redo2 class="h-4 w-4" />
      </button>

      <label class="autosave" :class="{ on: autosave }" title="自动保存草稿">
        <span class="knob" />
        <span>自动保存</span>
        <input
          type="checkbox"
          class="sr-only"
          :checked="autosave"
          @change="emit('update:autosave', ($event.target as HTMLInputElement).checked)"
        />
      </label>

      <button
        v-for="tab in tabs"
        :key="tab.id"
        class="ribbon-tab"
        :class="{ active: activeTab === tab.id }"
        @click="activeTab = tab.id"
      >
        {{ tab.label }}
      </button>

      <span class="flex-1" />

      <button
        class="mode-btn mr-1"
        title="查找和替换 (Ctrl+F)"
        @click="emit('find')"
      >
        <Search class="h-3.5 w-3.5" />
        查找
      </button>
      <button
        class="mode-btn"
        :disabled="exporting"
        @click="emit('export')"
      >
        <FileDown class="h-3.5 w-3.5" />
        {{ exporting ? '导出中…' : '导出 Word' }}
      </button>
    </div>

    <!-- 命令卡 -->
    <div class="ribbon-body">
      <template v-if="activeTab === 'home'">
        <!-- 剪贴板 -->
        <div class="group">
          <div class="group-items">
            <div class="relative flex flex-col items-center">
              <button class="big" title="粘贴" @mousedown.prevent @click="pasteClipboard('auto')">
                <span class="big-icon"><ClipboardPaste class="h-7 w-7" /></span>
                <span class="flex items-center gap-0.5">
                  粘贴
                  <span
                    class="caret"
                    title="粘贴选项"
                    @mousedown.prevent
                    @click.stop="pasteOpen = !pasteOpen"
                  >▾</span>
                </span>
              </button>
              <div v-if="pasteOpen" class="paste-menu" @click.stop>
                <button @click="pasteClipboard('auto')">保留源格式</button>
                <button @click="pasteClipboard('text')">只保留文本</button>
              </div>
            </div>
            <div class="flex flex-col">
              <button class="small" title="剪切" @mousedown.prevent @click="copySelection(true)">
                <Scissors class="h-4 w-4" />
              </button>
              <button class="small" title="复制" @mousedown.prevent @click="copySelection(false)">
                <Copy class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: brushActive }"
                :title="brushActive ? '格式刷：点选目标文字应用格式' : '格式刷：先选中源文字再点此复制格式'"
                @mousedown.prevent
                @click="emit('formatBrush')"
              >
                <Brush class="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        <div class="sep" />

        <!-- 字体 -->
        <div class="group">
          <div class="group-items flex-col items-stretch">
            <div class="flex items-center gap-1">
              <input
                v-model="fontDraft"
                class="combo w-[118px]"
                list="ribbon-font-names"
                placeholder="字体"
                title="字体"
                @focus="editingFont = true"
                @blur="editingFont = false; applyFont()"
                @keydown.enter.prevent="commitFontOnEnter"
              />
              <datalist id="ribbon-font-names">
                <option v-for="name in fontNames" :key="name" :value="name" />
              </datalist>
              <input
                v-model="sizeDraft"
                class="combo w-[52px] text-center"
                list="ribbon-font-sizes"
                placeholder="字号"
                title="字号"
                @focus="editingSize = true"
                @blur="editingSize = false; applySize()"
                @keydown.enter.prevent="commitSizeOnEnter"
              />
              <datalist id="ribbon-font-sizes">
                <option v-for="size in fontSizes" :key="size" :value="size" />
              </datalist>
              <button class="small" title="增大字号" @mousedown.prevent @click="stepFontSize(1)">
                <AArrowUp class="h-4 w-4" />
              </button>
              <button class="small" title="减小字号" @mousedown.prevent @click="stepFontSize(-1)">
                <AArrowDown class="h-4 w-4" />
              </button>
              <button
                class="small"
                title="清除格式"
                @mousedown.prevent
                @click="run((chain) => chain.unsetAllMarks().clearNodes())"
              >
                <Eraser class="h-4 w-4" />
              </button>
            </div>
            <div class="flex items-center gap-0.5">
              <button
                class="small"
                :class="{ active: active('bold') }"
                title="加粗"
                @mousedown.prevent
                @click="run((chain) => chain.toggleBold())"
              >
                <Bold class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active('italic') }"
                title="斜体"
                @mousedown.prevent
                @click="run((chain) => chain.toggleItalic())"
              >
                <Italic class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active('underline') }"
                title="下划线"
                @mousedown.prevent
                @click="run((chain) => chain.toggleUnderline())"
              >
                <Underline class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active('strike') }"
                title="删除线"
                @mousedown.prevent
                @click="run((chain) => chain.toggleStrike())"
              >
                <Strikethrough class="h-4 w-4" />
              </button>
              <span class="v-sep" />
              <button
                class="small"
                :class="{ active: active('superscript') }"
                title="上标"
                @mousedown.prevent
                @click="run((chain) => chain.toggleSuperscript())"
              >
                <Superscript class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active('subscript') }"
                title="下标"
                @mousedown.prevent
                @click="run((chain) => chain.toggleSubscript())"
              >
                <Subscript class="h-4 w-4" />
              </button>
              <span class="v-sep" />
              <label class="small relative cursor-pointer" title="文字颜色">
                <Baseline class="h-4 w-4" />
                <span
                  class="absolute inset-x-1 bottom-0.5 h-[3px] rounded-full"
                  :style="{ backgroundColor: textColor }"
                />
                <input type="color" class="sr-only" :value="textColor" @input="setTextColor" />
              </label>
              <label class="small relative cursor-pointer" title="高亮颜色">
                <Highlighter class="h-4 w-4" />
                <span
                  class="absolute inset-x-1 bottom-0.5 h-[3px] rounded-full"
                  :style="{ backgroundColor: highlightColor }"
                />
                <input type="color" class="sr-only" :value="highlightColor" @input="setHighlight" />
              </label>
            </div>
          </div>
        </div>

        <div class="sep" />

        <!-- 段落 -->
        <div class="group">
          <div class="group-items flex-col items-stretch">
            <div class="flex items-center gap-0.5">
              <button
                class="small"
                :class="{ active: active('bulletList') }"
                title="项目符号"
                @mousedown.prevent
                @click="run((chain) => chain.toggleBulletList())"
              >
                <List class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active('orderedList') }"
                title="编号"
                @mousedown.prevent
                @click="run((chain) => chain.toggleOrderedList())"
              >
                <ListOrdered class="h-4 w-4" />
              </button>
              <span class="v-sep" />
              <button
                class="small"
                title="减少缩进"
                @mousedown.prevent
                @click="run((chain) => chain.outdent())"
              >
                <ListIndentDecrease class="h-4 w-4" />
              </button>
              <button
                class="small"
                title="增加缩进"
                @mousedown.prevent
                @click="run((chain) => chain.indent())"
              >
                <ListIndentIncrease class="h-4 w-4" />
              </button>
              <span class="v-sep" />
              <select
                class="combo w-[62px]"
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
            <div class="flex items-center gap-0.5">
              <button
                class="small"
                :class="{ active: active({ textAlign: 'left' }) }"
                title="左对齐"
                @mousedown.prevent
                @click="run((chain) => chain.setTextAlign('left'))"
              >
                <TextAlignStart class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active({ textAlign: 'center' }) }"
                title="居中"
                @mousedown.prevent
                @click="run((chain) => chain.setTextAlign('center'))"
              >
                <TextAlignCenter class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active({ textAlign: 'right' }) }"
                title="右对齐"
                @mousedown.prevent
                @click="run((chain) => chain.setTextAlign('right'))"
              >
                <TextAlignEnd class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active({ textAlign: 'justify' }) }"
                title="两端对齐"
                @mousedown.prevent
                @click="run((chain) => chain.setTextAlign('justify'))"
              >
                <TextAlignJustify class="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        <div class="sep" />

        <!-- 样式 -->
        <div class="group">
          <div class="group-items">
            <button
              class="style-card"
              :class="{ active: active('paragraph') }"
              @mousedown.prevent
              @click="run((chain) => chain.setParagraph())"
            >
              正文
            </button>
            <button
              class="style-card heading"
              :class="{ active: active('heading', { level: 1 }) }"
              @mousedown.prevent
              @click="run((chain) => chain.toggleHeading({ level: 1 }))"
            >
              标题 1
            </button>
            <button
              class="style-card heading"
              :class="{ active: active('heading', { level: 2 }) }"
              @mousedown.prevent
              @click="run((chain) => chain.toggleHeading({ level: 2 }))"
            >
              标题 2
            </button>
            <button
              class="style-card heading"
              :class="{ active: active('heading', { level: 3 }) }"
              @mousedown.prevent
              @click="run((chain) => chain.toggleHeading({ level: 3 }))"
            >
              标题 3
            </button>
          </div>
        </div>
      </template>

      <template v-else-if="activeTab === 'insert'">
        <div class="group">
          <div class="group-items">
            <button
              class="big"
              title="插入 3×3 表格"
              @mousedown.prevent
              @click="run((chain) => chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }))"
            >
              <span class="big-icon"><Table2 class="h-7 w-7" /></span>
              <span>表格</span>
            </button>
            <button class="big" title="插入图片" @click="emit('image')">
              <span class="big-icon"><ImageIcon class="h-7 w-7" /></span>
              <span>图片</span>
            </button>
          </div>
        </div>

        <div class="sep" />

        <!-- 分页 / 符号 -->
        <div class="group relative">
          <div class="group-items flex-col items-stretch">
            <div class="flex items-center gap-0.5">
              <button class="small gap-1 px-2 text-caption" title="插入分页符" @click="emit('pageBreak')">
                分页符
              </button>
              <button
                class="small gap-1 px-2 text-caption"
                title="插入符号"
                @click="symbolsOpen = !symbolsOpen"
              >
                Ω 符号
              </button>
            </div>
          </div>
          <WordSymbols
            v-if="symbolsOpen"
            :editor="editor"
            @close="symbolsOpen = false"
          />
        </div>

        <div class="sep" />

        <div class="group">
          <div class="group-items flex-col items-stretch">
            <div class="flex items-center gap-0.5">
              <button class="small" title="插入链接" @mousedown.prevent @click="insertLink">
                <Link2 class="h-4 w-4" />
              </button>
              <button
                class="small"
                title="分割线"
                @mousedown.prevent
                @click="run((chain) => chain.setHorizontalRule())"
              >
                <Minus class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active('blockquote') }"
                title="引用"
                @mousedown.prevent
                @click="run((chain) => chain.toggleBlockquote())"
              >
                <Quote class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active('codeBlock') }"
                title="代码块"
                @mousedown.prevent
                @click="run((chain) => chain.toggleCodeBlock())"
              >
                <Code2 class="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="group">
          <div class="group-items flex-col items-stretch">
            <div class="flex items-center gap-1">
              <button class="small" title="缩小" @click="setZoom(zoom - 10)">
                <ZoomOut class="h-4 w-4" />
              </button>
              <span class="tnum w-10 text-center text-caption">{{ zoom }}%</span>
              <button class="small" title="放大" @click="setZoom(zoom + 10)">
                <ZoomIn class="h-4 w-4" />
              </button>
            </div>
            <div class="flex items-center gap-1">
              <button class="small px-2 text-caption" @click="setZoom(100)">100%</button>
              <button class="small px-2 text-caption" @click="setZoom(125)">125%</button>
              <button class="small px-2 text-caption" @click="setZoom(150)">150%</button>
            </div>
          </div>
        </div>

        <div class="sep" />

        <div class="group">
          <div class="group-items">
            <button
              class="small gap-1 px-2 text-caption"
              :class="{ active: showMarks }"
              title="显示段落标记"
              @mousedown.prevent
              @click="emit('update:showMarks', !showMarks)"
            >
              ¶ 段落标记
            </button>
            <button
              class="small gap-1 px-2 text-caption"
              :class="{ active: showRuler }"
              title="显示标尺"
              @mousedown.prevent
              @click="emit('update:showRuler', !showRuler)"
            >
              标尺
            </button>
            <button
              class="small gap-1 px-2 text-caption"
              title="页面设置"
              @click="emit('pageSetup')"
            >
              页面设置
            </button>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ribbon {
  flex-shrink: 0;
  background: #eeeff1;
  border-bottom: 1px solid #d9d9d9;
  user-select: none;
  color: #232425;
}

.ribbon-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 5px 10px 0;
}

.tab-file {
  border-radius: 4px;
  background: #185abd;
  padding: 6px 16px;
  margin-right: 6px;
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  cursor: pointer;
}

.tab-file:hover {
  background: #124a9e;
}

.file-menu {
  position: absolute;
  top: calc(100% + 2px);
  left: 0;
  z-index: 60;
  min-width: 170px;
  border: 1px solid #d9d9d9;
  border-radius: 6px;
  background: #fff;
  padding: 5px;
  box-shadow: 0 8px 24px rgb(0 0 0 / 18%);
}

.file-menu button {
  display: block;
  width: 100%;
  border-radius: 4px;
  padding: 6px 10px;
  text-align: left;
  font-size: 12.5px;
  color: #232425;
}

.file-menu button:hover {
  background: #f5f5f5;
}

.qa-btn {
  display: flex;
  height: 26px;
  width: 26px;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  color: #323130;
}

.qa-btn:hover {
  background: #e1e1e1;
}

.autosave {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 0 8px 0 4px;
  font-size: 11.5px;
  color: #605e5c;
  cursor: pointer;
}

.autosave .knob {
  position: relative;
  display: inline-block;
  width: 26px;
  height: 14px;
  border-radius: 7px;
  background: #c8c6c4;
  transition: background-color 120ms;
}

.autosave .knob::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #fff;
  transition: transform 120ms;
}

.autosave.on .knob {
  background: #185abd;
}

.autosave.on .knob::after {
  transform: translateX(12px);
}

.ribbon-tab {
  position: relative;
  border-bottom: 2.5px solid transparent;
  border-radius: 4px 4px 0 0;
  padding: 7px 9px 6px;
  font-size: 13px;
  font-weight: 600;
  color: #232425;
  cursor: pointer;
}

.ribbon-tab:hover {
  color: #185abd;
}

.ribbon-tab.active {
  color: #185abd;
  border-bottom-color: #185abd;
}

.mode-btn {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  border: 1px solid #d9d9d9;
  border-radius: 4px;
  background: #fff;
  padding: 0 10px;
  font-size: 12px;
  color: #323130;
  cursor: pointer;
}

.mode-btn:hover:not(:disabled) {
  border-color: #185abd;
  color: #185abd;
}

.mode-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.ribbon-body {
  display: flex;
  align-items: stretch;
  height: 80px;
  margin: 2px 8px 6px;
  border-radius: 8px;
  background: #fff;
  padding: 6px 12px 1px;
  box-shadow:
    0 1px 3px rgb(0 0 0 / 10%),
    0 0 0 1px rgb(0 0 0 / 5%);
  overflow-x: auto;
  overflow-y: hidden;
}

.ribbon-body::-webkit-scrollbar {
  height: 5px;
}

.ribbon-body::-webkit-scrollbar-thumb {
  border-radius: 2.5px;
  background: rgb(0 0 0 / 18%);
}

.group {
  display: flex;
  flex-direction: column;
  justify-content: center;
  flex-shrink: 0;
  padding: 2px 4px;
}

.group-items {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 1;
}

.sep {
  width: 1px;
  flex-shrink: 0;
  margin: 2px 6px;
  background: #e3e6ea;
}

.v-sep {
  width: 1px;
  height: 18px;
  margin: 0 3px;
  background: #e3e6ea;
}

.big {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  border-radius: 4px;
  padding: 3px 7px;
  font-size: 12px;
  color: #232425;
  cursor: pointer;
}

.big:hover {
  background: #f3f3f3;
}

.big-icon {
  display: flex;
  min-height: 28px;
  align-items: center;
  justify-content: center;
  padding: 0 4px;
}

.caret {
  font-size: 8px;
  line-height: 8px;
  color: #605e5c;
  padding: 0 2px;
  cursor: pointer;
}

.caret:hover {
  color: #185abd;
}

.paste-menu {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 60;
  min-width: 140px;
  border: 1px solid #d9d9d9;
  border-radius: 6px;
  background: #fff;
  padding: 5px;
  box-shadow: 0 8px 24px rgb(0 0 0 / 18%);
}

.paste-menu button {
  display: block;
  width: 100%;
  border-radius: 4px;
  padding: 6px 10px;
  text-align: left;
  font-size: 12.5px;
}

.paste-menu button:hover {
  background: #f5f5f5;
}

.small {
  display: inline-flex;
  height: 22px;
  min-width: 22px;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  padding: 0 4px;
  color: #323130;
  cursor: pointer;
}

.small:hover {
  background: #f3f3f3;
}

.small.active {
  background: #eaeaea;
  color: #111;
}

.combo {
  height: 24px;
  border: 1px solid #d9d9d9;
  border-radius: 2px;
  background: #fff;
  padding: 0 4px;
  font-size: 12px;
  color: #232425;
  outline: none;
}

.combo:focus {
  border-color: #185abd;
}

.style-card {
  height: 56px;
  width: 62px;
  border: 1px solid #e3e6ea;
  border-radius: 4px;
  background: #fff;
  padding: 6px 8px;
  text-align: left;
  font-size: 12px;
  color: #232425;
  cursor: pointer;
}

.style-card:hover {
  border-color: #185abd;
}

.style-card.active {
  border-color: #185abd;
  box-shadow: 0 0 0 1px #185abd inset;
}

.style-card.heading {
  font-weight: 600;
}
</style>
