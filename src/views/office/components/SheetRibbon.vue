<script setup lang="ts">
// 表格功能区：仿 WPS / GenOffice 的 xlsx 界面骨架。
// 所有按钮都映射到真实的 Univer Facade 操作；AI 相关按钮把任务交给左侧 Agent。
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { BorderType } from '@univerjs/presets'
import type { FRange, FWorkbook, FWorksheet } from '@univerjs/preset-sheets-core'
import {
  AArrowDown,
  AArrowUp,
  AlignCenterVertical,
  AlignEndVertical,
  AlignStartVertical,
  ArrowUpDown,
  Baseline,
  Bold,
  ChartNoAxesCombined,
  ChevronDown,
  ClipboardList,
  ClipboardPaste,
  Copy,
  DecimalsArrowLeft,
  DecimalsArrowRight,
  DollarSign,
  Eraser,
  FileDown,
  Grid2x2,
  Italic,
  Merge,
  PaintBucket,
  Percent,
  Rows3,
  Scissors,
  Search,
  ShieldCheck,
  Sigma,
  Sparkles,
  SplitSquareHorizontal,
  Strikethrough,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  Trash2,
  Underline,
  WrapText,
} from 'lucide-vue-next'

import { FONT_STACKS, detectInstalledFontFamilies, discoverSystemFonts, fontStackFor, sortFontFamilies } from '../systemFonts'
import RibbonPicker from './RibbonPicker.vue'
import type { PickerOption } from './pickerOption'

interface SheetApi {
  getActiveWorkbook(): FWorkbook | null
}

const props = defineProps<{
  api: SheetApi | null
  /** 选区/命令计数：触发 active state 重新求值 */
  tick: number
  exporting: boolean
}>()

const emit = defineEmits<{
  export: []
  'ai-request': [instruction: string]
  'open-ai': []
}>()

type Tab = 'home' | 'insert' | 'formula' | 'data' | 'view'

const toast = useMessage()
const activeTab = ref<Tab>('home')
const borderOpen = ref(false)
const cellsOpen = ref(false)
const clearOpen = ref(false)
const sortOpen = ref(false)
const findOpen = ref(false)
const findText = ref('')
const findInputRef = ref<HTMLInputElement | null>(null)

const tabs: { id: Tab; label: string }[] = [
  { id: 'home', label: '开始' },
  { id: 'insert', label: '插入' },
  { id: 'formula', label: '公式' },
  { id: 'data', label: '数据' },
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

const sizeOptions: PickerOption[] = [9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48].map(
  (size) => ({ value: String(size), label: String(size) }),
)

const numberFormatOptions: PickerOption[] = [
  { value: '', label: '常规' },
  { value: '"¥"#,##0.00', label: '货币' },
  { value: '0.00%', label: '百分比' },
  { value: '#,##0.00', label: '数值' },
  { value: 'yyyy-mm-dd', label: '日期' },
]

async function ensureSystemFonts(): Promise<void> {
  if (systemFontsRequested) return
  systemFontsRequested = true
  const families = await discoverSystemFonts(true)
  fontOptions.value = buildFontOptions(families)
}

const worksheet = computed(() => {
  void props.tick
  return props.api?.getActiveWorkbook()?.getActiveSheet() ?? null
})

const activeRange = computed(() => {
  void props.tick
  return props.api?.getActiveWorkbook()?.getActiveRange() ?? null
})

const styleData = computed(() => {
  void props.tick
  return activeRange.value?.getCellStyleData() ?? null
})

const fontFamily = computed(() => activeRange.value?.getFontFamily() || 'Arial')
const fontSize = computed(() => String(activeRange.value?.getFontSize() ?? 11))
const bold = computed(() => styleData.value?.bl === 1)
const italic = computed(() => styleData.value?.it === 1)
const underline = computed(() => styleData.value?.ul?.s === 1)
const strike = computed(() => styleData.value?.st?.s === 1)
const wrap = computed(() => activeRange.value?.getWrap() ?? false)
const merged = computed(() => {
  const range = activeRange.value
  return range ? range.isMerged() || range.isPartOfMerge() : false
})

const hAlign = computed(() => {
  const value = activeRange.value?.getHorizontalAlignment()
  return value === 'normal' ? 'right' : value || 'left'
})
const vAlign = computed(() => activeRange.value?.getVerticalAlignment() || 'bottom')
const textColor = computed(() => normalizeColor(styleData.value?.cl?.rgb) ?? '#000000')
const fillColor = computed(() => normalizeColor(styleData.value?.bg?.rgb) ?? '#ffffff')
const numberFormat = computed(() => activeRange.value?.getNumberFormat() ?? '')
const hasBorder = computed(() => Boolean(styleData.value?.bd))

function normalizeColor(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  if (value.startsWith('#')) return value
  const match = value.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i)
  if (match) {
    return `#${[match[1], match[2], match[3]]
      .map((part) => Number(part).toString(16).padStart(2, '0'))
      .join('')}`
  }
  return value
}

