<script setup lang="ts">
// PPT 功能区：仿 WPS/GenOffice 演示页的「AI + 字体 + 段落 + 放映」骨架。
// 所有格式操作都写回当前选中的文本元素；没有选中的文本时格式按钮禁用。
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  AArrowDown,
  AArrowUp,
  BarChart3,
  Baseline,
  Bold,
  ClipboardPaste,
  Copy,
  FileDown,
  ImagePlus,
  Italic,
  Play,
  Presentation,
  Scissors,
  Search,
  Shapes,
  ShieldCheck,
  Sparkles,
  Strikethrough,
  Table2,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  Type,
  Underline,
  WandSparkles,
  Workflow,
} from 'lucide-vue-next'
import type { SlidePage, SlideTextElement } from '../../../types/office'
import { FONT_STACKS, detectInstalledFontFamilies, discoverSystemFonts, fontStackFor, sortFontFamilies } from '../systemFonts'
import RibbonPicker from './RibbonPicker.vue'
import type { PickerOption } from './pickerOption'

type Tab = 'home' | 'insert' | 'design' | 'show' | 'view'

const props = defineProps<{
  slides: SlidePage[]
  selected: SlideTextElement | null
  exporting: boolean
  zoom: number
  showNotes: boolean
}>()

const emit = defineEmits<{
  export: []
  'ai-request': [instruction: string]
  'open-ai': []
  'add-slide': []
  'add-text': []
  'add-image': []
  'auto-image': []
  'add-shape': [kind: 'rect' | 'roundRect' | 'ellipse' | 'line']
  'add-table': [rows: number, cols: number]
  'add-chart': [kind: 'bar' | 'line' | 'pie']
  'add-smartart': [kind: 'process' | 'cycle' | 'hierarchy' | 'list']
  'start-show': [from: 'current' | 'first']
  copy: []
  cut: []
  paste: []
  locate: [slideId: string, elementId: string]
  'update:zoom': [value: number]
  'update:showNotes': [value: boolean]
  'apply-background': [color: string, all: boolean]
  format: [patch: Partial<SlideTextElement>]
}>()

const activeTab = ref<Tab>('home')
const findOpen = ref(false)
const shapeOpen = ref(false)
const tableOpen = ref(false)
const tableAnchor = ref({ left: 0, top: 0 })
const tableHover = ref({ rows: 2, cols: 3 })
const chartOpen = ref(false)
const chartAnchor = ref({ left: 0, top: 0 })
const smartartOpen = ref(false)
const smartartAnchor = ref({ left: 0, top: 0 })
const TABLE_ROWS = 5
const TABLE_COLS = 6
const findAnchor = ref({ left: 0, top: 0 })
const shapeAnchor = ref({ left: 0, top: 0 })
const findText = ref('')
const findInputRef = ref<HTMLInputElement | null>(null)
const findCursor = ref(0)

