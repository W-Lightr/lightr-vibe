<script setup lang="ts">
// Word 功能区：对齐 WPS / Office 的「高命令区 + 分组标题 + 样式卡」骨架。
// 只暴露真实可用的命令；布局页直接改页面设置（页边距 / 方向 / 纸张），
// 不摆没有实现的假按钮。
import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { useMessage } from 'naive-ui'
import type { Editor } from '@tiptap/core'
import {
  AArrowDown,
  AArrowUp,
  Baseline,
  Bold,
  Brush,
  ChevronDown,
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
  Pilcrow,
  Quote,
  RectangleHorizontal,
  RectangleVertical,
  Redo2,
  Layers,
  Ruler,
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

import { PAPER_PRESETS } from '../../../services/officeDocx'
import type { PageSetup } from '../../../types/office'
import {
  FONT_STACKS,
  detectInstalledFontFamilies,
  discoverSystemFonts,
  fontStackFor,
  sortFontFamilies,
} from '../systemFonts'
import { selectionTypography, sizeOptions } from '../editor/selectionTypography'
import OfficeFileMenu from './OfficeFileMenu.vue'
import RibbonPicker from './RibbonPicker.vue'
import type { PickerOption } from './pickerOption'
import WordSymbols from './WordSymbols.vue'

const props = defineProps<{
  editor: Editor | null
  /** 事务计数：仅用于触发 isActive / getAttributes 重新求值 */
  tick: number
  zoom: number
  exporting: boolean
  autosave: boolean | null
  showMarks: boolean
  showRuler: boolean
  brushActive: boolean
  setup: PageSetup
  /** 是否为本地 docx 打开（可导出 OOXML 保真副本） */
  canOoxmlExport?: boolean
}>()

const emit = defineEmits<{
  home: []
  export: []
  exportOoxml: []
  save: []
  find: []
  import: []
  formatBrush: []
  'update:zoom': [value: number]
  'update:autosave': [value: boolean]
  'update:showMarks': [value: boolean]
  'update:showRuler': [value: boolean]
  'update:setup': [value: PageSetup]
  pageSetup: []
  pageBreak: []
  image: []
}>()

type Tab = 'home' | 'insert' | 'layout' | 'view'

const message = useMessage()
const activeTab = ref<Tab>('home')
const pasteOpen = ref(false)
const symbolsOpen = ref(false)

/** 命令区可横向滚动，浮层会被裁切；统一 Teleport 到 body 并用 fixed 定位。 */
const pasteAnchor = ref({ left: 0, top: 0 })
const tableAnchor = ref({ left: 0, top: 0 })
const symbolsAnchor = ref({ left: 0, top: 0 })

/** 表格网格选择器 */
const tableOpen = ref(false)
const TABLE_GRID = { rows: 8, cols: 10 }
const tableHover = ref({ rows: 3, cols: 3 })

const tabs: { id: Tab; label: string }[] = [
  { id: 'home', label: '开始' },
  { id: 'insert', label: '插入' },
  { id: 'layout', label: '布局' },
  { id: 'view', label: '视图' },
]

function buildFontOptions(families: string[]): PickerOption[] {
  return sortFontFamilies(families).map((family) => ({
    value: family,
    label: family,
    family: fontStackFor(family),
  }))
}

const fontOptions = ref<PickerOption[]>(buildFontOptions(Object.keys(FONT_STACKS)))
let systemFontsRequested = false

const lineHeightOptions: PickerOption[] = [
  { label: '1.0', value: '1' },
  { label: '1.15', value: '1.15' },
  { label: '1.5', value: '1.5' },
  { label: '2.0', value: '2' },
  { label: '2.5', value: '2.5' },
  { label: '3.0', value: '3' },
]

const paperOptions: PickerOption[] = PAPER_PRESETS.map((preset) => ({
  value: preset.label,
  label: preset.label,
  hint: `${Math.round((preset.width / 1440) * 2.54)} × ${Math.round((preset.height / 1440) * 2.54)} cm`,
}))

/** 页边距预设（四边同值，twips） */
const marginPresets = [
  { label: '常规', value: 1440 },
  { label: '窄', value: 720 },
  { label: '宽', value: 2880 },
]

type Chain = ReturnType<Editor['chain']>

const textStyle = computed(() => {
  void props.tick
  return (props.editor?.getAttributes('textStyle') ?? {}) as Record<string, string>
})

const typography = computed(() => {
  void props.tick
  return props.editor && !props.editor.isDestroyed
    ? selectionTypography(props.editor)
    : { font: '', size: '' }
})

const textColor = computed(() => textStyle.value.color ?? '#171717')
const highlightColor = computed(() => textStyle.value.backgroundColor ?? '#fff2cc')

const currentLineHeight = computed(() => {
  void props.tick
  const paragraph = props.editor?.getAttributes('paragraph') ?? {}
  const heading = props.editor?.getAttributes('heading') ?? {}
  return String(paragraph.lineHeight ?? heading.lineHeight ?? '')
})

/** 页面设置：当前纸张 / 页边距用于布局页的激活态 */
const portraitWidth = computed(() => Math.min(props.setup.widthTwips, props.setup.heightTwips))
const portraitHeight = computed(() => Math.max(props.setup.widthTwips, props.setup.heightTwips))

const currentPaper = computed(() => {
  const match = PAPER_PRESETS.find(
    (preset) =>
      Math.abs(preset.width - portraitWidth.value) < 60 &&
      Math.abs(preset.height - portraitHeight.value) < 60,
  )
  return match?.label ?? ''
})

const currentMargin = computed(() => {
  const values = [
    props.setup.marginTop,
    props.setup.marginRight,
    props.setup.marginBottom,
    props.setup.marginLeft,
  ]
  const match = marginPresets.find((preset) =>
    values.every((value) => Math.abs(value - preset.value) < 10),
  )
  return match?.label ?? ''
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

function blockTypeAtCursor(): 'heading' | 'paragraph' | null {
  const current = props.editor
  if (!current) return null
  const name = current.state.selection.$from.parent.type.name
  return name === 'heading' || name === 'paragraph' ? name : null
}

/** 无选区时把字体写到整块（块级字体），有选区时按原来的 run mark 处理。 */
function applyToSameStyle(): void {
  const current = props.editor
  if (!current || current.isDestroyed) return
  const node = current.state.selection.$from.parent
  const type = node.type.name
  if (type !== 'heading' && type !== 'paragraph') return
  const styleId = (node.attrs as Record<string, unknown>).styleId
  if (typeof styleId !== 'string' || !styleId) {
    message.info('当前段落没有 docx 样式信息（仅导入的 Word 文档支持）')
    return
  }
  const font = typography.value.font && typography.value.font !== '混合' ? typography.value.font : ''
  const size = typography.value.size && typography.value.size !== '混合' ? typography.value.size : ''
  if (!font && !size) return
  const family = font ? fontStackFor(font) : ''
  const fontSize = size ? `${size}pt` : ''
  const mark = current.schema.marks.textStyle?.create({
    ...(family ? { fontFamily: family } : {}),
    ...(fontSize ? { fontSize } : {}),
  })
  const { tr } = current.state
  let count = 0
  current.state.doc.descendants((child, pos) => {
    if (child.type.name !== type) return
    if ((child.attrs as Record<string, unknown>).styleId !== styleId) return
    tr.setNodeMarkup(pos, undefined, {
      ...child.attrs,
      ...(family ? { fontFamily: family } : {}),
      ...(fontSize ? { fontSize } : {}),
    })
    if (mark) tr.addMark(pos + 1, pos + child.nodeSize - 1, mark)
    count += 1
  })
  if (!count) {
    message.info('没有找到同一样式的段落')
    return
  }
  current.view.dispatch(tr)
  message.success(`已应用到 ${count} 个「${styleId}」段落`)
}

function applyFontName(name: string): void {
  if (!name) {
    run((chain) => chain.unsetFontFamily())
    return
  }
  const current = props.editor
  const block = blockTypeAtCursor()
  if (current && current.state.selection.empty && block) {
    const family = fontStackFor(name)
    current
      .chain()
      .focus()
      .updateAttributes(block, { fontFamily: family })
      .setFontFamily(family)
      .run()
    return
  }
  run((chain) => chain.setFontFamily(fontStackFor(name)))
}

function applyFontSize(value: string): void {
  const size = Number.parseFloat(value)
  if (!Number.isFinite(size) || size <= 0) {
    run((chain) => chain.unsetFontSize())
    return
  }
  const current = props.editor
  const block = blockTypeAtCursor()
  if (current && current.state.selection.empty && block) {
    current
      .chain()
      .focus()
      .updateAttributes(block, { fontSize: `${size}pt` })
      .setFontSize(`${size}pt`)
      .run()
    return
  }
  run((chain) => chain.setFontSize(`${size}pt`))
}

function stepFontSize(delta: number): void {
  const base = Number(typography.value.size) || 11
  const next = Math.min(72, Math.max(5, Math.round((base + delta) * 2) / 2))
  run((chain) => chain.setFontSize(`${next}pt`))
}

function setTextColor(event: Event): void {
  run((chain) => chain.setColor((event.target as HTMLInputElement).value))
}

function setHighlight(event: Event): void {
  run((chain) => chain.setBackgroundColor((event.target as HTMLInputElement).value))
}

function applyLineHeight(value: string): void {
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

function insertTable(): void {
  const rows = tableHover.value.rows
  const cols = tableHover.value.cols
  run((chain) => chain.insertTable({ rows, cols, withHeaderRow: true }))
  tableOpen.value = false
}

function openTablePicker(event: MouseEvent): void {
  setAnchorFrom(event, '.big-split', tableAnchor)
  tableHover.value = { rows: 3, cols: 3 }
  tableOpen.value = !tableOpen.value
}

function togglePasteMenu(event: MouseEvent): void {
  setAnchorFrom(event, '.big-split', pasteAnchor)
  pasteOpen.value = !pasteOpen.value
}

function toggleSymbols(event: MouseEvent): void {
  setAnchorFrom(event, '[data-popover-trigger]', symbolsAnchor)
  symbolsOpen.value = !symbolsOpen.value
}

/** 浮层锚点取按钮容器左下角，避免 caret 自身的窄小 rect 让菜单跑偏 */
function setAnchorFrom(
  event: MouseEvent,
  selector: string,
  target: Ref<{ left: number; top: number }>,
): void {
  const source = event.currentTarget as HTMLElement | null
  const anchor = (source?.closest(selector) as HTMLElement | null) ?? source
  if (!anchor) return
  const rect = anchor.getBoundingClientRect()
  target.value = { left: Math.round(rect.left), top: Math.round(rect.bottom + 5) }
}

/** 布局：页边距预设，四个方向同值 */
function applyMargin(value: number): void {
  emit('update:setup', {
    ...props.setup,
    marginTop: value,
    marginRight: value,
    marginBottom: value,
    marginLeft: value,
  })
}

/** 布局：纵横向切换，交换纸张宽高 */
function setOrientation(next: PageSetup['orientation']): void {
  if (props.setup.orientation === next) return
  emit('update:setup', {
    ...props.setup,
    widthTwips: props.setup.heightTwips,
    heightTwips: props.setup.widthTwips,
    orientation: next,
  })
}

/** 布局：纸张大小，保持当前方向 */
function setPaper(label: string): void {
  const preset = PAPER_PRESETS.find((item) => item.label === label)
  if (!preset) return
  const landscape = props.setup.orientation === 'landscape'
  emit('update:setup', {
    ...props.setup,
    widthTwips: landscape ? preset.height : preset.width,
    heightTwips: landscape ? preset.width : preset.height,
  })
}

function closeMenus(): void {
  pasteOpen.value = false
  tableOpen.value = false
  symbolsOpen.value = false
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null
  if (!target) return
  if (symbolsOpen.value && !target.closest('.symbol-popover') && !target.closest('.symbol-trigger')) {
    symbolsOpen.value = false
  }
  if (target.closest('.popover') || target.closest('.floating-anchor') || target.closest('[data-popover-trigger]')) {
    return
  }
  closeMenus()
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  closeMenus()
  symbolsOpen.value = false
}

/** 首次打开字体下拉时再枚举桌面端完整字体（Rust GDI，无授权弹窗） */
async function ensureSystemFonts(): Promise<void> {
  if (systemFontsRequested) return
  systemFontsRequested = true
  const families = await discoverSystemFonts(true)
  fontOptions.value = buildFontOptions(families)
}

onMounted(() => {
  // 先同步探测常见系统字体（浏览器 dev 也生效），完整列表在首次打开下拉时再取
  fontOptions.value = buildFontOptions([
    ...Object.keys(FONT_STACKS),
    ...detectInstalledFontFamilies(),
  ])
  document.addEventListener('pointerdown', onDocumentPointerDown)
  window.addEventListener('keydown', onWindowKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('keydown', onWindowKeydown)
})
</script>

<template>
  <div class="ribbon">
    <!-- 标签行：文件 / 快速访问 / 自动保存 / 标签页 / 右侧动作 -->
    <div class="ribbon-tabs">
      <OfficeFileMenu kind="doc" :exporting="exporting" :can-ooxml-export="canOoxmlExport"
        @home="emit('home')" @import="emit('import')" @save="emit('save')" @export="emit('export')"
        @export-ooxml="emit('exportOoxml')" />

      <div class="qa-group">
        <button class="qa-btn" :title="autosave === null ? '另存为 (Ctrl+S)' : '保存草稿 (Ctrl+S)'" @mousedown.prevent @click="emit('save')">
          <Save class="h-4 w-4" />
        </button>
        <button class="qa-btn" title="撤销 (Ctrl+Z)" @mousedown.prevent @click="run((chain) => chain.undo())">
          <Undo2 class="h-4 w-4" />
        </button>
        <button class="qa-btn" title="重做 (Ctrl+Y)" @mousedown.prevent @click="run((chain) => chain.redo())">
          <Redo2 class="h-4 w-4" />
        </button>
      </div>

      <label v-if="autosave !== null" class="autosave" :class="{ on: autosave }" title="自动保存草稿">
        <span class="knob" />
        <span>自动保存</span>
        <input
          type="checkbox"
          class="sr-only"
          :checked="autosave"
          @change="emit('update:autosave', ($event.target as HTMLInputElement).checked)"
        />
      </label>

      <div class="tabs">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          class="ribbon-tab"
          :class="{ active: activeTab === tab.id }"
          @click="activeTab = tab.id; closeMenus()"
        >
          {{ tab.label }}
        </button>
      </div>

    </div>

    <!-- 命令区：白色面板 + 纵向分组线 + 分组标题 -->
    <div class="ribbon-body">
      <template v-if="activeTab === 'home'">
        <!-- 剪贴板 -->
        <div class="group">
          <div class="group-items">
            <div class="relative big-split">
              <button class="big" title="粘贴 (Ctrl+V)" @mousedown.prevent @click="pasteClipboard('auto')">
                <span class="big-icon"><ClipboardPaste class="h-7 w-7" /></span>
                <span class="big-label">
                  粘贴
                  <span
                    class="inline-caret"
                    data-popover-trigger
                    title="粘贴选项"
                    @mousedown.prevent
                    @click.stop="togglePasteMenu"
                  >
                    <ChevronDown class="h-3 w-3" />
                  </span>
                </span>
              </button>
              <Teleport to="body">
                <div
                  v-if="pasteOpen"
                  class="popover floating paste-menu"
                  :style="{ left: `${pasteAnchor.left}px`, top: `${pasteAnchor.top}px` }"
                  @click.stop
                >
                  <button @click="pasteClipboard('auto')">保留源格式</button>
                  <button @click="pasteClipboard('text')">只保留文本</button>
                </div>
              </Teleport>
            </div>
            <div class="mini-stack">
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
          <span class="group-label">剪贴板</span>
        </div>

        <div class="sep" />

        <!-- 字体 -->
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <RibbonPicker
                :model-value="typography.font"
                :options="fontOptions"
                placeholder="字体"
                title="字体"
                :width="148"
                :panel-width="232"
                searchable
                preview-font
                @open="ensureSystemFonts"
                @update:model-value="applyFontName"
              />
              <RibbonPicker
                :model-value="typography.size"
                :options="sizeOptions"
                placeholder="字号"
                title="字号"
                :width="72"
                :panel-width="142"
                @update:model-value="applyFontSize"
              />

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
              <button
                class="small"
                title="把当前字体/字号应用到所有同一样式的段落（如全部二级标题）"
                @mousedown.prevent
                @click="applyToSameStyle"
              >
                <Layers class="h-4 w-4" />
              </button>
            </div>
            <div class="row">
              <button
                class="small"
                :class="{ active: active('bold') }"
                title="加粗 (Ctrl+B)"
                @mousedown.prevent
                @click="run((chain) => chain.toggleBold())"
              >
                <Bold class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active('italic') }"
                title="斜体 (Ctrl+I)"
                @mousedown.prevent
                @click="run((chain) => chain.toggleItalic())"
              >
                <Italic class="h-4 w-4" />
              </button>
              <button
                class="small"
                :class="{ active: active('underline') }"
                title="下划线 (Ctrl+U)"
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
              <label class="small color-btn" title="文字颜色">
                <Baseline class="h-4 w-4" />
                <span class="color-bar" :style="{ backgroundColor: textColor }" />
                <input type="color" class="sr-only" :value="textColor" @input="setTextColor" />
              </label>
              <label class="small color-btn" title="高亮颜色">
                <Highlighter class="h-4 w-4" />
                <span class="color-bar" :style="{ backgroundColor: highlightColor }" />
                <input type="color" class="sr-only" :value="highlightColor" @input="setHighlight" />
              </label>
            </div>
          </div>
          <span class="group-label">字体</span>
        </div>

        <div class="sep" />

        <!-- 段落 -->
        <div class="group">
          <div class="group-items stack">
            <div class="row">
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
              <button class="small" title="减少缩进" @mousedown.prevent @click="run((chain) => chain.outdent())">
                <ListIndentDecrease class="h-4 w-4" />
              </button>
              <button class="small" title="增加缩进" @mousedown.prevent @click="run((chain) => chain.indent())">
                <ListIndentIncrease class="h-4 w-4" />
              </button>
              <span class="v-sep" />
              <RibbonPicker
                :model-value="currentLineHeight"
                :options="lineHeightOptions"
                placeholder="行距"
                title="行距"
                :width="78"
                :panel-width="150"
                @update:model-value="applyLineHeight"
              />
            </div>
            <div class="row">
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
              <span class="v-sep" />
              <button
                class="small"
                :class="{ active: showMarks }"
                title="显示 / 隐藏段落标记"
                @mousedown.prevent
                @click="emit('update:showMarks', !showMarks)"
              >
                <Pilcrow class="h-4 w-4" />
              </button>
            </div>
          </div>
          <span class="group-label">段落</span>
        </div>

        <div class="sep" />

        <!-- 样式 -->
        <div class="group">
          <div class="group-items">
            <button
              class="style-card"
              :class="{ active: active('paragraph') }"
              title="正文样式"
              @mousedown.prevent
              @click="run((chain) => chain.setParagraph())"
            >
              正文
            </button>
            <button
              class="style-card h1"
              :class="{ active: active('heading', { level: 1 }) }"
              title="标题 1"
              @mousedown.prevent
              @click="run((chain) => chain.toggleHeading({ level: 1 }))"
            >
              标题 1
            </button>
            <button
              class="style-card h2"
              :class="{ active: active('heading', { level: 2 }) }"
              title="标题 2"
              @mousedown.prevent
              @click="run((chain) => chain.toggleHeading({ level: 2 }))"
            >
              标题 2
            </button>
            <button
              class="style-card h3"
              :class="{ active: active('heading', { level: 3 }) }"
              title="标题 3"
              @mousedown.prevent
              @click="run((chain) => chain.toggleHeading({ level: 3 }))"
            >
              标题 3
            </button>
          </div>
          <span class="group-label">样式</span>
        </div>

        <div class="sep" />

        <!-- 编辑 -->
        <div class="group">
          <div class="group-items">
            <button class="big" title="查找和替换 (Ctrl+F)" @mousedown.prevent @click="emit('find')">
              <span class="big-icon"><Search class="h-6 w-6" /></span>
              <span class="big-label">查找替换</span>
            </button>
          </div>
          <span class="group-label">编辑</span>
        </div>
      </template>

      <template v-else-if="activeTab === 'insert'">
        <!-- 表格 -->
        <div class="group">
          <div class="group-items">
            <div class="relative big-split">
              <button class="big" data-popover-trigger title="插入表格" @mousedown.prevent @click="openTablePicker">
                <span class="big-icon"><Table2 class="h-7 w-7" /></span>
                <span class="big-label">表格</span>
              </button>
              <Teleport to="body">
                <div
                  v-if="tableOpen"
                  class="popover floating table-popover"
                  :style="{ left: `${tableAnchor.left}px`, top: `${tableAnchor.top}px` }"
                  @click.stop
                >
                  <p class="table-hint">{{ tableHover.rows }} × {{ tableHover.cols }} 表格</p>
                  <div class="table-grid">
                    <div v-for="r in TABLE_GRID.rows" :key="r" class="table-row">
                      <span
                        v-for="c in TABLE_GRID.cols"
                        :key="c"
                        class="table-cell"
                        :class="{ on: r <= tableHover.rows && c <= tableHover.cols }"
                        @mouseenter="tableHover = { rows: r, cols: c }"
                        @click="insertTable"
                      />
                    </div>
                  </div>
                </div>
              </Teleport>
            </div>
          </div>
          <span class="group-label">表格</span>
        </div>

        <div class="sep" />

        <!-- 插图 -->
        <div class="group">
          <div class="group-items">
            <button class="big" title="插入图片" @click="emit('image')">
              <span class="big-icon"><ImageIcon class="h-7 w-7" /></span>
              <span class="big-label">图片</span>
            </button>
            <button class="big" title="插入链接" @mousedown.prevent @click="insertLink">
              <span class="big-icon"><Link2 class="h-6 w-6" /></span>
              <span class="big-label">链接</span>
            </button>
          </div>
          <span class="group-label">插图</span>
        </div>

        <div class="sep" />

        <!-- 文本 -->
        <div class="group relative">
          <div class="group-items stack">
            <div class="row">
              <button class="chip" title="插入分页符" @click="emit('pageBreak')">分页符</button>
              <button class="chip symbol-trigger" data-popover-trigger title="插入符号" @click="toggleSymbols">Ω 符号</button>
            </div>
            <div class="row">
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
              <button class="chip" title="插入当前日期" @click="run((chain) => chain.insertContent(new Date().toLocaleDateString('zh-CN')))">
                日期
              </button>
            </div>
          </div>
          <span class="group-label">文本</span>
          <Teleport to="body">
            <div
              v-if="symbolsOpen"
              class="floating-anchor"
              :style="{ left: `${symbolsAnchor.left}px`, top: `${symbolsAnchor.top}px` }"
            >
              <WordSymbols :editor="editor" @close="symbolsOpen = false" />
            </div>
          </Teleport>
        </div>
      </template>

      <template v-else-if="activeTab === 'layout'">
        <!-- 页边距 -->
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <button
                v-for="preset in marginPresets"
                :key="preset.label"
                class="chip wide"
                :class="{ active: currentMargin === preset.label }"
                :title="`页边距：${preset.label}（${(preset.value / 1440).toFixed(2)} 英寸）`"
                @click="applyMargin(preset.value)"
              >
                {{ preset.label }}
              </button>
            </div>
            <button class="chip full" title="自定义页边距与纸张" @click="emit('pageSetup')">
              自定义页边距…
            </button>
          </div>
          <span class="group-label">页边距</span>
        </div>

        <div class="sep" />

        <!-- 纸张方向 -->
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <button
                class="chip wide vertical"
                :class="{ active: setup.orientation === 'portrait' }"
                title="纵向"
                @click="setOrientation('portrait')"
              >
                <RectangleVertical class="h-3.5 w-3.5" />
                纵向
              </button>
              <button
                class="chip wide vertical"
                :class="{ active: setup.orientation === 'landscape' }"
                title="横向"
                @click="setOrientation('landscape')"
              >
                <RectangleHorizontal class="h-3.5 w-3.5" />
                横向
              </button>
            </div>
          </div>
          <span class="group-label">纸张方向</span>
        </div>

        <div class="sep" />

        <!-- 纸张大小 -->
        <div class="group">
          <div class="group-items">
            <RibbonPicker
              :model-value="currentPaper"
              :options="paperOptions"
              placeholder="纸张大小"
              title="纸张大小"
              :width="112"
              :panel-width="180"
              @update:model-value="setPaper"
            />
          </div>
          <span class="group-label">纸张大小</span>
        </div>

        <div class="sep" />

        <!-- 页面 -->
        <div class="group">
          <div class="group-items">
            <button class="big" title="页面设置" @click="emit('pageSetup')">
              <span class="big-icon"><Ruler class="h-6 w-6" /></span>
              <span class="big-label">页面设置</span>
            </button>
            <button class="big" title="插入分页符" @click="emit('pageBreak')">
              <span class="big-icon"><FileDown class="h-6 w-6 rotate-90" /></span>
              <span class="big-label">分页符</span>
            </button>
          </div>
          <span class="group-label">页面</span>
        </div>
      </template>

      <template v-else>
        <!-- 缩放 -->
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <button class="small" title="缩小" @click="setZoom(zoom - 10)">
                <ZoomOut class="h-4 w-4" />
              </button>
              <span class="tnum zoom-value">{{ zoom }}%</span>
              <button class="small" title="放大" @click="setZoom(zoom + 10)">
                <ZoomIn class="h-4 w-4" />
              </button>
            </div>
            <div class="row">
              <button class="chip" @click="setZoom(100)">100%</button>
              <button class="chip" @click="setZoom(125)">125%</button>
              <button class="chip" @click="setZoom(150)">150%</button>
            </div>
          </div>
          <span class="group-label">缩放</span>
        </div>

        <div class="sep" />

        <!-- 显示 -->
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <button
                class="chip wide vertical"
                :class="{ active: showRuler }"
                title="显示 / 隐藏标尺"
                @click="emit('update:showRuler', !showRuler)"
              >
                <Ruler class="h-3.5 w-3.5" />
                标尺
              </button>
              <button
                class="chip wide vertical"
                :class="{ active: showMarks }"
                title="显示 / 隐藏段落标记"
                @click="emit('update:showMarks', !showMarks)"
              >
                <Pilcrow class="h-3.5 w-3.5" />
                段落标记
              </button>
            </div>
          </div>
          <span class="group-label">显示</span>
        </div>

        <div class="sep" />

        <!-- 页面 -->
        <div class="group">
          <div class="group-items">
            <button class="big" title="页面设置" @click="emit('pageSetup')">
              <span class="big-icon"><Ruler class="h-6 w-6" /></span>
              <span class="big-label">页面设置</span>
            </button>
          </div>
          <span class="group-label">页面</span>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ribbon {
  flex-shrink: 0;
  background: light-dark(#f0f1f3, var(--color-surface-panel));
  border-bottom: 1px solid light-dark(#d8dade, var(--color-line-strong));
  user-select: none;
  color: light-dark(#232528, var(--color-neutral-800));
}

.ribbon svg {
  stroke-width: 1.7;
}

/* ---------- 标签行 ---------- */

.ribbon-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 36px;
  padding: 0 10px;
}

.qa-group {
  display: flex;
  align-items: center;
  gap: 1px;
}

.qa-btn {
  display: flex;
  height: 26px;
  width: 26px;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  color: light-dark(#3a3d42, var(--color-neutral-800));
  cursor: pointer;
}

.qa-btn:hover {
  background: light-dark(#e2e4e8, var(--color-surface-hover));
}

.autosave {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 0 10px 0 6px;
  font-size: 11.5px;
  color: light-dark(#605e5c, var(--color-neutral-600));
  cursor: pointer;
}

.autosave .knob {
  position: relative;
  display: inline-block;
  width: 26px;
  height: 14px;
  border-radius: 7px;
  background: light-dark(#c8c6c4, var(--color-line-strong));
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
  background: light-dark(#fff, var(--color-surface-raised));
  transition: transform 120ms;
}

.autosave.on .knob {
  background: #185abd;
}

.autosave.on .knob::after {
  transform: translateX(12px);
}

.tabs {
  display: flex;
  height: 100%;
  align-items: stretch;
  margin-left: 4px;
}

.ribbon-tab {
  position: relative;
  border-bottom: 2px solid transparent;
  padding: 0 11px;
  font-size: 13px;
  font-weight: 500;
  color: light-dark(#3a3d42, var(--color-neutral-800));
  white-space: nowrap;
  cursor: pointer;
}

.ribbon-tab:hover {
  color: light-dark(#185abd, var(--color-blue-300));
}

.ribbon-tab.active {
  color: light-dark(#185abd, var(--color-blue-300));
  font-weight: 600;
  border-bottom-color: light-dark(#185abd, var(--color-blue-300));
}


/* ---------- 命令区 ---------- */

.ribbon-body {
  display: flex;
  align-items: stretch;
  height: 106px;
  margin: 0;
  border-top: 1px solid light-dark(#e0e2e6, var(--color-line));
  border-bottom: 1px solid light-dark(#e0e2e6, var(--color-line));
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 1px 6px 0;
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
  flex-shrink: 0;
  padding: 2px 5px 0;
}

.group-items {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 3px;
  min-height: 0;
}

.group-items.stack {
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 5px;
}

.group-label {
  display: block;
  height: 16px;
  line-height: 16px;
  text-align: center;
  font-size: 10.5px;
  color: light-dark(#8b9099, var(--color-neutral-400));
  letter-spacing: 0.2px;
  white-space: nowrap;
}

.row {
  display: flex;
  align-items: center;
  gap: 2px;
}

.sep {
  width: 1px;
  flex-shrink: 0;
  margin: 7px 7px 20px;
  background: light-dark(#e6e8eb, var(--color-surface-active));
}

.v-sep {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: light-dark(#e6e8eb, var(--color-surface-active));
}

/* ---------- 按钮 ---------- */

.big {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 58px;
  height: 82px;
  border-radius: 4px;
  font-size: 11.5px;
  color: light-dark(#232528, var(--color-neutral-800));
  cursor: pointer;
}

.big:hover {
  background: light-dark(#eef0f3, var(--color-surface-hover));
}

.big-icon {
  display: flex;
  height: 32px;
  align-items: center;
  justify-content: center;
}

.big-label {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  line-height: 1.2;
  white-space: nowrap;
}

.inline-caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 14px;
  width: 14px;
  border-radius: 3px;
  color: light-dark(#6b6f76, var(--color-neutral-600));
  cursor: pointer;
}

.inline-caret:hover {
  background: light-dark(#e3e5e8, var(--color-surface-active));
  color: light-dark(#185abd, var(--color-blue-300));
}

.big-split {
  display: inline-flex;
}

.mini-stack {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.small {
  display: inline-flex;
  height: 26px;
  min-width: 26px;
  align-items: center;
  justify-content: center;
  border-radius: 3px;
  padding: 0 4px;
  color: light-dark(#323438, var(--color-neutral-800));
  cursor: pointer;
}

.small:hover {
  background: light-dark(#eef0f3, var(--color-surface-hover));
}

.small.active {
  background: light-dark(#dce8f9, var(--color-blue-950));
  color: light-dark(#185abd, var(--color-blue-300));
  box-shadow: inset 0 0 0 1px rgb(24 90 189 / 22%);
}

.color-btn {
  position: relative;
  overflow: hidden;
}

.color-bar {
  position: absolute;
  right: 4px;
  bottom: 3px;
  left: 4px;
  height: 3px;
  border-radius: 2px;
}

.chip {
  display: inline-flex;
  height: 26px;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border: 1px solid light-dark(#dcdfe3, var(--color-line-strong));
  border-radius: 3px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 0 9px;
  font-size: 11.5px;
  color: light-dark(#323438, var(--color-neutral-800));
  white-space: nowrap;
  cursor: pointer;
}

.chip:hover {
  border-color: light-dark(#185abd, var(--color-blue-300));
  color: light-dark(#185abd, var(--color-blue-300));
}

.chip.active {
  border-color: light-dark(#185abd, var(--color-blue-300));
  background: light-dark(#e8f0fe, var(--color-blue-950));
  color: light-dark(#185abd, var(--color-blue-300));
}

.chip.wide {
  min-width: 54px;
}

.chip.full {
  align-self: stretch;
}

.chip.vertical {
  flex-direction: column;
  height: 40px;
  gap: 1px;
  padding: 0 8px;
}

/* ---------- 下拉框 ---------- */

.zoom-value {
  min-width: 44px;
  text-align: center;
  font-size: 12px;
  color: light-dark(#323438, var(--color-neutral-800));
}

/* ---------- 样式卡 ---------- */

.style-card {
  display: flex;
  height: 72px;
  width: 64px;
  align-items: flex-start;
  justify-content: flex-start;
  border: 1px solid light-dark(#dcdfe3, var(--color-line-strong));
  border-radius: 4px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 7px;
  text-align: left;
  font-size: 12px;
  color: light-dark(#232528, var(--color-neutral-800));
  cursor: pointer;
}

.style-card:hover {
  border-color: light-dark(#185abd, var(--color-blue-300));
  background: light-dark(#f7faff, var(--color-surface-hover));
}

.style-card.active {
  border-color: light-dark(#185abd, var(--color-blue-300));
  background: light-dark(#eef4fd, var(--color-blue-950));
  color: light-dark(#185abd, var(--color-blue-300));
  box-shadow: inset 0 0 0 1px light-dark(#185abd, var(--color-blue-300));
}

.style-card.h1 {
  font-size: 16px;
  font-weight: 600;
}

.style-card.h2 {
  font-size: 14px;
  font-weight: 600;
}

.style-card.h3 {
  font-size: 13px;
  font-weight: 600;
}

/* ---------- 浮层 ---------- */

.popover {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 70;
  border: 1px solid light-dark(#d8dade, var(--color-line-strong));
  border-radius: 8px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 5px;
  box-shadow: 0 10px 30px rgb(0 0 0 / 16%);
}

.popover.floating {
  position: fixed;
  z-index: 90;
}

.floating-anchor {
  position: fixed;
  z-index: 90;
  width: 0;
  height: 0;
}

.paste-menu button {
  display: block;
  width: 100%;
  border-radius: 4px;
  padding: 7px 10px;
  text-align: left;
  font-size: 12.5px;
  color: light-dark(#232528, var(--color-neutral-800));
  cursor: pointer;
}

.paste-menu button:hover {
  background: light-dark(#f2f4f7, var(--color-surface-hover));
}

.paste-menu {
  top: calc(100% - 6px);
  min-width: 132px;
}

.table-popover {
  padding: 8px 10px 10px;
}

.table-hint {
  margin: 0 0 6px;
  font-size: 11.5px;
  color: light-dark(#185abd, var(--color-blue-300));
}

.table-grid {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.table-row {
  display: flex;
  gap: 2px;
}

.table-cell {
  width: 15px;
  height: 15px;
  border: 1px solid light-dark(#d7dade, var(--color-line-strong));
  border-radius: 2px;
  background: light-dark(#fff, var(--color-surface-raised));
  cursor: pointer;
}

.table-cell.on {
  border-color: light-dark(#8fb4e6, var(--color-blue-300));
  background: light-dark(#cfe0f6, var(--color-blue-950));
}
</style>