function withRange(fn: (range: FRange) => void): void {
  const range = activeRange.value
  if (!range) return
  fn(range)
}

function withSheet(fn: (sheet: FWorksheet) => void): void {
  const sheet = worksheet.value
  if (!sheet) return
  fn(sheet)
}

function toggleBold(): void {
  withRange((range) => range.setFontWeight(bold.value ? null : 'bold'))
}

function toggleItalic(): void {
  withRange((range) => range.setFontStyle(italic.value ? null : 'italic'))
}

function toggleUnderline(): void {
  const keepStrike = strike.value
  withRange((range) => {
    range.setFontLine(null)
    if (!underline.value) range.setFontLine('underline')
    if (keepStrike) range.setFontLine('line-through')
  })
}

function toggleStrike(): void {
  const keepUnderline = underline.value
  withRange((range) => {
    range.setFontLine(null)
    if (!strike.value) range.setFontLine('line-through')
    if (keepUnderline) range.setFontLine('underline')
  })
}

function setFont(family: string): void {
  if (!family) return
  withRange((range) => range.setFontFamily(family))
}

function setFontSize(size: string): void {
  const value = Number.parseFloat(size)
  if (!Number.isFinite(value) || value <= 0) return
  withRange((range) => range.setFontSize(value))
}

function stepFontSize(delta: number): void {
  const base = Number.parseFloat(fontSize.value) || 11
  const next = Math.min(72, Math.max(8, base + delta))
  withRange((range) => range.setFontSize(next))
}

function setTextColor(event: Event): void {
  const color = (event.target as HTMLInputElement).value
  withRange((range) => range.setFontColor(color))
}

function setFillColor(event: Event): void {
  const color = (event.target as HTMLInputElement).value
  withRange((range) => range.setBackgroundColor(color))
}

function setHorizontal(align: 'left' | 'center' | 'right'): void {
  withRange((range) => range.setHorizontalAlignment(align === 'right' ? 'normal' : align))
}

function setVertical(align: 'top' | 'middle' | 'bottom'): void {
  withRange((range) => range.setVerticalAlignment(align))
}

function toggleWrap(): void {
  withRange((range) => range.setWrap(!wrap.value))
}

function toggleMerge(): void {
  withRange((range) => {
    if (range.isMerged() || range.isPartOfMerge()) range.breakApart()
    else range.merge()
  })
}

function applyBorder(type: 'all' | 'outside' | 'none'): void {
  borderOpen.value = false
  withRange((range) => {
    if (type === 'none') range.setBorder(BorderType.NONE, 0)
    else if (type === 'all') range.setBorder(BorderType.ALL, 1, '#b8bcc5')
    else range.setBorder(BorderType.OUTSIDE, 1, '#b8bcc5')
  })
}

function applyNumberFormat(value: string): void {
  withRange((range) => range.setNumberFormat(value))
}

function applyCurrency(): void {
  applyNumberFormat('"¥"#,##0.00')
}