const tabs: { id: Tab; label: string }[] = [
  { id: 'home', label: '开始' },
  { id: 'insert', label: '插入' },
  { id: 'design', label: '设计' },
  { id: 'show', label: '放映' },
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
const sizeOptions: PickerOption[] = [12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 72, 96].map(
  (size) => ({ value: String(size), label: String(size) }),
)
let systemFontsRequested = false

async function ensureSystemFonts(): Promise<void> {
  if (systemFontsRequested) return
  systemFontsRequested = true
  const families = await discoverSystemFonts(true)
  fontOptions.value = buildFontOptions(families)
}

const fontFamily = computed(() => props.selected?.fontFamily || 'Arial')
const fontSize = computed(() => String(props.selected?.fontSize ?? 18))
const bold = computed(() => Boolean(props.selected?.bold))
const italic = computed(() => Boolean(props.selected?.italic))
const underline = computed(() => Boolean(props.selected?.underline))
const textColor = computed(() => props.selected?.fill || '#171717')
const align = computed(() => props.selected?.align ?? 'left')
const hasSelection = computed(() => Boolean(props.selected))

function format(patch: Partial<SlideTextElement>): void {
  if (!props.selected) return
  emit('format', patch)
}

function setFont(family: string): void {
  if (!family) return
  format({ fontFamily: family })
}

function setFontSize(value: string): void {
  const size = Number.parseFloat(value)
  if (!Number.isFinite(size) || size <= 0) return
  format({ fontSize: Math.round(size) })
}

function stepFontSize(delta: number): void {
  const base = Number.parseFloat(fontSize.value) || 18
  format({ fontSize: Math.min(96, Math.max(8, Math.round(base + delta))) })
}

function toggleBold(): void {
  format({ bold: !bold.value })
}

function toggleItalic(): void {
  format({ italic: !italic.value })
}

function toggleUnderline(): void {
  format({ underline: !underline.value })
}

function setTextColor(event: Event): void {
  format({ fill: (event.target as HTMLInputElement).value })
}

function setAlign(next: 'left' | 'center' | 'right'): void {
  format({ align: next })
}

function openFind(event: MouseEvent): void {
  const button = event.currentTarget as HTMLElement | null
  if (button) {
    const rect = button.getBoundingClientRect()
    findAnchor.value = { left: Math.round(rect.left), top: Math.round(rect.bottom + 4) }
  }
  findOpen.value = !findOpen.value
  if (findOpen.value) {
    void nextTick(() => findInputRef.value?.focus())
  }
}

function openShapeMenu(event: MouseEvent): void {
  const button = event.currentTarget as HTMLElement | null
  if (button) {
    const rect = button.getBoundingClientRect()
    shapeAnchor.value = { left: Math.round(rect.left), top: Math.round(rect.bottom + 4) }
  }
  shapeOpen.value = !shapeOpen.value
}

function openTableMenu(event: MouseEvent): void {
  const button = event.currentTarget as HTMLElement | null
  if (button) {
    const rect = button.getBoundingClientRect()
    tableAnchor.value = { left: Math.round(rect.left), top: Math.round(rect.bottom + 4) }
  }
  tableOpen.value = !tableOpen.value
  tableHover.value = { rows: 2, cols: 3 }
}

function tableCellIndex(index: number): { rows: number; cols: number } {
  return {
    rows: Math.floor(index / TABLE_COLS) + 1,
    cols: (index % TABLE_COLS) + 1,
  }
}

function openChartMenu(event: MouseEvent): void {
  const button = event.currentTarget as HTMLElement | null
  if (button) {
    const rect = button.getBoundingClientRect()
    chartAnchor.value = { left: Math.round(rect.left), top: Math.round(rect.bottom + 4) }
  }
  chartOpen.value = !chartOpen.value
}

function openSmartArtMenu(event: MouseEvent): void {
  const button = event.currentTarget as HTMLElement | null
  if (button) {
    const rect = button.getBoundingClientRect()
    smartartAnchor.value = { left: Math.round(rect.left), top: Math.round(rect.bottom + 4) }
  }
  smartartOpen.value = !smartartOpen.value
}

function findNext(): void {
  const query = findText.value.trim().toLowerCase()
  if (!query) return
  const entries: { slideId: string; elementId: string; text: string }[] = []
  for (const slide of props.slides) {
    for (const element of slide.elements) {
      if (element.text.toLowerCase().includes(query)) {
        entries.push({ slideId: slide.id, elementId: element.id, text: element.text })
      }
    }
  }
  if (entries.length === 0) return
  const entry = entries[findCursor.value % entries.length]
  findCursor.value = (findCursor.value + 1) % entries.length
  emit('locate', entry.slideId, entry.elementId)
}

const backgroundPresets = [
  { color: '#ffffff', label: '白色' },
  { color: '#f7f9fc', label: '浅灰' },
  { color: '#eef2f7', label: '雾蓝' },
  { color: '#0f172a', label: '深色' },
]

const shapeOptions: { kind: 'rect' | 'roundRect' | 'ellipse' | 'line'; label: string }[] = [
  { kind: 'rect', label: '矩形' },
  { kind: 'roundRect', label: '圆角矩形' },
  { kind: 'ellipse', label: '椭圆' },
  { kind: 'line', label: '直线' },
]

function closeMenus(): void {
  findOpen.value = false
  shapeOpen.value = false
  tableOpen.value = false
  chartOpen.value = false
  smartartOpen.value = false
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null
  if (!target) return
  if (target.closest('.popover') || target.closest('[data-popover-trigger]')) return
  closeMenus()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeMenus()
}

onMounted(() => {
  fontOptions.value = buildFontOptions([
    ...Object.keys(FONT_STACKS),
    ...detectInstalledFontFamilies(),
  ])
  document.addEventListener('pointerdown', onDocumentPointerDown)
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('keydown', onKeydown)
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
      <button class="mode-btn" :disabled="exporting" title="导出为 .pptx" @click="emit('export')">
        <FileDown class="h-3.5 w-3.5" />
        {{ exporting ? '导出中…' : '导出 PPT' }}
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
            <button
              class="big"
              title="统一字体、配色和版式"
              @mousedown.prevent
              @click="emit('ai-request', '美化当前演示文稿：统一字体/字号/配色，调整每页文字层级与间距，让版式更专业。')"
            >
              <span class="big-icon"><WandSparkles class="h-6 w-6" /></span>
              <span class="big-label">AI 美化</span>
            </button>
            <button
              class="big"
              title="核查文稿中的事实和数据"
              @mousedown.prevent
              @click="emit('ai-request', '核查当前演示文稿中的事实和数据：标出不确定内容，并给出可核实的修正建议。')"
            >
              <span class="big-icon"><ShieldCheck class="h-6 w-6" /></span>
              <span class="big-label">AI 核查</span>
            </button>
            <button
              class="big"
              title="为当前页搜索并插入配图"
              @mousedown.prevent
              @click="emit('auto-image')"
            >
              <span class="big-icon"><ImagePlus class="h-6 w-6" /></span>
              <span class="big-label">AI 配图</span>
            </button>
          </div>
          <span class="group-label">AI</span>
        </div>

        <div class="sep" />

        <!-- 剪贴板 -->
        <div class="group">
          <div class="group-items">
            <button class="big" title="粘贴文本元素" @mousedown.prevent @click="emit('paste')">
              <span class="big-icon"><ClipboardPaste class="h-7 w-7" /></span>
              <span class="big-label">粘贴</span>
            </button>
            <div class="mini-stack">
              <button class="small" title="剪切" @mousedown.prevent @click="emit('cut')">
                <Scissors class="h-4 w-4" />
              </button>
              <button class="small" title="复制" @mousedown.prevent @click="emit('copy')">
                <Copy class="h-4 w-4" />
              </button>
            </div>
          </div>
          <span class="group-label">剪贴板</span>
        </div>

        <div class="sep" />

        <!-- 幻灯片 -->
        <div class="group">
          <div class="group-items">
            <button class="big" title="从当前页开始放映" @mousedown.prevent @click="emit('start-show', 'current')">
              <span class="big-icon"><Play class="h-6 w-6" /></span>
              <span class="big-label">从当前开始</span>
            </button>
            <button class="big" title="新建幻灯片" @mousedown.prevent @click="emit('add-slide')">
              <span class="big-icon"><Presentation class="h-6 w-6" /></span>
              <span class="big-label">新建幻灯片</span>
            </button>
          </div>
          <span class="group-label">幻灯片</span>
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
                :width="64"
                :panel-width="140"
                @update:model-value="setFontSize"
              />
              <button class="small" :disabled="!hasSelection" title="增大字号" @mousedown.prevent @click="stepFontSize(1)">
                <AArrowUp class="h-4 w-4" />
              </button>
              <button class="small" :disabled="!hasSelection" title="减小字号" @mousedown.prevent @click="stepFontSize(-1)">
                <AArrowDown class="h-4 w-4" />
              </button>
            </div>
            <div class="row">
              <button class="small" :class="{ active: bold }" :disabled="!hasSelection" title="加粗" @mousedown.prevent @click="toggleBold">
                <Bold class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: italic }" :disabled="!hasSelection" title="斜体" @mousedown.prevent @click="toggleItalic">
                <Italic class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: underline }" :disabled="!hasSelection" title="下划线" @mousedown.prevent @click="toggleUnderline">
                <Underline class="h-4 w-4" />
              </button>
              <button class="small" :disabled="!hasSelection" title="删除线" @mousedown.prevent>
                <Strikethrough class="h-4 w-4" />
              </button>
              <span class="v-sep" />
              <label class="small color-btn" :class="{ disabled: !hasSelection }" title="字体颜色">
                <Baseline class="h-4 w-4" />
                <span class="color-bar" :style="{ backgroundColor: textColor }" />
                <input type="color" class="sr-only" :value="textColor" :disabled="!hasSelection" @input="setTextColor" />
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
              <button class="small" :class="{ active: align === 'left' }" :disabled="!hasSelection" title="左对齐" @mousedown.prevent @click="setAlign('left')">
                <TextAlignStart class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: align === 'center' }" :disabled="!hasSelection" title="居中" @mousedown.prevent @click="setAlign('center')">
                <TextAlignCenter class="h-4 w-4" />
              </button>
              <button class="small" :class="{ active: align === 'right' }" :disabled="!hasSelection" title="右对齐" @mousedown.prevent @click="setAlign('right')">
                <TextAlignEnd class="h-4 w-4" />
              </button>
            </div>
          </div>
          <span class="group-label">段落</span>
        </div>

        <div class="sep" />

        <!-- 编辑 -->
        <div class="group">
          <div class="group-items">
            <div class="relative">
              <button class="chip" data-popover-trigger @mousedown.prevent @click="openFind">
                <Search class="h-3.5 w-3.5" />
                查找
              </button>
              <Teleport to="body">
                <div v-if="findOpen" class="popover floating find-popover" :style="{ left: `${findAnchor.left}px`, top: `${findAnchor.top}px` }" @click.stop>
                  <input
                    ref="findInputRef"
                    v-model="findText"
                    class="find-input"
                    placeholder="查找文本"
                    @keydown.enter.prevent="findNext"
                  />
                  <button @click="findNext">查找下一个</button>
                </div>
              </Teleport>
            </div>
          </div>
          <span class="group-label">编辑</span>
        </div>
      </template>

      <template v-else-if="activeTab === 'insert'">
        <div class="group">
          <div class="group-items">
            <button class="big" title="插入文本框" @mousedown.prevent @click="emit('add-text')">
              <span class="big-icon"><Type class="h-6 w-6" /></span>
              <span class="big-label">文本框</span>
            </button>
            <button class="big" title="插入本机图片" @mousedown.prevent @click="emit('add-image')">
              <span class="big-icon"><ImagePlus class="h-6 w-6" /></span>
              <span class="big-label">图片</span>
            </button>
            <div class="relative">
              <button class="big" data-popover-trigger title="插入形状" @mousedown.prevent @click.stop="openShapeMenu">
                <span class="big-icon"><Shapes class="h-6 w-6" /></span>
                <span class="big-label">形状</span>
              </button>
              <Teleport to="body">
                <div
                  v-if="shapeOpen"
                  class="popover floating shape-popover"
                  :style="{ left: `${shapeAnchor.left}px`, top: `${shapeAnchor.top}px` }"
                  @click.stop
                >
                  <div class="shape-grid">
                    <button
                      v-for="option in shapeOptions"
                      :key="option.kind"
                      class="shape-option"
                      @click="emit('add-shape', option.kind); shapeOpen = false"
                    >
                      <span class="shape-preview" :class="option.kind" />
                      {{ option.label }}
                    </button>
                  </div>
                </div>
              </Teleport>
            </div>
            <div class="relative">
              <button class="big" data-popover-trigger title="插入表格" @mousedown.prevent @click.stop="openTableMenu">
                <span class="big-icon"><Table2 class="h-6 w-6" /></span>
                <span class="big-label">表格</span>
              </button>
              <Teleport to="body">
                <div
                  v-if="tableOpen"
                  class="popover floating table-popover"
                  :style="{ left: `${tableAnchor.left}px`, top: `${tableAnchor.top}px` }"
                  @click.stop
                >
                  <p class="table-popover-hint">{{ tableHover.rows }} × {{ tableHover.cols }}</p>
                  <div class="table-grid">
                    <button
                      v-for="index in TABLE_ROWS * TABLE_COLS"
                      :key="index"
                      class="table-grid-cell"
                      :class="{
                        active:
                          tableCellIndex(index - 1).rows <= tableHover.rows &&
                          tableCellIndex(index - 1).cols <= tableHover.cols,
                      }"
                      @mouseenter="tableHover = tableCellIndex(index - 1)"
                      @click="
                        emit(
                          'add-table',
                          tableCellIndex(index - 1).rows,
                          tableCellIndex(index - 1).cols,
                        );
                        tableOpen = false
                      "
                    />
                  </div>
                </div>
              </Teleport>
            </div>
            <div class="relative">
              <button class="big" data-popover-trigger title="插入图表" @mousedown.prevent @click.stop="openChartMenu">
                <span class="big-icon"><BarChart3 class="h-6 w-6" /></span>
                <span class="big-label">图表</span>
              </button>
              <Teleport to="body">
                <div
                  v-if="chartOpen"
                  class="popover floating chart-popover"
                  :style="{ left: `${chartAnchor.left}px`, top: `${chartAnchor.top}px` }"
                  @click.stop
                >
                  <button class="chart-option" @click="emit('add-chart', 'bar'); chartOpen = false">
                    柱状图
                  </button>
                  <button class="chart-option" @click="emit('add-chart', 'line'); chartOpen = false">
                    折线图
                  </button>
                  <button class="chart-option" @click="emit('add-chart', 'pie'); chartOpen = false">
                    饼图
                  </button>
                </div>
              </Teleport>
            </div>
            <div class="relative">
              <button class="big" data-popover-trigger title="插入 SmartArt" @mousedown.prevent @click.stop="openSmartArtMenu">
                <span class="big-icon"><Workflow class="h-6 w-6" /></span>
                <span class="big-label">SmartArt</span>
              </button>
              <Teleport to="body">
                <div
                  v-if="smartartOpen"
                  class="popover floating chart-popover"
                  :style="{ left: `${smartartAnchor.left}px`, top: `${smartartAnchor.top}px` }"
                  @click.stop
                >
                  <button class="chart-option" @click="emit('add-smartart', 'process'); smartartOpen = false">
                    流程
                  </button>
                  <button class="chart-option" @click="emit('add-smartart', 'cycle'); smartartOpen = false">
                    循环
                  </button>
                  <button class="chart-option" @click="emit('add-smartart', 'hierarchy'); smartartOpen = false">
                    层级
                  </button>
                  <button class="chart-option" @click="emit('add-smartart', 'list'); smartartOpen = false">
                    列表
                  </button>
                </div>
              </Teleport>
            </div>
            <button class="big" title="新建幻灯片" @mousedown.prevent @click="emit('add-slide')">
              <span class="big-icon"><Presentation class="h-6 w-6" /></span>
              <span class="big-label">新幻灯片</span>
            </button>
          </div>
          <span class="group-label">插入</span>
        </div>
      </template>

      <template v-else-if="activeTab === 'design'">
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <button
                v-for="preset in backgroundPresets"
                :key="preset.color"
                class="chip bg-chip"
                :title="`背景：${preset.label}（应用于当前页）`"
                @mousedown.prevent
                @click="emit('apply-background', preset.color, false)"
              >
                <span class="bg-dot" :style="{ backgroundColor: preset.color }" />
                {{ preset.label }}
              </button>
            </div>
            <button class="chip full" @mousedown.prevent @click="emit('apply-background', backgroundPresets[0].color, true)">
              将白色背景应用到全部
            </button>
          </div>
          <span class="group-label">背景</span>
        </div>
      </template>

      <template v-else-if="activeTab === 'show'">
        <div class="group">
          <div class="group-items">
            <button class="big" title="从当前页开始放映" @mousedown.prevent @click="emit('start-show', 'current')">
              <span class="big-icon"><Play class="h-6 w-6" /></span>
              <span class="big-label">从当前开始</span>
            </button>
            <button class="big" title="从第一页开始放映" @mousedown.prevent @click="emit('start-show', 'first')">
              <span class="big-icon"><Play class="h-6 w-6 rotate-180" /></span>
              <span class="big-label">从头开始</span>
            </button>
          </div>
          <span class="group-label">放映</span>
        </div>
      </template>

      <template v-else>
        <div class="group">
          <div class="group-items stack">
            <div class="row">
              <button class="chip" :class="{ active: zoom === 50 }" @mousedown.prevent @click="emit('update:zoom', 50)">50%</button>
              <button class="chip" :class="{ active: zoom === 64 }" @mousedown.prevent @click="emit('update:zoom', 64)">64%</button>
              <button class="chip" :class="{ active: zoom === 75 }" @mousedown.prevent @click="emit('update:zoom', 75)">75%</button>
              <button class="chip" :class="{ active: zoom === 100 }" @mousedown.prevent @click="emit('update:zoom', 100)">100%</button>
            </div>
            <button class="chip full" :class="{ active: showNotes }" @mousedown.prevent @click="emit('update:showNotes', !showNotes)">
              显示 / 隐藏备注
            </button>
          </div>
          <span class="group-label">视图</span>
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