function adjustDecimals(delta: number): void {
  const pattern = numberFormat.value || '#,##0'
  const decimals = pattern.match(/0\.(0+)/)?.[1].length ?? 0
  const next = Math.max(0, Math.min(6, decimals + delta))
  const base = pattern.replace(/\.0+/, '')
  withRange((range) => range.setNumberFormat(next > 0 ? `${base}.${'0'.repeat(next)}` : base))
}

function applyCellStyle(kind: 'title' | 'accent' | 'warning' | 'clear'): void {
  withRange((range) => {
    if (kind === 'clear') {
      range.clearFormat()
      return
    }
    if (kind === 'title') {
      range.setFontWeight('bold').setBackgroundColor('#eef2f7').setFontColor('#1f2328')
    } else if (kind === 'accent') {
      range.setFontWeight('bold').setFontColor('#185abd')
    } else {
      range.setBackgroundColor('#fff4e5').setFontColor('#b45309')
    }
  })
}

function insertRow(where: 'above' | 'below'): void {
  const range = activeRange.value
  if (!range) return
  withSheet((sheet) => {
    const position = where === 'above' ? range.getRow() : range.getRow() + 1
    sheet.insertRowBefore(position)
  })
}

function insertColumn(where: 'left' | 'right'): void {
  const range = activeRange.value
  if (!range) return
  withSheet((sheet) => {
    const position = where === 'left' ? range.getColumn() : range.getColumn() + 1
    sheet.insertColumnBefore(position)
  })
}

function deleteRows(): void {
  const range = activeRange.value
  if (!range) return
  withSheet((sheet) => {
    const count = range.getLastRow() - range.getRow() + 1
    sheet.deleteRows(range.getRow(), count)
  })
  cellsOpen.value = false
}

function deleteColumns(): void {
  const range = activeRange.value
  if (!range) return
  withSheet((sheet) => {
    const count = range.getLastColumn() - range.getColumn() + 1
    sheet.deleteColumns(range.getColumn(), count)
  })
  cellsOpen.value = false
}

function insertSheet(): void {
  const workbook = props.api?.getActiveWorkbook()
  if (!workbook) return
  workbook.insertSheet()
}

function copyValues(cut = false): void {
  const range = activeRange.value
  if (!range) return
  const values = range.getValues() as unknown[][]
  void navigator.clipboard.writeText(toTsv(values)).catch(() => undefined)
  if (cut) range.clearContent()
}

function toTsv(values: unknown[][]): string {
  return values
    .map((row) => row.map((cell) => (cell === null || cell === undefined ? '' : String(cell))).join('\t'))
    .join('\n')
}

function parseTsv(text: string): string[][] {
  return text
    .replace(/\r/g, '')
    .split('\n')
    .filter((line, index, lines) => line.length > 0 || index < lines.length - 1)
    .map((line) => line.split('\t'))
}

async function pasteValues(): Promise<void> {
  const range = activeRange.value
  if (!range) return
  try {
    const text = await navigator.clipboard.readText()
    if (!text.trim()) {
      toast.info('剪贴板里没有可粘贴的内容')
      return
    }
    const values = parseTsv(text)
    const rows = values.length
    const cols = Math.max(...values.map((row) => row.length))
    withSheet((sheet) => {
      sheet.getRange(range.getRow(), range.getColumn(), rows, cols).setValues(values)
    })
  } catch {
    toast.warning('无法读取剪贴板，请直接用 Ctrl+V 粘贴')
  }
}

function autoSum(): void {
  const range = activeRange.value
  const sheet = worksheet.value
  if (!range || !sheet) return
  const row = range.getRow()
  const col = range.getColumn()
  let start = row - 1
  while (start >= 0 && typeof sheet.getRange(start, col).getValue() === 'number') start--
  if (start === row - 1) {
    toast.info('当前单元格上方没有可求和的数字')
    return
  }
  const startRef = sheet.getRange(start + 1, col).getA1Notation()
  const endRef = sheet.getRange(row - 1, col).getA1Notation()
  range.setFormula(`=SUM(${startRef}:${endRef})`)
}

function insertFormula(kind: 'SUM' | 'AVERAGE' | 'COUNT' | 'MAX' | 'MIN'): void {
  const range = activeRange.value
  if (!range) return
  range.setFormula(`=${kind}()`)
}

function clear(kind: 'content' | 'format' | 'all'): void {
  clearOpen.value = false
  withRange((range) => {
    if (kind === 'content' || kind === 'all') range.clearContent()
    if (kind === 'format' || kind === 'all') range.clearFormat()
  })
}

function sortRange(direction: 'asc' | 'desc'): void {
  sortOpen.value = false
  const range = activeRange.value
  const sheet = worksheet.value
  if (!range || !sheet) return
  const row = range.getRow()
  const col = range.getColumn()
  const rows = range.getLastRow() - row + 1
  const cols = range.getLastColumn() - col + 1
  if (rows < 2) {
    toast.info('请先选中包含两行以上的数据区域')
    return
  }
  const values = range.getValues() as unknown[][]
  const sorted = [...values].sort((a, b) => {
    const left = a[0]
    const right = b[0]
    if (typeof left === 'number' && typeof right === 'number') return left - right
    return String(left ?? '').localeCompare(String(right ?? ''), 'zh-CN')
  })
  if (direction === 'desc') sorted.reverse()
  sheet.getRange(row, col, rows, cols).setValues(sorted as never)
}

function removeDuplicates(): void {
  const range = activeRange.value
  const sheet = worksheet.value
  if (!range || !sheet) return
  const row = range.getRow()
  const col = range.getColumn()
  const rows = range.getLastRow() - row + 1
  const cols = range.getLastColumn() - col + 1
  if (rows < 2) return
  const values = range.getValues() as unknown[][]
  const seen = new Set<string>()
  const unique = values.filter((line) => {
    const key = line.map((cell) => String(cell ?? '')).join('\u0001')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  sheet.getRange(row, col, rows, cols).clearContent()
  sheet.getRange(row, col, unique.length, cols).setValues(unique as never)
  toast.success(`已删除 ${values.length - unique.length} 行重复数据`)
}

function findNext(): void {
  const query = findText.value.trim().toLowerCase()
  const sheet = worksheet.value
  if (!query || !sheet) return
  const rows = Math.max(1, sheet.getLastRow())
  const cols = Math.max(1, sheet.getLastColumn())
  const data = sheet.getRange(0, 0, rows, cols).getValues() as unknown[][]
  const range = activeRange.value
  const startIndex = (range?.getRow() ?? 0) * cols + (range?.getColumn() ?? 0)
  const total = rows * cols
  for (let offset = 1; offset <= total; offset++) {
    const index = (startIndex + offset) % total
    const row = Math.floor(index / cols)
    const col = index % cols
    const value = String(data[row]?.[col] ?? '')
    if (value.toLowerCase().includes(query)) {
      sheet.getRange(row, col).activate()
      return
    }
  }
  toast.info('没有找到匹配内容')
}

function openFind(): void {
  findOpen.value = true
  void nextTick(() => findInputRef.value?.focus())
}

function toggleGridlines(): void {
  withSheet((sheet) => sheet.setHiddenGridlines(!sheet.hasHiddenGridLines()))
}

function freeze(kind: 'row' | 'column' | 'cancel'): void {
  withSheet((sheet) => {
    if (kind === 'row') sheet.setFrozenRows(1)
    else if (kind === 'column') sheet.setFrozenColumns(1)
    else sheet.cancelFreeze()
  })
}

function closeMenus(): void {
  borderOpen.value = false
  cellsOpen.value = false
  clearOpen.value = false
  sortOpen.value = false
  findOpen.value = false
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null
  if (!target) return
  if (target.closest('.popover') || target.closest('[data-popover-trigger]')) return
  closeMenus()
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeMenus()
}

onMounted(() => {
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
    <div class="ribbon-tabs">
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
      <span class="flex-1" />
      <button class="mode-btn" :disabled="exporting" title="导出为 .xlsx" @click="emit('export')">
        <FileDown class="h-3.5 w-3.5" />
        {{ exporting ? '导出中…' : '导出 Excel' }}
      </button>
    </div>

    <div class="ribbon-body">
      <template v-if="activeTab === 'home'">
        <!-- AI -->
        <div class="group">
          <div class="group-items">
            <button class="big" title="打开 Lightr Agent" @mousedown.prevent @click="emit('open-ai')">
              <span class="big-icon"><Sparkles class="h-6 w-6" /></span>
              <span class="big-label">Lightr AI</span>
            </button>
            <button class="big" title="检查空值、重复值和格式问题" @mousedown.prevent @click="emit('ai-request', '校验当前工作表：检查空值、重复值、金额/日期格式和异常数据，列出问题并修正明显错误。')">
              <span class="big-icon"><ShieldCheck class="h-6 w-6" /></span>
              <span class="big-label">AI 校验</span>
            </button>
            <button class="big" title="分析数据并给出建议" @mousedown.prevent @click="emit('ai-request', '分析当前工作表：总结关键指标、趋势和异常，并给出 3 条可执行建议。')">
              <span class="big-icon"><ChartNoAxesCombined class="h-6 w-6" /></span>
              <span class="big-label">AI 分析</span>
            </button>
          </div>
          <span class="group-label">AI</span>
        </div>

        <div class="sep" />

        <!-- 剪贴板 -->
        <div class="group">
          <div class="group-items">
            <button class="big" title="粘贴数值" @mousedown.prevent @click="pasteValues">
              <span class="big-icon"><ClipboardPaste class="h-7 w-7" /></span>
              <span class="big-label">粘贴</span>
            </button>
            <div class="mini-stack">
              <button class="small" title="剪切" @mousedown.prevent @click="copyValues(true)">
                <Scissors class="h-4 w-4" />
              </button>
              <button class="small" title="复制" @mousedown.prevent @click="copyValues(false)">
                <Copy class="h-4 w-4" />
              </button>
            </div>
            <button class="chip" title="只粘贴数值" @mousedown.prevent @click="pasteValues">
              <ClipboardList class="h-3.5 w-3.5" />
              选择性粘贴
            </button>
          </div>
          <span class="group-label">剪贴板</span>
        </div>

        <div class="sep" />

        <!-- 字体 -->
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <RibbonPicker
                :model-value="fontFamily"
                :options="fontOptions"
                placeholder="字体"
                title="字体"
                :width="132"
                :panel-width="216"
                searchable
                preview-font
                @open="ensureSystemFonts"
                @update:model-value="setFont"
              />
              <RibbonPicker
                :model-value="fontSize"
                :options="sizeOptions"
                placeholder="字号"
                title="字号"
                :width="66"
                :panel-width="140"
                @update:model-value="setFontSize"
              />
              <button class="small" title="增大字号" @mousedown.prevent @click="stepFontSize(1)">
                <AArrowUp class="h-4 w-4" />
              </button>
              <button class="small" title="减小字号" @mousedown.prevent @click="stepFontSize(-1)">
                <AArrowDown class="h-4 w-4" />
              </button>
            </div>
            <div class="row">
              <button class="small" :class="{ active: bold }" title="加粗" @mousedown.prevent @click="toggleBold">
                <Bold class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: italic }" title="斜体" @mousedown.prevent @click="toggleItalic">
                <Italic class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: underline }" title="下划线" @mousedown.prevent @click="toggleUnderline">
                <Underline class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: strike }" title="删除线" @mousedown.prevent @click="toggleStrike">
                <Strikethrough class="h-4 w-4" />
              </button>
              <span class="v-sep" />
              <label class="small color-btn" title="字体颜色">
                <Baseline class="h-4 w-4" />
                <span class="color-bar" :style="{ backgroundColor: textColor }" />
                <input type="color" class="sr-only" :value="textColor" @input="setTextColor" />
              </label>
              <label class="small color-btn" title="填充颜色">
                <PaintBucket class="h-4 w-4" />
                <span class="color-bar" :style="{ backgroundColor: fillColor }" />
                <input type="color" class="sr-only" :value="fillColor" @input="setFillColor" />
              </label>
              <button
                class="small"
                :class="{ active: hasBorder }"
                data-popover-trigger
                title="边框"
                @mousedown.prevent
                @click.stop="borderOpen = !borderOpen"
              >
                <Grid2x2 class="h-4 w-4" />
              </button>
              <div v-if="borderOpen" class="popover" @click.stop>
                <button @click="applyBorder('all')">所有框线</button>
                <button @click="applyBorder('outside')">外框线</button>
                <button @click="applyBorder('none')">无框线</button>
              </div>
            </div>
          </div>
          <span class="group-label">字体</span>
        </div>

        <div class="sep" />

        <!-- 对齐 -->
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <button class="small" :class="{ active: hAlign === 'left' }" title="左对齐" @mousedown.prevent @click="setHorizontal('left')">
                <TextAlignStart class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: hAlign === 'center' }" title="居中" @mousedown.prevent @click="setHorizontal('center')">
                <TextAlignCenter class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: hAlign === 'right' }" title="右对齐" @mousedown.prevent @click="setHorizontal('right')">
                <TextAlignEnd class="h-4 w-4" />
              </button>
              <span class="v-sep" />
              <button class="small" :class="{ active: vAlign === 'top' }" title="顶端对齐" @mousedown.prevent @click="setVertical('top')">
                <AlignStartVertical class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: vAlign === 'middle' }" title="垂直居中" @mousedown.prevent @click="setVertical('middle')">
                <AlignCenterVertical class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: vAlign === 'bottom' }" title="底端对齐" @mousedown.prevent @click="setVertical('bottom')">
                <AlignEndVertical class="h-4 w-4" />
              </button>
            </div>
            <div class="row">
              <button class="small" :class="{ active: wrap }" title="自动换行" @mousedown.prevent @click="toggleWrap">
                <WrapText class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: merged }" title="合并单元格" @mousedown.prevent @click="toggleMerge">
                <Merge class="h-4 w-4" />
              </button>
              <button class="small" title="取消合并" @mousedown.prevent @click="withRange((range) => range.breakApart())">
                <SplitSquareHorizontal class="h-4 w-4" />
              </button>
            </div>
          </div>
          <span class="group-label">对齐</span>
        </div>

        <div class="sep" />

        <!-- 数字格式 -->
        <div class="group">
          <div class="group-items stack">
            <RibbonPicker
              :model-value="numberFormat"
              :options="numberFormatOptions"
              placeholder="常规"
              title="数字格式"
              :width="104"
              :panel-width="160"
              @update:model-value="applyNumberFormat"
            />
            <div class="row">
              <button class="small" title="货币格式" @mousedown.prevent @click="applyCurrency">
                <DollarSign class="h-4 w-4" />
              </button>
              <button class="small" title="百分比格式" @mousedown.prevent @click="applyNumberFormat('0.00%')">
                <Percent class="h-4 w-4" />
              </button>
              <button class="small" title="千分位格式" @mousedown.prevent @click="applyNumberFormat('#,##0.00')">
                <span class="text-[10px]">1,000</span>
              </button>
              <span class="v-sep" />
              <button class="small" title="减少小数位" @mousedown.prevent @click="adjustDecimals(-1)">
                <DecimalsArrowLeft class="h-4 w-4" />
              </button>
              <button class="small" title="增加小数位" @mousedown.prevent @click="adjustDecimals(1)">
                <DecimalsArrowRight class="h-4 w-4" />
              </button>
            </div>
          </div>
          <span class="group-label">数字</span>
        </div>

        <div class="sep" />

        <!-- 单元格样式 -->
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <button class="chip" title="标题样式" @mousedown.prevent @click="applyCellStyle('title')">标题</button>
              <button class="chip" title="强调样式" @mousedown.prevent @click="applyCellStyle('accent')">强调</button>
              <button class="chip" title="提醒样式" @mousedown.prevent @click="applyCellStyle('warning')">提醒</button>
            </div>
            <button class="chip full" title="清除格式" @mousedown.prevent @click="applyCellStyle('clear')">
              <Eraser class="h-3.5 w-3.5" />
              清除格式
            </button>
          </div>
          <span class="group-label">单元格样式</span>
        </div>

        <div class="sep" />

        <!-- 单元格 -->
        <div class="group">
          <div class="group-items">
            <div class="relative">
              <button class="chip" data-popover-trigger @mousedown.prevent @click.stop="cellsOpen = !cellsOpen">
                <Rows3 class="h-3.5 w-3.5" />
                插入 / 删除
                <ChevronDown class="h-3 w-3" />
              </button>
              <div v-if="cellsOpen" class="popover" @click.stop>
                <button @click="insertRow('above'); cellsOpen = false">在上方插入行</button>
                <button @click="insertRow('below'); cellsOpen = false">在下方插入行</button>
                <button @click="insertColumn('left'); cellsOpen = false">在左侧插入列</button>
                <button @click="insertColumn('right'); cellsOpen = false">在右侧插入列</button>
                <button @click="deleteRows">删除选中行</button>
                <button @click="deleteColumns">删除选中列</button>
              </div>
            </div>
          </div>
          <span class="group-label">单元格</span>
        </div>

        <div class="sep" />

        <!-- 编辑 -->
        <div class="group">
          <div class="group-items">
            <button class="big" title="对上方数字自动求和" @mousedown.prevent @click="autoSum">
              <span class="big-icon"><Sigma class="h-6 w-6" /></span>
              <span class="big-label">自动求和</span>
            </button>
            <div class="mini-stack">
              <div class="relative">
                <button class="small" data-popover-trigger title="清除" @mousedown.prevent @click.stop="clearOpen = !clearOpen">
                  <Trash2 class="h-4 w-4" />
                </button>
                <div v-if="clearOpen" class="popover" @click.stop>
                  <button @click="clear('content')">清除内容</button>
                  <button @click="clear('format')">清除格式</button>
                  <button @click="clear('all')">全部清除</button>
                </div>
              </div>
              <div class="relative">
                <button class="small" data-popover-trigger title="排序" @mousedown.prevent @click.stop="sortOpen = !sortOpen">
                  <ArrowUpDown class="h-4 w-4" />
                </button>
                <div v-if="sortOpen" class="popover" @click.stop>
                  <button @click="sortRange('asc')">升序</button>
                  <button @click="sortRange('desc')">降序</button>
                </div>
              </div>
            </div>
            <div class="relative">
              <button class="chip" data-popover-trigger @mousedown.prevent @click.stop="findOpen ? (findOpen = false) : openFind()">
                <Search class="h-3.5 w-3.5" />
                查找
              </button>
              <div v-if="findOpen" class="popover find-popover" @click.stop>
                <input
                  ref="findInputRef"
                  v-model="findText"
                  class="find-input"
                  placeholder="查找内容"
                  @keydown.enter.prevent="findNext"
                />
                <button @click="findNext">查找下一个</button>
              </div>
            </div>
          </div>
          <span class="group-label">编辑</span>
        </div>
      </template>

      <template v-else-if="activeTab === 'insert'">
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <button class="chip" @mousedown.prevent @click="insertRow('above')">上方插入行</button>
              <button class="chip" @mousedown.prevent @click="insertRow('below')">下方插入行</button>
            </div>
            <div class="row">
              <button class="chip" @mousedown.prevent @click="insertColumn('left')">左侧插入列</button>
              <button class="chip" @mousedown.prevent @click="insertColumn('right')">右侧插入列</button>
            </div>
          </div>
          <span class="group-label">行和列</span>
        </div>
        <div class="sep" />
        <div class="group">
          <div class="group-items">
            <button class="big" title="新建工作表" @mousedown.prevent @click="insertSheet">
              <span class="big-icon"><Grid2x2 class="h-6 w-6" /></span>
              <span class="big-label">工作表</span>
            </button>
            <button class="big" title="插入函数" @mousedown.prevent @click="insertFormula('SUM')">
              <span class="big-icon"><Sigma class="h-6 w-6" /></span>
              <span class="big-label">函数</span>
            </button>
          </div>
          <span class="group-label">插入</span>
        </div>
      </template>

      <template v-else-if="activeTab === 'formula'">
        <div class="group">
          <div class="group-items">
            <button class="big" title="自动求和" @mousedown.prevent @click="autoSum">
              <span class="big-icon"><Sigma class="h-6 w-6" /></span>
              <span class="big-label">自动求和</span>
            </button>
            <button class="chip" @mousedown.prevent @click="insertFormula('SUM')">SUM</button>
            <button class="chip" @mousedown.prevent @click="insertFormula('AVERAGE')">AVERAGE</button>
            <button class="chip" @mousedown.prevent @click="insertFormula('COUNT')">COUNT</button>
            <button class="chip" @mousedown.prevent @click="insertFormula('MAX')">MAX</button>
            <button class="chip" @mousedown.prevent @click="insertFormula('MIN')">MIN</button>
          </div>
          <span class="group-label">函数</span>
        </div>
      </template>

      <template v-else-if="activeTab === 'data'">
        <div class="group">
          <div class="group-items">
            <button class="big" title="升序排序" @mousedown.prevent @click="sortRange('asc')">
              <span class="big-icon"><ArrowUpDown class="h-6 w-6" /></span>
              <span class="big-label">升序</span>
            </button>
            <button class="big" title="降序排序" @mousedown.prevent @click="sortRange('desc')">
              <span class="big-icon rotate-180"><ArrowUpDown class="h-6 w-6" /></span>
              <span class="big-label">降序</span>
            </button>
            <button class="big" title="删除重复行" @mousedown.prevent @click="removeDuplicates">
              <span class="big-icon"><Trash2 class="h-6 w-6" /></span>
              <span class="big-label">删除重复项</span>
            </button>
          </div>
          <span class="group-label">数据工具</span>
        </div>
      </template>

      <template v-else>
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <button class="chip" @mousedown.prevent @click="toggleGridlines">显示 / 隐藏网格线</button>
              <button class="chip" @mousedown.prevent @click="freeze('row')">冻结首行</button>
            </div>
            <div class="row">
              <button class="chip" @mousedown.prevent @click="freeze('column')">冻结首列</button>
              <button class="chip" @mousedown.prevent @click="freeze('cancel')">取消冻结</button>
            </div>
          </div>
          <span class="group-label">显示</span>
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