.small:hover:not(:disabled) {
  background: light-dark(#eef0f3, var(--color-surface-hover));
}

.small.active {
  background: light-dark(#dce8f9, var(--color-blue-950));
  color: light-dark(#185abd, var(--color-blue-300));
  box-shadow: inset 0 0 0 1px rgb(24 90 189 / 22%);
}

.small:disabled,
.small.disabled {
  opacity: 0.38;
  cursor: default;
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

.chip.full {
  align-self: stretch;
}

.chip:disabled {
  opacity: 0.38;
  cursor: default;
}

.bg-chip {
  gap: 6px;
}

.bg-dot {
  width: 12px;
  height: 12px;
  border: 1px solid light-dark(#d0d3d8, var(--color-line-strong));
  border-radius: 3px;
}

.relative {
  position: relative;
}

.popover {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 80;
  min-width: 180px;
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

.popover.floating {
  position: fixed;
  z-index: 90;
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

.shape-popover {
  width: 200px;
}

.table-popover {
  padding: 8px;
}

.table-popover-hint {
  margin: 0 0 6px;
  text-align: center;
  font-size: 11px;
  color: light-dark(#6b7077, var(--color-neutral-600));
}

.table-grid {
  display: grid;
  grid-template-columns: repeat(6, 16px);
  gap: 3px;
}

.table-grid-cell {
  width: 16px;
  height: 16px;
  border: 1px solid #d9dde3;
  border-radius: 2px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 0;
  cursor: pointer;
}

.table-grid-cell.active {
  border-color: light-dark(#185abd, var(--color-blue-300));
  background: light-dark(#eef4fd, var(--color-blue-950));
}

.chart-popover {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 110px;
  padding: 6px;
}

.chart-option {
  height: 28px;
  border: none;
  border-radius: 4px;
  background: transparent;
  padding: 0 8px;
  text-align: left;
  font-size: 11.5px;
  color: light-dark(#323438, var(--color-neutral-800));
  cursor: pointer;
}

.chart-option:hover {
  background: #f3f6fb;
  color: light-dark(#185abd, var(--color-blue-300));
}

.shape-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 2px;
}

.shape-option {
  display: flex !important;
  height: 34px;
  align-items: center;
  gap: 6px;
  padding: 0 8px !important;
  font-size: 11.5px !important;
  color: light-dark(#323438, var(--color-neutral-800)) !important;
  cursor: pointer;
}

.shape-preview {
  display: inline-block;
  width: 18px;
  height: 12px;
  border: 1.5px solid light-dark(#4b5057, var(--color-neutral-600));
}

.shape-preview.roundRect {
  border-radius: 5px;
}

.shape-preview.ellipse {
  border-radius: 50%;
}

.shape-preview.line {
  height: 0;
  border-width: 1.5px 0 0;
}

.shape-preview.rect {
  border-radius: 0;
}
</style>