.ribbon-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 36px;
  padding: 0 10px;
}

.tabs {
  display: flex;
  height: 100%;
  align-items: stretch;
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

.mode-btn {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  border: 1px solid light-dark(#d5d7db, var(--color-line-strong));
  border-radius: 4px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 0 10px;
  font-size: 12px;
  color: light-dark(#323130, var(--color-neutral-800));
  cursor: pointer;
}

.mode-btn:hover:not(:disabled) {
  border-color: light-dark(#185abd, var(--color-blue-300));
  color: light-dark(#185abd, var(--color-blue-300));
}

.mode-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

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
  line-height: 1.2;
  white-space: nowrap;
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

.chip.vertical {
  flex-direction: column;
  height: 40px;
  gap: 1px;
  padding: 0 8px;
}

.chip.wide {
  min-width: 108px;
}

.chip.full {
  align-self: stretch;
}

.relative {
  position: relative;
}

.popover {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 80;
  min-width: 150px;
  border: 1px solid light-dark(#d8dade, var(--color-line-strong));
  border-radius: 8px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 5px;
  box-shadow: 0 10px 30px rgb(0 0 0 / 16%);
}

.popover button {
  display: block;
  width: 100%;
  border-radius: 4px;
  padding: 7px 10px;
  text-align: left;
  font-size: 12.5px;
  color: light-dark(#232528, var(--color-neutral-800));
  cursor: pointer;
}

.popover button:hover {
  background: light-dark(#f2f4f7, var(--color-surface-hover));
}

.find-popover {
  width: 220px;
}

.find-input {
  width: 100%;
  border: 1px solid light-dark(#e3e6ea, var(--color-line));
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 12px;
  outline: none;
}

.find-input:focus {
  border-color: light-dark(#185abd, var(--color-blue-300));
}
</style>
