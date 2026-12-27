<script setup lang="ts">
// 演示编辑器：WPS/PPT 风格功能区 + 左侧 AI + 缩略图 + 画布 + 备注 + 放映。
// 画布仍用 Vue-Konva（文本拖拽）；缩略图/放映用 SlidePreview 的 HTML 等比渲染。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import { Stage, Layer, Group, Ellipse, Line, Rect, Image as KonvaImage, Text as KonvaText } from 'vue-konva/core'
import 'konva/lib/shapes/Rect'
import 'konva/lib/shapes/Ellipse'
import 'konva/lib/shapes/Line'
import 'konva/lib/shapes/Image'
import 'konva/lib/shapes/Text'
import 'konva/lib/Group'
import { ChevronLeft, ChevronRight, Play, Plus, StickyNote, Trash2 } from 'lucide-vue-next'
import pptxgen from 'pptxgenjs'
import { createId } from '../../../utils/id'
import {
  activateSlideDeck,
  commitSlidePages,
  getSlideDeck,
  onSlideDeckUpdated,
  registerSlideDeck,
  saveSlideDesign,
  undoSlideDeck,
  updateSlideDeck,
  type SlidePagesRequestPayload,
} from '../../../services/officeService'
import { saveBlob } from '../../../services/fileSave'
import type { ImportedSlides } from '../../../services/officeSlideImport'
import type { SlideDeckSnapshot, SlideChartElement, SlideImageElement, SlidePage, SlideShapeElement, SlideSmartArtElement, SlideTableElement, SlideTextElement } from '../../../types/office'
import { touchRecent } from '../../../services/officeRecent'
import { officeDraftKey } from '../../../services/officeDrafts'
import { flushSlideCache, readSlideCache, writeSlideCache } from '../../../services/slideCache'
import { openImage } from '../../../services/openImage'
import { fetchImage, searchImages } from '../../../services/imageService'
import { isTauri } from '../../../utils/isTauri'
import OfficeAiPanel from './OfficeAiPanel.vue'
import SlidePreview from './SlidePreview.vue'
import SlideRibbon from './SlideRibbon.vue'
import SlideShow from './SlideShow.vue'
import SlideTableEditor from './SlideTableEditor.vue'
import SlideChart from './SlideChart.vue'
import SlideChartEditor from './SlideChartEditor.vue'
import SlideSmartArt from './SlideSmartArt.vue'
import SlideSmartArtEditor from './SlideSmartArtEditor.vue'
import { imageCreditOf, pickBestImage, suggestImageQuery } from './deckImages'
import { CHART_PALETTE } from './chartModel'
import { smartartLayout } from './smartartModel'
import { layerOrderOf, orderedAssets, type SlideAsset } from './slideAssets'
import { measureTextHeight } from './slideQc'
import type { EditImage, ImageRequest } from './slideVisualPlan'
import type { CommitPageMeta, DeckDesignState } from '../../../types/slideDesign'
import type { SlideCreationHooks } from './useSlideCreation'
import type { SlideTheme } from './slideTheme'
import { slideFontFace, slideFontStack } from './slideTheme'

const CANVAS_WIDTH = 960
const CANVAS_HEIGHT = 540
const props = defineProps<{ docId: string; active: boolean; title: string; initialImport?: ImportedSlides }>()
const emit = defineEmits<{ home: []; import: [] }>()
const DECK_ID = `office-slide-${props.docId}`
const DECK_DRAFT_KEY = officeDraftKey('slide', props.docId)
const DECK_TITLE = props.title

interface SlideDeckDraft {
  version: 1
  slides: SlidePage[]
  activeSlideId: string
  updatedAt: number
  theme?: SlideTheme | null
  design?: DeckDesignState | null
  generation?: { runId: string; pageIds: string[] }
}

interface SlideAiPanelExpose {
  runSlideAction: (instruction: string) => Promise<void>
  focusPrompt: () => void
}

function isSlidePage(value: unknown): value is SlidePage {
  if (!value || typeof value !== 'object') return false
  const page = value as Partial<SlidePage>
  return (
    typeof page.id === 'string' &&
    typeof page.title === 'string' &&
    Array.isArray(page.elements)
  )
}

function describeError(error: unknown): string {
  const message = error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : error == null
        ? ''
        : String(error)
  return message.trim() || '未知错误'
}

function parseDeckDraft(raw: string): SlideDeckDraft {
  let parsed: Partial<SlideDeckDraft>
  try {
    parsed = JSON.parse(raw) as Partial<SlideDeckDraft>
  } catch (error) {
    throw new Error(`草稿内容不是有效的 JSON：${describeError(error)}`)
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.slides) ||
    parsed.slides.length === 0 ||
    !parsed.slides.every(isSlidePage) ||
    typeof parsed.activeSlideId !== 'string'
  ) {
    throw new Error('草稿内容格式无效或已损坏')
  }
  return parsed as SlideDeckDraft
}

const draftWriteChains = new Map<string, Promise<void>>()
let pendingDeckDraftWrites = 0
let deckDraftWriteError: unknown = null

/** 写入草稿快照；同一 key 的写入串行化，避免旧快照晚到覆盖新快照。 */
function persistDeckDraft(nextSlides: SlidePage[], nextActiveId: string, backupId?: string): Promise<boolean> {
  if (!backupId && props.initialImport) return Promise.resolve(false)
  if (restoring.value) return Promise.reject(new Error('草稿仍在恢复中，请稍候'))
  if (restoreError.value) return Promise.reject(new Error('草稿恢复失败，已停止写入以保护原稿'))
  let payload: string
  try {
    payload = JSON.stringify({
      version: 1,
      slides: nextSlides,
      activeSlideId: nextActiveId,
      updatedAt: Date.now(),
      theme: deckTheme.value,
      design: designState.value,
      generation: backupId ? undefined : generation,
    } satisfies SlideDeckDraft)
  } catch (error) {
    return Promise.reject(new Error(`草稿序列化失败：${describeError(error)}`))
  }
  const key = backupId ? officeDraftKey('slide', backupId) : DECK_DRAFT_KEY
  const isDeckDraft = key === DECK_DRAFT_KEY
  if (isDeckDraft) pendingDeckDraftWrites += 1
  const previous = draftWriteChains.get(key) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(async () => {
    try {
      await writeSlideCache(key, payload)
      await flushSlideCache(key)
      if (isDeckDraft) deckDraftWriteError = null
    } catch (error) {
      if (isDeckDraft) deckDraftWriteError = error
      throw error
    } finally {
      if (isDeckDraft) pendingDeckDraftWrites = Math.max(0, pendingDeckDraftWrites - 1)
    }
  })
  draftWriteChains.set(key, run)
  const cleanup = () => {
    if (draftWriteChains.get(key) === run) draftWriteChains.delete(key)
  }
  void run.then(cleanup, cleanup)
  return run.then(() => true)
}

const designState = ref<DeckDesignState | null>(null)
const restoring = ref(!props.initialImport)
const restoreError = ref<string | null>(null)
/** 服务端单调版本与最近一次已知的服务端页面 JSON（用于判断本地是否有未同步手工修改）。 */
let currentRevision = 0
let lastServerSlidesJson = ''
let deferredRemoteTimer: ReturnType<typeof setTimeout> | null = null

const toast = useMessage()
const exporting = ref(false)
const slides = ref<SlidePage[]>([])
const activeSlideId = ref('')
const selectedId = ref<string | null>(null)
const selectedImageId = ref<string | null>(null)
const selectedShapeId = ref<string | null>(null)
const selectedTableId = ref<string | null>(null)
const selectedChartId = ref<string | null>(null)
const selectedSmartArtId = ref<string | null>(null)
const editingId = ref<string | null>(null)
const editingTableId = ref<string | null>(null)
const editingChartId = ref<string | null>(null)
const editingSmartArtId = ref<string | null>(null)
const editingText = ref('')
const inlineRef = ref<HTMLTextAreaElement | null>(null)
const thumbnailWidth = 144

function thumbnailTitle(page: SlidePage) {
  return page.elements.find((item) => item.text.trim())?.text.trim() || '无标题'
}

const thumbListRef = ref<HTMLElement | null>(null)
const clipboardElement = ref<SlideTextElement | null>(null)
const aiPanelRef = ref<SlideAiPanelExpose | null>(null)
const canvasEl = ref<HTMLElement | null>(null)
const zoom = ref(64)
const autoFit = ref(true)
const MIN_ZOOM = 30
const MAX_ZOOM = 200
let canvasResizeObserver: ResizeObserver | null = null
const showNotes = ref(true)
const showOpen = ref(false)
const showIndex = ref(0)
const deckTheme = ref<SlideTheme | null>(null)
const autoImageBusy = ref(false)
const imageCache = new Map<string, HTMLImageElement>()
const imageVersion = ref(0)

function ensureImage(src: string | undefined): void {
  if (!src || imageCache.has(src)) return
  const image = new window.Image()
  image.onload = () => {
    imageCache.set(src, image)
    imageVersion.value += 1
  }
  image.onerror = () => undefined
  image.src = src
}

function ensureSlideImages(list: SlidePage[]): void {
  for (const slide of list) {
    for (const image of slide.images ?? []) ensureImage(image.src)
  }
}

function createText(overrides: Partial<SlideTextElement> = {}): SlideTextElement {
  return {
    id: createId('slide-text'),
    x: 80,
    y: 200,
    width: 560,
    text: '双击编辑文本',
    fontSize: 24,
    fill: '#171717',
    fontFamily: 'Arial',
    align: 'left',
    ...overrides,
  }
}

function createSlide(index: number): SlidePage {
  return {
    id: createId('slide'),
    title: `幻灯片 ${index}`,
    elements: [],
    background: deckTheme.value?.background ?? '#ffffff',
    notes: '',
  }
}

function init(): void {
  const first: SlidePage = {
    id: createId('slide'),
    title: '幻灯片 1',
    background: '#ffffff',
    notes: '',
    elements: [
      createText({
        x: 64,
        y: 56,
        width: 800,
        text: '点击编辑标题',
        fontSize: 42,
      }),
    ],
  }
  slides.value = [first]
  activeSlideId.value = first.id
  selectedId.value = first.elements[0]?.id ?? null
}

init()
function titleSnapshot(title: SlideTextElement): string {
  return JSON.stringify({ ...title, id: '' })
}
const initialTitle = titleSnapshot(slides.value[0].elements[0])
const hasContent = computed(() => {
  const page = slides.value[0]
  if (props.initialImport || slides.value.length !== 1 || page.notes || orderedAssets(page).length) return true
  if (page.background !== '#ffffff' || page.title !== '幻灯片 1') return true
  return page.elements.length > 1 || (page.elements.length === 1 && titleSnapshot(page.elements[0]) !== initialTitle)
})

/** 旧版本模板曾把「配图 / 图表区」等脚手架当正文渲染；加载时清掉，避免 Agent 误读 */
const SCAFFOLD_TEXTS = new Set([
  '配图 / 图表区',
  '示例 / 待补充',
  '汇报人：待补充 · 2026',
])

/** 仅识别旧版本机器自动写入的模板横幅行；用户自己输入的备注与真实图片引用一律保留。 */
function isLegacyMachineTemplateLine(line: string): boolean {
  return /^\s*模板来源：\s*ppt-master\b/i.test(line)
    || /skills[\\/]ppt-master[\\/]/i.test(line)
    || /github\.com\/hugohe3\/ppt-master/i.test(line)
}

function stripLegacyMachineNotes(notes: string | undefined): string {
  if (!notes) return ''
  return notes.split('\n').filter(line => !isLegacyMachineTemplateLine(line)).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

function stripScaffoldTexts(pages: SlidePage[]): void {
  for (const page of pages) {
    page.elements = page.elements.filter((element) => !SCAFFOLD_TEXTS.has(element.text.trim()))
    page.notes = stripLegacyMachineNotes(page.notes)
  }
}

// 恢复上次的 deck：离开首页再回来、或重开窗口都不丢内容。
// 草稿位于本地磁盘缓存，必须异步读取；setup 期不阻塞，在 onMounted 中先恢复再注册 deck。
let generation: SlideDeckDraft['generation'] = undefined
if (props.initialImport) {
  if (props.initialImport.slides.length) {
    slides.value = props.initialImport.slides
    activeSlideId.value = slides.value[0].id
  }
  selectedId.value = null
}
ensureSlideImages(slides.value)

const activeSlide = computed(
  () => slides.value.find((slide) => slide.id === activeSlideId.value) ?? slides.value[0],
)
const editingBlocked = computed(() => restoring.value || restoreError.value !== null)

const selectedElement = computed(
  () => activeSlide.value?.elements.find((element) => element.id === selectedId.value) ?? null,
)

const activeIndex = computed(() =>
  slides.value.findIndex((slide) => slide.id === activeSlideId.value),
)

const canPrev = computed(() => activeIndex.value > 0)
const canNext = computed(
  () => activeIndex.value >= 0 && activeIndex.value < slides.value.length - 1,
)

const editingElement = computed(
  () => activeSlide.value?.elements.find((element) => element.id === editingId.value) ?? null,
)

const selectedImage = computed(
  () => activeSlide.value?.images?.find((image) => image.id === selectedImageId.value) ?? null,
)

const selectedShape = computed(
  () => activeSlide.value?.shapes?.find((shape) => shape.id === selectedShapeId.value) ?? null,
)

const selectedTable = computed(
  () => activeSlide.value?.tables?.find((table) => table.id === selectedTableId.value) ?? null,
)

const selectedChart = computed(
  () => activeSlide.value?.charts?.find((chart) => chart.id === selectedChartId.value) ?? null,
)

const selectedSmartArt = computed(
  () =>
    activeSlide.value?.smartarts?.find((item) => item.id === selectedSmartArtId.value) ?? null,
)

const editingTable = computed(
  () => activeSlide.value?.tables?.find((table) => table.id === editingTableId.value) ?? null,
)

const editingChart = computed(
  () => activeSlide.value?.charts?.find((chart) => chart.id === editingChartId.value) ?? null,
)

const editingSmartArt = computed(
  () => activeSlide.value?.smartarts?.find((item) => item.id === editingSmartArtId.value) ?? null,
)

interface AssetBox {
  kind: 'image' | 'shape' | 'table' | 'chart' | 'smartart'
  item:
    | SlideImageElement
    | SlideShapeElement
    | SlideTableElement
    | SlideChartElement
    | SlideSmartArtElement
  x: number
  y: number
  width: number
  height: number
}

const selectedAssetBox = computed<AssetBox | null>(() => {
  const image = selectedImage.value
  if (image) {
    return { kind: 'image', item: image, x: image.x, y: image.y, width: image.width, height: image.height }
  }
  const shape = selectedShape.value
  if (shape) {
    return { kind: 'shape', item: shape, x: shape.x, y: shape.y, width: shape.width, height: shape.height }
  }
  const table = selectedTable.value
  if (table) {
    return { kind: 'table', item: table, x: table.x, y: table.y, width: table.width, height: table.height }
  }
  const chart = selectedChart.value
  if (chart) {
    return { kind: 'chart', item: chart, x: chart.x, y: chart.y, width: chart.width, height: chart.height }
  }
  const smartart = selectedSmartArt.value
  if (smartart) {
    return {
      kind: 'smartart',
      item: smartart,
      x: smartart.x,
      y: smartart.y,
      width: smartart.width,
      height: smartart.height,
    }
  }
  return null
})

const activeAssets = computed(() => orderedAssets(activeSlide.value))

function asShape(asset: SlideAsset): SlideShapeElement {
  return asset.item as SlideShapeElement
}

function asImage(asset: SlideAsset): SlideImageElement {
  return asset.item as SlideImageElement
}

function asTable(asset: SlideAsset): SlideTableElement {
  return asset.item as SlideTableElement
}

function asChart(asset: SlideAsset): SlideChartElement {
  return asset.item as SlideChartElement
}

function asSmartArt(asset: SlideAsset): SlideSmartArtElement {
  return asset.item as SlideSmartArtElement
}

function chartSelectionConfig(chart: SlideChartElement): Record<string, unknown> {
  return {
    x: chart.x - 2,
    y: chart.y - 2,
    width: chart.width + 4,
    height: chart.height + 4,
    stroke: '#185abd',
    strokeWidth: 2,
    dash: [6, 4],
    listening: false,
  }
}

function smartArtSelectionConfig(element: SlideSmartArtElement): Record<string, unknown> {
  return {
    x: element.x - 2,
    y: element.y - 2,
    width: element.width + 4,
    height: element.height + 4,
    stroke: '#185abd',
    strokeWidth: 2,
    dash: [6, 4],
    listening: false,
  }
}

function tableGroupConfig(table: SlideTableElement): Record<string, unknown> {
  return { x: table.x, y: table.y, draggable: true }
}

interface TableCellView {
  key: string
  rect: Record<string, unknown>
  text: Record<string, unknown>
}

function tableCellViews(table: SlideTableElement): TableCellView[] {
  const cols = Math.max(1, table.cols)
  const rows = Math.max(1, table.rows)
  const cellW = table.width / cols
  const cellH = table.height / rows
  const fontSize = table.fontSize ?? 14
  const fill = table.fill ?? '#ffffff'
  const textColor = table.textColor ?? '#1f2328'
  const borderColor = table.borderColor ?? '#d5dae1'
  const headerFill = table.headerFill ?? '#eef1f6'
  const headerTextColor = table.headerTextColor ?? textColor
  const views: TableCellView[] = []
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const isHeader = Boolean(table.header) && row === 0
      views.push({
        key: `${row}-${col}`,
        rect: {
          x: col * cellW,
          y: row * cellH,
          width: cellW,
          height: cellH,
          fill: isHeader ? headerFill : fill,
          stroke: borderColor,
          strokeWidth: 1,
        },
        text: {
          x: col * cellW + 6,
          y: row * cellH + 4,
          width: Math.max(8, cellW - 12),
          height: Math.max(8, cellH - 8),
          text: table.cells[row]?.[col] ?? '',
          fontSize,
          fill: isHeader ? headerTextColor : textColor,
          fontFamily: 'Arial, "Noto Sans SC", sans-serif',
          bold: isHeader,
          verticalAlign: 'middle',
          wrap: 'word',
        },
      })
    }
  }
  return views
}

function tableSelectionConfig(table: SlideTableElement): Record<string, unknown> {
  return {
    x: table.x - 2,
    y: table.y - 2,
    width: table.width + 4,
    height: table.height + 4,
    stroke: '#185abd',
    strokeWidth: 2,
    dash: [6, 4],
    listening: false,
  }
}

interface ResizeState {
  corner: 'nw' | 'ne' | 'sw' | 'se'
  startX: number
  startY: number
  startW: number
  startH: number
  pointerX: number
  pointerY: number
}

const resizeState = ref<ResizeState | null>(null)

function startResize(corner: ResizeState['corner'], event: PointerEvent): void {
  const box = selectedAssetBox.value
  if (!box) return
  resizeState.value = {
    corner,
    startX: box.x,
    startY: box.y,
    startW: box.width,
    startH: box.height,
    pointerX: event.clientX,
    pointerY: event.clientY,
  }
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', onResizeEnd, { once: true })
}

function onResizeMove(event: PointerEvent): void {
  const state = resizeState.value
  const box = selectedAssetBox.value
  if (!state || !box) return
  const dx = (event.clientX - state.pointerX) / scale.value
  const dy = (event.clientY - state.pointerY) / scale.value
  const minW = 32
  const minH =
    box.kind === 'shape' && (box.item as SlideShapeElement).kind === 'line' ? 2 : 32
  let x = state.startX
  let y = state.startY
  let width = state.startW
  let height = state.startH
  if (state.corner.includes('e')) width = Math.max(minW, state.startW + dx)
  if (state.corner.includes('s')) height = Math.max(minH, state.startH + dy)
  if (state.corner.includes('w')) {
    width = Math.max(minW, state.startW - dx)
    x = state.startX + (state.startW - width)
  }
  if (state.corner.includes('n')) {
    height = Math.max(minH, state.startH - dy)
    y = state.startY + (state.startH - height)
  }
  Object.assign(box.item, {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  })
}

function onResizeEnd(): void {
  resizeState.value = null
  window.removeEventListener('pointermove', onResizeMove)
}

const scale = computed(() => zoom.value / 100)
const zoomPercent = computed(() => Math.round(zoom.value))

// 默认按可用宽高的较小比例完整适配，四边各留至少 10px 并居中；不套用 30% 手动缩放下限，避免小窗口默认溢出。
function fitCanvasToViewport(): void {
  const container = canvasEl.value
  if (!container) return
  const styles = window.getComputedStyle(container)
  const horizontalPadding =
    (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0)
  const verticalPadding =
    (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0)
  const availableWidth = container.clientWidth - horizontalPadding
  const availableHeight = container.clientHeight - verticalPadding
  if (availableWidth <= 0 || availableHeight <= 0) return
  const fitted = Math.min(availableWidth / CANVAS_WIDTH, availableHeight / CANVAS_HEIGHT) * 100
  // 向下取 0.01% 避免小数取整误差让纸张超出可用区域而出现默认滚动条。
  zoom.value = Math.min(MAX_ZOOM, Math.max(0.01, Math.floor(fitted * 100) / 100))
}

function handleCanvasResize(): void {
  if (autoFit.value) fitCanvasToViewport()
}

function restoreAutoFit(): void {
  autoFit.value = true
  fitCanvasToViewport()
  void nextTick(() => {
    const container = canvasEl.value
    if (!container) return
    container.scrollLeft = 0
    container.scrollTop = 0
  })
}

function applyManualZoom(next: number): void {
  autoFit.value = false
  zoom.value = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next)))
}

function onZoomInput(event: Event): void {
  applyManualZoom(Number((event.target as HTMLInputElement).value))
}

const stageConfig = computed(() => ({
  width: CANVAS_WIDTH * scale.value,
  height: CANVAS_HEIGHT * scale.value,
  scaleX: scale.value,
  scaleY: scale.value,
}))

const backgroundConfig = computed(() => ({
  x: 0,
  y: 0,
  width: CANVAS_WIDTH,
  height: CANVAS_HEIGHT,
  fill: activeSlide.value?.background || '#ffffff',
  listening: false,
}))

const slideWrapperStyle = computed(() => ({
  width: `${CANVAS_WIDTH * scale.value}px`,
  height: `${CANVAS_HEIGHT * scale.value}px`,
}))

const inlineStyle = computed(() => {
  const element = editingElement.value
  if (!element) return {}
  const lines = estimateLines(element)
  return {
    left: `${element.x * scale.value}px`,
    top: `${element.y * scale.value}px`,
    width: `${element.width * scale.value}px`,
    minHeight: `${Math.max(36, element.fontSize * 1.35 * lines * scale.value)}px`,
    fontSize: `${element.fontSize * scale.value}px`,
    fontFamily: element.fontFamily || 'Arial, "Noto Sans SC", sans-serif',
    fontWeight: element.bold ? '700' : '400',
    fontStyle: element.italic ? 'italic' : 'normal',
    textDecoration: element.underline ? 'underline' : 'none',
    textAlign: element.align ?? 'left',
    color: element.fill,
  }
})

function estimateLines(element: SlideTextElement): number {
  const charsPerLine = Math.max(1, Math.floor(element.width / (element.fontSize * 0.95)))
  return Math.max(1, Math.ceil(element.text.length / charsPerLine))
}

function estimateElementHeight(element: SlideTextElement): number {
  return element.fontSize * 1.25 * estimateLines(element) + 8
}

function selectionConfig(element: SlideTextElement) {
  return boxSelectionConfig(element.x, element.y, element.width, estimateElementHeight(element))
}

function boxSelectionConfig(x: number, y: number, width: number, height: number) {
  return {
    x: x - 4,
    y: y - 4,
    width: width + 8,
    height: height + 8,
    stroke: '#185abd',
    strokeWidth: 1,
    dash: [4, 3],
    fill: 'rgba(24, 90, 189, 0.04)',
    listening: false,
  }
}

function imageSelectionConfig(image: SlideImageElement) {
  return boxSelectionConfig(image.x, image.y, image.width, image.height)
}

function imageConfig(image: SlideImageElement): Record<string, unknown> {
  void imageVersion.value
  const cached = imageCache.get(image.src)
  let crop: Record<string, number> | undefined
  let x = image.x
  let y = image.y
  let width = image.width
  let height = image.height
  if (cached && cached.naturalWidth > 0 && cached.naturalHeight > 0) {
    if (image.fit === 'contain') {
      // no-crop 完整展示：不裁像素，按原比例等比缩进画框居中
      const s = Math.min(image.width / cached.naturalWidth, image.height / cached.naturalHeight)
      width = cached.naturalWidth * s
      height = cached.naturalHeight * s
      x = image.x + (image.width - width) / 2
      y = image.y + (image.height - height) / 2
    } else {
      const cover = Math.max(image.width / cached.naturalWidth, image.height / cached.naturalHeight)
      const cropWidth = image.width / cover
      const cropHeight = image.height / cover
      crop = {
        x: (cached.naturalWidth - cropWidth) / 2,
        y: (cached.naturalHeight - cropHeight) / 2,
        width: cropWidth,
        height: cropHeight,
      }
    }
  }
  return {
    x,
    y,
    width,
    height,
    image: cached,
    crop,
    opacity: image.opacity ?? 1,
    draggable: true,
  }
}

function shapeSelectionConfig(shape: SlideShapeElement) {
  return boxSelectionConfig(shape.x, shape.y, shape.width, shape.height)
}

function shapeConfig(shape: SlideShapeElement): Record<string, unknown> {
  const stroke = shape.stroke
    ? { stroke: shape.stroke, strokeWidth: shape.strokeWidth ?? 1 }
    : {}
  if (shape.kind === 'ellipse') {
    return {
      x: shape.x + shape.width / 2,
      y: shape.y + shape.height / 2,
      radiusX: shape.width / 2,
      radiusY: shape.height / 2,
      fill: shape.fill,
      ...stroke,
      opacity: shape.opacity ?? 1,
      draggable: true,
    }
  }
  if (shape.kind === 'line') {
    return {
      x: shape.x,
      y: shape.y + shape.height / 2,
      points: [0, 0, shape.width, 0],
      stroke: shape.stroke || shape.fill,
      strokeWidth: shape.strokeWidth ?? 2,
      hitStrokeWidth: 12,
      opacity: shape.opacity ?? 1,
      draggable: true,
    }
  }
  return {
    x: shape.x,
    y: shape.y,
    width: shape.width,
    height: shape.height,
    fill: shape.fill,
    ...stroke,
    opacity: shape.opacity ?? 1,
    ...(shape.kind === 'roundRect' ? { cornerRadius: shape.radius ?? 12 } : {}),
    draggable: true,
  }
}

function textConfig(element: SlideTextElement): Record<string, unknown> {
  const fontStyle = [element.bold ? 'bold' : '', element.italic ? 'italic' : '']
    .filter(Boolean)
    .join(' ')
  return {
    x: element.x,
    y: element.y,
    width: element.width,
    text: element.text,
    fontSize: element.fontSize,
    fill: element.fill,
    fontFamily: element.fontFamily || 'Arial, "Noto Sans SC", sans-serif',
    fontStyle: fontStyle || 'normal',
    textDecoration: element.underline ? 'underline' : '',
    align: element.align ?? 'left',
    lineHeight: 1.25,
    draggable: true,
  }
}

let syncTimer: ReturnType<typeof setTimeout> | null = null
let unlistenSlides: (() => void) | null = null
let disposed = false
let restoringInFlight: Promise<boolean> | null = null
let deckSessionStarted = false

function fileSnapshot(): string {
  return JSON.stringify(slides.value)
}
let fileBaseline = props.initialImport ? fileSnapshot() : ''

async function restoreDeckDraft(): Promise<boolean> {
  if (props.initialImport) return true
  restoring.value = true
  restoreError.value = null
  const task = (async (): Promise<boolean> => {
    try {
      const raw = await readSlideCache(DECK_DRAFT_KEY)
      if (disposed) return false
      if (raw !== null) {
        const restored = parseDeckDraft(raw)
        stripScaffoldTexts(restored.slides)
        slides.value = restored.slides
        activeSlideId.value = restored.activeSlideId
        designState.value = restored.design ?? null
        deckTheme.value = designState.value?.style.theme ?? restored.theme ?? null
        generation = restored.generation
        selectedId.value = null
        ensureSlideImages(slides.value)
        // 让本次恢复触发的深度 watcher 在恢复态内执行完，避免把刚恢复的草稿当成新改动回写。
        await nextTick()
      }
      return true
    } catch (error) {
      if (!disposed) {
        restoreError.value = describeError(error)
        toast.error(`草稿恢复失败：${restoreError.value}。已停止编辑以避免覆盖原稿`)
      }
      return false
    } finally {
      if (!disposed) restoring.value = false
    }
  })()
  restoringInFlight = task
  const clearTask = () => {
    if (restoringInFlight === task) restoringInFlight = null
  }
  void task.then(clearTask, clearTask)
  return task
}

async function retryRestore(): Promise<void> {
  if (restoring.value) return
  restoreError.value = null
  restoring.value = true
  const restored = await restoreDeckDraft()
  if (!disposed && restored) await setupDeckSession()
}

async function saveNow(exported = false): Promise<boolean> {
  if (props.initialImport) return exportPptx()
  if (restoring.value && restoringInFlight) await restoringInFlight
  if (restoring.value) {
    toast.warning('草稿仍在恢复中，请稍候再保存')
    return false
  }
  if (restoreError.value) {
    toast.error('草稿恢复失败，未保存以避免覆盖原稿')
    return false
  }
  try {
    const persisted = await persistDeckDraft(slides.value, activeSlideId.value)
    const saved = persisted && touchRecent('slide', DECK_TITLE, props.docId, true)
    if (saved) toast.success(exported ? '已导出 PPT' : '演示文稿已保存')
    else toast.error('保存失败，请检查本地空间或导出文件')
    return saved
  } catch (error) {
    toast.error(`保存失败，请检查本地空间或导出文件：${describeError(error)}`)
    return false
  }
}

function hasUnsavedChanges(): boolean {
  if (props.initialImport) return !!fileBaseline && fileBaseline !== fileSnapshot()
  return !!syncTimer || pendingDeckDraftWrites > 0 || deckDraftWriteError !== null
}
defineExpose({ saveNow, flushDraft, hasChanges: hasUnsavedChanges })

async function syncDeck(): Promise<boolean> {
  syncTimer = null
  if (!props.initialImport && (restoring.value || restoreError.value)) return false
  const nextSlides = slides.value
  const nextActiveId = activeSlideId.value
  void updateSlideDeck(DECK_ID, nextSlides, nextActiveId).then(snap => {
    if (snap) {
      currentRevision = snap.revision ?? currentRevision
      lastServerSlidesJson = JSON.stringify(snap.slides)
    }
  }).catch(() => undefined)
  try {
    await persistDeckDraft(nextSlides, nextActiveId)
    if (!props.initialImport) touchRecent('slide', DECK_TITLE, props.docId)
    return true
  } catch (error) {
    toast.error(`保存失败，请检查本地空间或导出文件：${describeError(error)}`)
    return false
  }
}

function scheduleSync(): void {
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => { void syncDeck() }, 400)
}

function isEditingPage(): boolean {
  return !!(editingId.value || editingTableId.value || editingChartId.value || editingSmartArtId.value)
}

/** 撤销以主进程的页面为基准，必须先把防抖窗口里的手工编辑同步过去；立即应用返回快照并防止覆盖目标页手工改动。 */
async function undoPages(): Promise<void> {
  if (disposed || !props.active || isEditingPage()) throw new Error('请先完成当前编辑再撤销')
  if (restoring.value) throw new Error('草稿仍在恢复中，请稍候')
  if (restoreError.value) throw new Error('草稿恢复失败，已停止操作以保护原稿')
  const before = fileSnapshot()
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = null
  }
  if (!props.initialImport) {
    try {
      await persistDeckDraft(slides.value, activeSlideId.value)
    } catch (error) {
      throw new Error(`无法保存当前编辑，未撤销：${describeError(error)}`)
    }
  }
  const synced = await updateSlideDeck(DECK_ID, slides.value, activeSlideId.value)
  if (synced) {
    currentRevision = synced.revision ?? currentRevision
    lastServerSlidesJson = JSON.stringify(synced.slides)
  }
  if (disposed || !props.active || isEditingPage() || before !== fileSnapshot()) {
    throw new Error('页面已改变，请核对后重试')
  }
  const undone = await undoSlideDeck(DECK_ID)
  if (undone) await applyRemoteDeck(undone)
}

function isDeckDesignState(value: unknown): value is DeckDesignState {
  if (!value || typeof value !== 'object') return false
  const v = value as Partial<DeckDesignState>
  return Boolean(v.style && v.style.theme && typeof v.style.theme.background === 'string' && v.provenance)
}

function refreshUsedLayoutsFromPages(list: SlidePage[]): void {
  if (!designState.value) return
  const used = list.map(p => p.design?.layoutRef).filter((id): id is string => Boolean(id))
  designState.value = { ...designState.value, usedCompositions: used, updatedAt: Date.now() }
}

async function applyRemoteDeck(snapshot: SlideDeckSnapshot): Promise<void> {
  if (snapshot.deckId !== DECK_ID) return
  if (restoring.value || restoreError.value) return
  currentRevision = Math.max(currentRevision, snapshot.revision ?? 0)
  if (snapshot.design && isDeckDesignState(snapshot.design)) {
    designState.value = snapshot.design
  }
  // 正在内联编辑文字/表格/图表时绝不覆盖未提交的手工输入，稍后重试应用远端快照。
  if (isEditingPage()) {
    if (deferredRemoteTimer) clearTimeout(deferredRemoteTimer)
    deferredRemoteTimer = setTimeout(() => {
      deferredRemoteTimer = null
      if (!disposed && !isEditingPage()) void applyRemoteDeck(snapshot).catch(() => undefined)
    }, 500)
    return
  }
  const nextSlidesJson = JSON.stringify(snapshot.slides)
  lastServerSlidesJson = nextSlidesJson
  if (nextSlidesJson === JSON.stringify(slides.value) && snapshot.activeSlideId === activeSlideId.value) {
    refreshUsedLayoutsFromPages(snapshot.slides)
    return
  }
  const knownIds = new Set(slides.value.map(page => page.id))
  const themeToApply = designState.value?.style.theme ?? deckTheme.value
  if (themeToApply) {
    applyThemeToRemoteWithTheme(snapshot.slides.filter(page => !knownIds.has(page.id) && !page.design?.layoutRef), themeToApply)
  }
  // 抑制本地深度 watcher 把远端回执再当作手工修改回写 Rust（消除 400ms 防抖回声）。
  acknowledged = nextSlidesJson
  slides.value = snapshot.slides
  activeSlideId.value = snapshot.slides.some(p => p.id === snapshot.activeSlideId)
    ? snapshot.activeSlideId
    : (snapshot.slides[0]?.id ?? '')
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedTableId.value = null
  selectedChartId.value = null
  selectedSmartArtId.value = null
  editingId.value = null
  editingTableId.value = null
  editingChartId.value = null
  editingSmartArtId.value = null
  ensureSlideImages(snapshot.slides)
  refreshUsedLayoutsFromPages(snapshot.slides)
  try {
    await persistDeckDraft(snapshot.slides, activeSlideId.value)
    if (!props.initialImport) touchRecent('slide', DECK_TITLE, props.docId)
  } catch (error) {
    toast.warning(`远端文稿已更新，但本地草稿保存失败：${describeError(error)}。请及时导出`)
    throw error
  }
}

let acknowledged: string | undefined
watch([slides, activeSlideId], () => {
  // 恢复期间不得把默认空页或尚未恢复完成的中间状态写回草稿。
  if (restoring.value || restoreError.value) return
  // 已收到原生回执并同步草稿，避免防抖重复同步把后台标签切为活动文稿。
  const saved = acknowledged
  acknowledged = undefined
  if (saved !== undefined && saved === fileSnapshot()) return
  scheduleSync()
}, { deep: true })

watch([activeSlideId, () => slides.value.length], async () => {
  await nextTick()
  thumbListRef.value?.querySelector<HTMLElement>('.thumb.active')?.scrollIntoView({ block: 'nearest' })
})

async function setupDeckSession(): Promise<void> {
  if (deckSessionStarted || disposed) return
  deckSessionStarted = true
  try {
    // 先订阅事件再注册快照，闭合挂载窗口内漏掉 MCP 事件的时间差。
    unlistenSlides = await onSlideDeckUpdated(snapshot => { void applyRemoteDeck(snapshot).catch(() => undefined) })
    if (disposed) {
      unlistenSlides?.()
      unlistenSlides = null
      return
    }
    const registered = await registerSlideDeck(DECK_ID, slides.value, activeSlideId.value).catch(() => null)
    if (disposed) {
      unlistenSlides?.()
      unlistenSlides = null
      return
    }
    if (registered) {
      currentRevision = registered.revision ?? 0
      lastServerSlidesJson = JSON.stringify(registered.slides)
      if (!designState.value && registered.design && isDeckDesignState(registered.design)) {
        designState.value = registered.design
        deckTheme.value = designState.value.style.theme
      }
    } else {
      lastServerSlidesJson = JSON.stringify(slides.value)
    }
    if (designState.value) void saveSlideDesign(DECK_ID, designState.value).catch(() => undefined)
    void activateSlideDeck(DECK_ID).catch(() => undefined)
    if (!props.initialImport) touchRecent('slide', DECK_TITLE, props.docId)
    window.addEventListener('beforeunload', flushDeck)
    window.addEventListener('keydown', onKeydown)
    canvasEl.value?.addEventListener('wheel', onCanvasWheel, { passive: false })
  } catch (error) {
    if (!disposed) toast.error(`初始化演示文稿失败：${describeError(error)}`)
  }
}

onMounted(async () => {
  fitCanvasToViewport()
  window.addEventListener('resize', handleCanvasResize)
  if (canvasEl.value && typeof ResizeObserver !== 'undefined') {
    canvasResizeObserver = new ResizeObserver(handleCanvasResize)
    canvasResizeObserver.observe(canvasEl.value)
  }
  if (!props.initialImport) {
    const restored = await restoreDeckDraft()
    if (disposed || !restored) return
  }
  await setupDeckSession()
})

watch(() => props.active, (activeNow, wasActive) => {
  if (activeNow && !wasActive && !disposed && !restoring.value && !restoreError.value) {
    void activateSlideDeck(DECK_ID).catch(() => undefined)
  }
})

function flushDeck(): void {
  // 防抖窗口里的最后一次改动先落盘再卸载
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = null
    void syncDeck()
  }
}

async function flushDraft(): Promise<boolean> {
  if (props.initialImport) return true
  if (restoring.value && restoringInFlight) await restoringInFlight
  if (restoring.value) {
    toast.warning('草稿仍在恢复中，请稍候再保存')
    return false
  }
  if (restoreError.value) {
    toast.error('草稿恢复失败，未保存以避免覆盖原稿')
    return false
  }
  try {
    if (syncTimer) {
      clearTimeout(syncTimer)
      syncTimer = null
      return await syncDeck()
    }
    const pendingWrite = draftWriteChains.get(DECK_DRAFT_KEY)
    if (pendingWrite) await pendingWrite
    if (deckDraftWriteError) {
      await persistDeckDraft(slides.value, activeSlideId.value)
      touchRecent('slide', DECK_TITLE, props.docId)
    }
    return true
  } catch (error) {
    toast.error(`保存失败，请检查本地空间或导出文件：${describeError(error)}`)
    return false
  }
}

onBeforeUnmount(() => {
  disposed = true
  if (deferredRemoteTimer) {
    clearTimeout(deferredRemoteTimer)
    deferredRemoteTimer = null
  }
  window.removeEventListener('beforeunload', flushDeck)
  flushDeck()
  unlistenSlides?.()
  unlistenSlides = null
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('resize', handleCanvasResize)
  canvasResizeObserver?.disconnect()
  canvasResizeObserver = null
  canvasEl.value?.removeEventListener('wheel', onCanvasWheel)
})

function setZoom(next: number): void {
  applyManualZoom(next)
}

/** Ctrl + 滚轮缩放画布；缩放锚定在鼠标位置，避免滚动条跳走 */
function onCanvasWheel(event: WheelEvent): void {
  if (!event.ctrlKey) return
  const container = canvasEl.value
  if (!container) return
  event.preventDefault()
  const previous = zoom.value
  const next = Math.min(
    MAX_ZOOM,
    Math.max(MIN_ZOOM, Math.round(previous + (event.deltaY > 0 ? -8 : 8))),
  )
  if (next === previous) return
  autoFit.value = false
  const rect = container.getBoundingClientRect()
  const pointerX = event.clientX - rect.left
  const pointerY = event.clientY - rect.top
  const contentX = pointerX + container.scrollLeft
  const contentY = pointerY + container.scrollTop
  const ratio = next / previous
  zoom.value = next
  void nextTick(() => {
    container.scrollLeft = contentX * ratio - pointerX
    container.scrollTop = contentY * ratio - pointerY
  })
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.active) return
  if (restoring.value || restoreError.value) return
  if (showOpen.value) return
  if (event.key !== 'Delete' && event.key !== 'Backspace') return
  const target = event.target as HTMLElement | null
  if (target && ['INPUT', 'TEXTAREA'].includes(target.tagName)) return
  if (!selectedId.value && !selectedImageId.value && !selectedShapeId.value && !selectedTableId.value && !selectedChartId.value && !selectedSmartArtId.value) return
  event.preventDefault()
  removeSelected()
}

function selectElement(id: string): void {
  if (editingId.value && editingId.value !== id) commitEdit()
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedTableId.value = null
  selectedChartId.value = null
  selectedSmartArtId.value = null
  selectedId.value = id
}

function selectImage(id: string): void {
  commitEdit()
  selectedId.value = null
  selectedShapeId.value = null
  selectedTableId.value = null
  selectedChartId.value = null
  selectedSmartArtId.value = null
  selectedImageId.value = id
}

function selectShape(id: string): void {
  commitEdit()
  selectedId.value = null
  selectedImageId.value = null
  selectedTableId.value = null
  selectedChartId.value = null
  selectedSmartArtId.value = null
  selectedShapeId.value = id
}

function selectTable(id: string): void {
  commitEdit()
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedChartId.value = null
  selectedSmartArtId.value = null
  selectedTableId.value = id
}

function selectChart(id: string): void {
  commitEdit()
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedTableId.value = null
  selectedSmartArtId.value = null
  selectedChartId.value = id
}

function selectSmartArt(id: string): void {
  commitEdit()
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedTableId.value = null
  selectedChartId.value = null
  selectedSmartArtId.value = id
}

function onShapeDragEnd(shape: SlideShapeElement, event: unknown): void {
  const target = (event as { target?: { x?: () => number; y?: () => number } }).target
  if (!target?.x || !target.y) return
  if (shape.kind === 'ellipse') {
    shape.x = Math.round(target.x() - shape.width / 2)
    shape.y = Math.round(target.y() - shape.height / 2)
    return
  }
  if (shape.kind === 'line') {
    shape.x = Math.round(target.x())
    shape.y = Math.round(target.y() - shape.height / 2)
    return
  }
  shape.x = Math.round(target.x())
  shape.y = Math.round(target.y())
}

function onImageDragEnd(image: SlideImageElement, event: unknown): void {
  const target = (event as { target?: { x?: () => number; y?: () => number } }).target
  if (!target?.x || !target.y) return
  image.x = Math.round(target.x())
  image.y = Math.round(target.y())
}

function onTableDragEnd(table: SlideTableElement, event: unknown): void {
  const target = (event as { target?: { x?: () => number; y?: () => number } }).target
  if (!target?.x || !target.y) return
  table.x = Math.round(target.x())
  table.y = Math.round(target.y())
}

function onChartDragEnd(chart: SlideChartElement, event: unknown): void {
  const target = (event as { target?: { x?: () => number; y?: () => number } }).target
  if (!target?.x || !target.y) return
  chart.x = Math.round(target.x())
  chart.y = Math.round(target.y())
}

function onSmartArtDragEnd(element: SlideSmartArtElement, event: unknown): void {
  const target = (event as { target?: { x?: () => number; y?: () => number } }).target
  if (!target?.x || !target.y) return
  element.x = Math.round(target.x())
  element.y = Math.round(target.y())
}

function onDragEnd(element: SlideTextElement, event: unknown): void {
  const target = (event as { target?: { x?: () => number; y?: () => number } }).target
  if (!target?.x || !target.y) return
  element.x = Math.round(target.x())
  element.y = Math.round(target.y())
}

function addText(): void {
  const slide = activeSlide.value
  if (!slide) return
  const element = createText()
  slide.elements.push(element)
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedId.value = element.id
  beginEdit(element)
}

function insertShape(kind: SlideShapeElement['kind']): void {
  const slide = activeSlide.value
  if (!slide) return
  const width = kind === 'line' ? 360 : 320
  const height = kind === 'line' ? 2 : 180
  const shape: SlideShapeElement = {
    id: createId('slide-shape'),
    kind,
    x: Math.round((CANVAS_WIDTH - width) / 2),
    y: Math.round((CANVAS_HEIGHT - height) / 2),
    width,
    height,
    fill: deckTheme.value?.accent ?? '#185abd',
    stroke: kind === 'line' ? (deckTheme.value?.accent ?? '#185abd') : '#ffffff',
    strokeWidth: kind === 'line' ? 2 : 1,
    radius: 12,
  }
  const order = layerOrderOf(slide)
  slide.shapes = [...(slide.shapes ?? []), shape]
  slide.layerOrder = [...order, shape.id]
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = shape.id
  selectedTableId.value = null
}

function insertTable(rows: number, cols: number): void {
  const slide = activeSlide.value
  if (!slide) return
  const safeRows = Math.min(12, Math.max(2, Math.round(rows)))
  const safeCols = Math.min(8, Math.max(1, Math.round(cols)))
  const width = Math.min(720, safeCols * 150)
  const height = Math.min(360, safeRows * 38)
  const headerRow = Array.from({ length: safeCols }, (_, index) => `列 ${index + 1}`)
  const bodyRows = Array.from({ length: safeRows - 1 }, () =>
    Array.from({ length: safeCols }, () => ''),
  )
  const table: SlideTableElement = {
    id: createId('slide-table'),
    x: Math.round((CANVAS_WIDTH - width) / 2),
    y: Math.round((CANVAS_HEIGHT - height) / 2),
    width,
    height,
    rows: safeRows,
    cols: safeCols,
    cells: [headerRow, ...bodyRows],
    header: true,
    fontSize: 14,
    fill: '#ffffff',
    textColor: '#1f2328',
    borderColor: '#d5dae1',
    headerFill: '#eef1f6',
    headerTextColor: '#1f2328',
  }
  const order = layerOrderOf(slide)
  slide.tables = [...(slide.tables ?? []), table]
  slide.layerOrder = [...order, table.id]
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedTableId.value = table.id
}

function editTable(id: string): void {
  if (!activeSlide.value?.tables?.some((table) => table.id === id)) return
  editingTableId.value = id
  selectedTableId.value = id
}

function saveTableEdit(cells: string[][], header: boolean): void {
  const table = editingTable.value
  editingTableId.value = null
  if (!table) return
  table.cells = cells
  table.rows = cells.length
  table.cols = Math.max(1, ...cells.map((row) => row.length))
  table.header = header
}

function toggleTableHeader(event: Event): void {
  if (!selectedTable.value) return
  selectedTable.value.header = (event.target as HTMLInputElement).checked
}

function insertChart(kind: SlideChartElement['kind']): void {
  const slide = activeSlide.value
  if (!slide) return
  const width = 620
  const height = 340
  const chart: SlideChartElement = {
    id: createId('slide-chart'),
    x: Math.round((CANVAS_WIDTH - width) / 2),
    y: Math.round((CANVAS_HEIGHT - height) / 2),
    width,
    height,
    kind,
    title: '季度数据',
    categories: ['Q1', 'Q2', 'Q3', 'Q4'],
    series: [
      { name: '收入', values: [120, 150, 180, 210] },
      { name: '成本', values: [80, 95, 110, 130] },
    ],
    background: '#ffffff',
    textColor: '#1f2328',
    axisColor: '#8a8f99',
    fontSize: 13,
    legend: true,
    stacked: false,
    showValues: false,
  }
  const order = layerOrderOf(slide)
  slide.charts = [...(slide.charts ?? []), chart]
  slide.layerOrder = [...order, chart.id]
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedTableId.value = null
  selectedChartId.value = chart.id
}

function editChart(id: string): void {
  if (!activeSlide.value?.charts?.some((chart) => chart.id === id)) return
  editingChartId.value = id
  selectedChartId.value = id
}

function saveChart(payload: {
  kind: SlideChartElement['kind']
  title: string
  legend: boolean
  stacked: boolean
  showValues: boolean
  categories: string[]
  series: SlideChartElement['series']
}): void {
  const chart = editingChart.value
  editingChartId.value = null
  if (!chart) return
  chart.kind = payload.kind
  chart.title = payload.title
  chart.legend = payload.legend
  chart.stacked = payload.stacked
  chart.showValues = payload.showValues
  chart.categories = payload.categories
  chart.series = payload.series
}

const SMARTART_DEFAULTS: Record<SlideSmartArtElement['kind'], SlideSmartArtElement['nodes']> = {
  process: [{ title: '需求' }, { title: '方案' }, { title: '开发' }, { title: '上线' }],
  cycle: [{ title: '计划' }, { title: '执行' }, { title: '检查' }, { title: '改进' }],
  hierarchy: [{ title: '目标' }, { title: '产品' }, { title: '研发' }, { title: '运营' }],
  list: [
    { title: '背景', desc: '为什么做这件事' },
    { title: '目标', desc: '希望达成的结果' },
    { title: '行动', desc: '接下来怎么做' },
  ],
}

function insertSmartArt(kind: SlideSmartArtElement['kind']): void {
  const slide = activeSlide.value
  if (!slide) return
  const width = 660
  const height = 300
  const element: SlideSmartArtElement = {
    id: createId('slide-smartart'),
    x: Math.round((CANVAS_WIDTH - width) / 2),
    y: Math.round((CANVAS_HEIGHT - height) / 2),
    width,
    height,
    kind,
    nodes: SMARTART_DEFAULTS[kind].map((node) => ({ ...node })),
    fontSize: 14,
  }
  const order = layerOrderOf(slide)
  slide.smartarts = [...(slide.smartarts ?? []), element]
  slide.layerOrder = [...order, element.id]
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedTableId.value = null
  selectedChartId.value = null
  selectedSmartArtId.value = element.id
}

function editSmartArt(id: string): void {
  if (!activeSlide.value?.smartarts?.some((item) => item.id === id)) return
  editingSmartArtId.value = id
  selectedSmartArtId.value = id
}

function saveSmartArt(payload: {
  kind: SlideSmartArtElement['kind']
  nodes: SlideSmartArtElement['nodes']
}): void {
  const element = editingSmartArt.value
  editingSmartArtId.value = null
  if (!element) return
  element.kind = payload.kind
  element.nodes = payload.nodes
}

/** 依次尝试大、中、小图，优先放在指定侧。背景装饰允许叠放，正文与数据不可被盖住。 */
function imagePlacement(page: SlidePage, ratio: number, side?: ImageRequest['side']) {
  // 全幅背景照片允许新插图叠加在其上方（layerOrder 保证在背景图之上、文字之下），内容图与文字/数据仍不可遮挡。
  const foregroundImages = (page.images ?? []).filter(im =>
    im.width * im.height < 0.8 * CANVAS_WIDTH * CANVAS_HEIGHT || im.x > 20 || im.y > 20,
  )
  const occupied = [
    ...page.elements.filter(el => el.text.trim()).map(el => ({ ...el, height: measureTextHeight(el) })),
    ...foregroundImages, ...(page.tables ?? []), ...(page.charts ?? []), ...(page.smartarts ?? []),
  ]
  for (const size of [360, 280, 210, 150, 108]) {
    const width = Math.min(size, size * ratio)
    const height = width / ratio
    for (const edge of side ? [side] : ['right', 'left']) {
      const x = edge === 'left' ? 36 : CANVAS_WIDTH - 36 - width
      for (const y of [(CANVAS_HEIGHT - height) / 2, CANVAS_HEIGHT - height - 24, 24,
        ...occupied.map(box => box.y + box.height + 14)]) {
        if (y + height > CANVAS_HEIGHT - 12) continue
        if (!occupied.some(box => x < box.x + box.width + 8 && x + width + 8 > box.x &&
          y < box.y + box.height + 8 && y + height + 8 > box.y)) return { x, y, width, height }
      }
    }
  }
  throw new Error('页面没有足够留白，请先调整版式或指定替换已有图片。')
}

const editImage: EditImage = async (request) => {
  if (restoring.value) throw new Error('草稿仍在恢复中，请稍候')
  if (restoreError.value) throw new Error('草稿恢复失败，已停止操作以保护原稿')
  const index = request.index ?? slides.value.findIndex(page => page.id === activeSlideId.value)
  const page = slides.value[index]
  if (!page || !props.active || disposed) throw new Error('找不到目标页，请核对页码')
  if (isEditingPage()) throw new Error('请先完成当前编辑再配图')
  const before = fileSnapshot()
  const images = [...(page.images ?? [])]
  const imageIndex = request.imageIndex ?? 0
  const previous = request.op === 'add' ? undefined : images[imageIndex]
  if (request.op !== 'add') {
    if (!previous) throw new Error('目标页没有这张图片，请核对图片序号')
    if (request.imageIndex == null && images.length > 1) throw new Error('该页有多张图片，请指定第几张。')
  }
  const order = layerOrderOf(page)
  if (request.op === 'delete') {
    const [removed] = images.splice(imageIndex, 1)
    const layer = order.indexOf(removed.id)
    if (layer >= 0) order.splice(layer, 1)
  } else {
    const asset = await request.load(page.elements[0]?.text || page.title)
    if (!asset) throw new Error('没有找到合适的图片，已保留原页面。')
    if (!/^data:image\/(png|jpe?g|webp|gif|bmp);base64,/i.test(asset.src)) throw new Error('不支持的图片格式')
    const image = new window.Image()
    image.src = asset.src
    await image.decode()
    const ratio = image.naturalWidth / image.naturalHeight
    if (!Number.isFinite(ratio) || ratio <= 0) throw new Error('图片尺寸无效')
    if (previous) {
      const width = Math.min(previous.width, previous.height * ratio)
      const height = width / ratio
      images[imageIndex] = { ...previous, src: asset.src, credit: asset.credit, width, height,
        x: previous.x + (previous.width - width) / 2, y: previous.y + (previous.height - height) / 2 }
    } else {
      const id = createId('slide-image')
      images.push({ id, src: asset.src, credit: asset.credit, ...imagePlacement(page, ratio, request.side) })
      order.push(id)
    }
  }
  if (disposed || !props.active || before !== fileSnapshot() || isEditingPage() ||
    (request.index == null && page.id !== activeSlideId.value)) {
    throw new Error('等待配图时画布发生变化，已保留手工修改。')
  }
  const notes = previous?.credit && !images.some(image => image.credit === previous.credit)
    ? page.notes?.split('\n').filter(line => line !== '图片来源：' + previous.credit)
      .map(line => line.replace('；图片来源：' + previous.credit, '')).join('\n')
    : page.notes
  const next = { ...page, images, layerOrder: order, notes }
  await submitPage(next, index, slides.value)
}

async function insertImage(): Promise<void> {
  const slide = activeSlide.value
  if (!slide) return
  try {
    const picked = await openImage()
    if (!picked) return
    const size = await new Promise<{ width: number; height: number }>((resolve) => {
      const image = new window.Image()
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
      image.onerror = () => resolve({ width: 480, height: 270 })
      image.src = picked.dataUrl
    })
    const width = Math.min(520, Math.max(200, size.width))
    const height = Math.max(
      80,
      Math.round(width * ((size.height || 270) / (size.width || 480))),
    )
    const element: SlideImageElement = {
      id: createId('slide-image'),
      src: picked.dataUrl,
      x: Math.round((CANVAS_WIDTH - width) / 2),
      y: Math.round((CANVAS_HEIGHT - height) / 2),
      width,
      height,
    }
    const order = layerOrderOf(slide)
    slide.images = [...(slide.images ?? []), element]
    slide.layerOrder = [...order, element.id]
    ensureImage(element.src)
    selectedId.value = null
    selectedImageId.value = element.id
  } catch (error) {
    toast.error(`插入图片失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 功能区「AI 配图」：把当前页标题/要点转成英文关键词，检索并插入一张公共图库图片 */
async function autoImageForActiveSlide(): Promise<void> {
  const slide = activeSlide.value
  if (!slide) return
  if (!isTauri()) {
    toast.info('AI 配图需要在桌面端使用')
    return
  }
  if (autoImageBusy.value) return
  autoImageBusy.value = true
  const loading = toast.loading('正在搜索配图…', { duration: 0 })
  try {
    const text = [slide.title, ...slide.elements.slice(0, 3).map((element) => element.text)]
      .filter(Boolean)
      .join('\n')
    const query = await suggestImageQuery(text)
    if (!query) {
      toast.warning('没有提炼出合适的图片关键词，请先把页面标题/要点写清楚')
      return
    }
    const hits = await searchImages(query, 10)
    const best = pickBestImage(hits)
    if (!best) {
      toast.warning(`没有找到“${query}”的合适图片`)
      return
    }
    const image = await fetchImage(best.thumbUrl || best.url)
    const element: SlideImageElement = {
      id: createId('slide-image'),
      src: image.dataUrl,
      x: 608,
      y: 292,
      width: 320,
      height: 196,
    }
    const order = layerOrderOf(slide)
    slide.images = [...(slide.images ?? []), element]
    slide.layerOrder = [...order, element.id]
    slide.notes = [slide.notes, `图片来源：${imageCreditOf(best)}`].filter(Boolean).join('\n')
    ensureImage(element.src)
    selectedId.value = null
    selectedShapeId.value = null
    selectedImageId.value = element.id
    toast.success(`已插入配图：${query}`)
  } catch (error) {
    toast.error(`搜索配图失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    loading.destroy()
    autoImageBusy.value = false
  }
}

function removeSelected(): void {
  const slide = activeSlide.value
  if (!slide) return
  if (selectedSmartArtId.value) {
    slide.smartarts = (slide.smartarts ?? []).filter(
      (item) => item.id !== selectedSmartArtId.value,
    )
    slide.layerOrder = layerOrderOf(slide)
    selectedSmartArtId.value = null
    return
  }
  if (selectedChartId.value) {
    slide.charts = (slide.charts ?? []).filter((chart) => chart.id !== selectedChartId.value)
    slide.layerOrder = layerOrderOf(slide)
    selectedChartId.value = null
    return
  }
  if (selectedTableId.value) {
    slide.tables = (slide.tables ?? []).filter((table) => table.id !== selectedTableId.value)
    slide.layerOrder = layerOrderOf(slide)
    selectedTableId.value = null
    return
  }
  if (selectedShapeId.value) {
    slide.shapes = (slide.shapes ?? []).filter((shape) => shape.id !== selectedShapeId.value)
    slide.layerOrder = layerOrderOf(slide)
    selectedShapeId.value = null
    return
  }
  if (selectedImageId.value) {
    slide.images = (slide.images ?? []).filter((image) => image.id !== selectedImageId.value)
    slide.layerOrder = layerOrderOf(slide)
    selectedImageId.value = null
    return
  }
  if (!selectedId.value) return
  slide.elements = slide.elements.filter((element) => element.id !== selectedId.value)
  selectedId.value = null
  editingId.value = null
}

function setShapeFill(event: Event): void {
  if (!selectedShape.value) return
  selectedShape.value.fill = (event.target as HTMLInputElement).value
}

function setShapeStroke(event: Event): void {
  if (!selectedShape.value) return
  selectedShape.value.stroke = (event.target as HTMLInputElement).value
}

function setAssetOpacity(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value) / 100
  if (selectedShape.value) selectedShape.value.opacity = value
  else if (selectedImage.value) selectedImage.value.opacity = value
}

/** 跨形状/图片调整绘制顺序：+1 向后画（更靠上），-1 向前画 */
function moveAsset(delta: number): void {
  const slide = activeSlide.value
  const box = selectedAssetBox.value
  if (!slide || !box) return
  const assets = orderedAssets(slide)
  const index = assets.findIndex((asset) => asset.item.id === box.item.id)
  const target = index + delta
  if (index < 0 || target < 0 || target >= assets.length) return
  const current = assets[index]
  assets[index] = assets[target]
  assets[target] = current
  slide.layerOrder = assets.map((asset) => asset.item.id)
}

async function replaceSelectedImage(): Promise<void> {
  const image = selectedImage.value
  if (!image) return
  try {
    const picked = await openImage()
    if (!picked) return
    image.src = picked.dataUrl
    ensureImage(image.src)
  } catch (error) {
    toast.error(`替换图片失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

function beginEdit(element: SlideTextElement): void {
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedId.value = element.id
  editingId.value = element.id
  editingText.value = element.text
  void nextTick(() => {
    inlineRef.value?.focus()
    inlineRef.value?.select()
  })
}

function commitEdit(): void {
  const element = editingElement.value
  if (element) element.text = editingText.value
  editingId.value = null
}

function cancelEdit(): void {
  editingId.value = null
  editingText.value = ''
}

function formatSelected(patch: Partial<SlideTextElement>): void {
  if (!selectedElement.value) return
  Object.assign(selectedElement.value, patch)
}

function addSlide(): void {
  const slide = createSlide(slides.value.length + 1)
  slides.value.push(slide)
  activeSlideId.value = slide.id
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = null
  editingId.value = null
}

function removeSlide(): void {
  if (slides.value.length <= 1) return
  const index = slides.value.findIndex((slide) => slide.id === activeSlideId.value)
  if (index < 0) return
  slides.value.splice(index, 1)
  const next = slides.value[Math.max(0, index - 1)]
  if (next) {
    activeSlideId.value = next.id
    selectedId.value = null
    selectedImageId.value = null
    selectedShapeId.value = null
    editingId.value = null
  }
}

function selectSlide(id: string): void {
  commitEdit()
  activeSlideId.value = id
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = null
  editingId.value = null
}

function prevSlide(): void {
  if (canPrev.value) selectSlide(slides.value[activeIndex.value - 1].id)
}

function nextSlide(): void {
  if (canNext.value) selectSlide(slides.value[activeIndex.value + 1].id)
}

function copySelected(cut = false): void {
  const element = selectedElement.value
  if (!element) return
  clipboardElement.value = JSON.parse(JSON.stringify(element)) as SlideTextElement
  if (cut) removeSelected()
}

function pasteElement(): void {
  const source = clipboardElement.value
  const slide = activeSlide.value
  if (!source || !slide) return
  const element: SlideTextElement = {
    ...JSON.parse(JSON.stringify(source)),
    id: createId('slide-text'),
    x: source.x + 24,
    y: source.y + 24,
  }
  slide.elements.push(element)
  clipboardElement.value = { ...source, x: element.x, y: element.y }
  selectedId.value = element.id
}

function applyBackground(color: string, all: boolean): void {
  const targets = all ? slides.value : activeSlide.value ? [activeSlide.value] : []
  for (const slide of targets) {
    slide.background = color
    // 深色背景自动把文字切到浅色；浅色背景只把浅色文字切回深色，保留自定义颜色
    if (color === '#0f172a') {
      slide.elements.forEach((element) => (element.fill = '#f8fafc'))
    } else {
      slide.elements.forEach((element) => {
        if (element.fill === '#f8fafc' || element.fill === '#ffffff') element.fill = '#171717'
      })
    }
  }
}

function applyThemeToRemoteWithTheme(list: SlidePage[], theme: SlideTheme): void {
  const titleFont = theme.titleFont ? slideFontStack(theme.titleFont) : ''
  const bodyFont = theme.bodyFont ? slideFontStack(theme.bodyFont) : ''
  for (const slide of list) {
    // 已由 ppt-master 编译器完整设计的新页自带配色与背景，不再做近似改色破坏版式。
    if (slide.design?.layoutRef) continue
    if (!slide.background || slide.background === '#ffffff') slide.background = theme.background
    for (const element of slide.elements) {
      if (element.fill === '#171717' || element.fill === '#1f2328' || element.fill === '#ffffff') {
        element.fill = theme.text
      }
      if ((titleFont || bodyFont) && (!element.fontFamily || element.fontFamily === 'Arial')) {
        element.fontFamily =
          element.fontSize >= 30 ? titleFont || bodyFont : bodyFont || titleFont
      }
    }
  }
}

const backedUpRunIds = new Set<string>()

function buildScopedRequest(
  page: SlidePage,
  meta: CommitPageMeta,
  current: SlidePage[],
  expectedRevision?: number,
): { payload: SlidePagesRequestPayload; optimistic: SlidePage[] } {
  const deepPage = JSON.parse(JSON.stringify(page)) as SlidePage
  const next = current.map(p => p)
  const mode = meta.mode

  if (mode === 'create') {
    return {
      optimistic: [deepPage],
      payload: {
        operationId: meta.operationId,
        mode: 'replace_placeholder',
        pages: [deepPage],
        expectedSlideIds: current.map(p => p.id),
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        ...(meta.design ? { design: meta.design } : {}),
        activate: true,
      },
    }
  }
  if (mode === 'replace') {
    const idx = current.findIndex(p => p.id === page.id)
    if (idx < 0) throw new Error('目标页已被删除，未覆盖其他页面')
    if (meta.expectedPage && JSON.stringify(current[idx]) !== JSON.stringify(meta.expectedPage)) {
      throw new Error('目标页已被手工修改，已保留当前内容')
    }
    next[idx] = deepPage
    return {
      optimistic: next,
      payload: {
        operationId: meta.operationId,
        mode: 'replace',
        targetSlideId: page.id,
        pages: [deepPage],
        ...(meta.expectedPage ? { expectedPage: meta.expectedPage } : {}),
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        ...(meta.design ? { design: meta.design } : {}),
        activate: true,
      },
    }
  }

  // append / insert：锚点优先按稳定 beforeId / afterId 解析
  let pos = Math.max(0, Math.min(current.length, meta.targetIndex))
  const hasExplicitNeighbors = meta.beforeId !== undefined || meta.afterId !== undefined
  if (meta.beforeId === null && meta.afterId !== undefined) {
    pos = 0
  } else if (typeof meta.beforeId === 'string') {
    const bi = current.findIndex(p => p.id === meta.beforeId)
    if (bi >= 0) {
      pos = bi + 1
      if (typeof meta.afterId === 'string' && current[bi + 1]?.id !== meta.afterId) {
        throw new Error('conflict:anchor:前后页锚点不再相邻，请核对后重试')
      }
    }
  }
  next.splice(pos, 0, deepPage)
  const leftId = pos > 0 ? current[pos - 1]?.id ?? null : null
  const rightId = pos < current.length ? current[pos]?.id ?? null : null
  return {
    optimistic: next,
    payload: {
      operationId: meta.operationId,
      mode: mode === 'insert' ? 'insert' : 'append',
      pages: [deepPage],
      ...(hasExplicitNeighbors ? { beforeSlideId: leftId, afterSlideId: rightId } : {}),
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      ...(meta.design ? { design: meta.design } : {}),
      activate: true,
    },
  }
}

async function applyCommittedSnapshot(
  list: SlidePage[],
  activeId: string,
  revision: number | undefined,
  runId: string,
  theme: SlideTheme | undefined,
  meta: CommitPageMeta,
): Promise<void> {
  if (revision !== undefined) currentRevision = revision
  lastServerSlidesJson = JSON.stringify(list)
  acknowledged = lastServerSlidesJson
  slides.value = list.map(p => JSON.parse(JSON.stringify(p)) as SlidePage)
  activeSlideId.value = slides.value.some(p => p.id === activeId) ? activeId : (slides.value[0]?.id ?? '')
  selectedId.value = null
  selectedImageId.value = null
  selectedShapeId.value = null
  selectedTableId.value = null
  selectedChartId.value = null
  selectedSmartArtId.value = null
  generation = { runId, pageIds: slides.value.map(p => p.id) }
  if (theme) deckTheme.value = theme
  if (meta.design) designState.value = meta.design
  refreshUsedLayoutsFromPages(slides.value)
  ensureSlideImages(slides.value)
  if (!props.initialImport) {
    try {
      await persistDeckDraft(slides.value, activeSlideId.value)
      touchRecent('slide', DECK_TITLE, props.docId)
    } catch (error) {
      toast.warning(`页面已写入画布，但本地草稿保存失败：${describeError(error)}，请及时导出`)
    }
  }
}

/** 新统一创作/重设计/插页/续写共用原子提交：Rust 在同一锁内核验版本、锚点、操作幂等与 expectedPage。 */
async function commitScopedPage(
  page: SlidePage,
  runId: string,
  theme: SlideTheme | undefined,
  meta: CommitPageMeta,
): Promise<void> {
  if (disposed || !props.active) throw new Error('请回到生成中的演示文稿再继续')
  if (restoring.value) throw new Error('草稿仍在恢复中，请稍候')
  if (restoreError.value) throw new Error('草稿恢复失败，已停止操作以保护原稿')
  if (isEditingPage()) throw new Error('请完成当前编辑后继续生成')
  if (!meta.operationId || !page.id) throw new Error('提交缺少 operationId 或页面稳定 ID')

  // 先把防抖窗口中的手工编辑同步到 Rust，保证后续锚点与版本比较基于最新内容。
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = null
    const flushed = await updateSlideDeck(DECK_ID, slides.value, activeSlideId.value).catch(() => null)
    if (flushed) {
      currentRevision = flushed.revision ?? currentRevision
      lastServerSlidesJson = JSON.stringify(flushed.slides)
    }
  }
  if (disposed || !props.active || isEditingPage()) throw new Error('画布已改变，请核对后重试')

  let current = slides.value
  // 追加/插入的本地幂等短路：同 ID 页面已在文稿中（重试或晚到回执）不重复插入，也不覆盖用户对其的手工编辑。
  if ((meta.mode === 'append' || meta.mode === 'insert') && current.some(p => p.id === page.id)) {
    try {
      await persistDeckDraft(current, activeSlideId.value)
    } catch (error) {
      throw new Error(`草稿写入失败，请检查本地空间：${describeError(error)}`)
    }
    return
  }

  // 新建整份的第一页：在替换占位稿前保留原稿副本（每次 runId 只备份一次）。
  if (meta.mode === 'create' && !backedUpRunIds.has(runId)) {
    backedUpRunIds.add(runId)
    if (hasContent.value) {
      const backup = createId('slide')
      try {
        await persistDeckDraft(current, activeSlideId.value, backup)
      } catch (error) {
        backedUpRunIds.delete(runId)
        throw new Error(`无法保存原稿副本，已停止生成。请检查本地空间：${describeError(error)}`)
      }
      if (!touchRecent('slide', `${DECK_TITLE}（生成前副本）`, backup, true)) {
        backedUpRunIds.delete(runId)
        throw new Error('无法保存原稿副本，已停止生成。请检查本地空间')
      }
      toast.info('已在最近文件中保留生成前副本')
    }
  }

  const expectedRevision = currentRevision > 0 ? currentRevision : undefined
  let { payload, optimistic } = buildScopedRequest(page, meta, current, expectedRevision)

  const tryInvoke = async () => commitSlidePages(DECK_ID, payload)

  let outcome = null as Awaited<ReturnType<typeof commitSlidePages>>
  try {
    outcome = await tryInvoke()
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause)
    const retriable = msg.includes('conflict:revision') || msg.includes('conflict:anchor')
    if (!retriable) throw cause
    // 版本/邻接锚点因并发插入漂移：拉取最新快照重新解析一次锚点（不放宽目标页 expectedPage 手工修改检查）。
    const fresh = await getSlideDeck(DECK_ID).catch(() => null)
    if (!fresh) throw cause
    currentRevision = fresh.revision ?? currentRevision
    await applyRemoteDeck(fresh)
    current = fresh.slides
    if (meta.mode === 'append' || meta.mode === 'insert') {
      if (typeof meta.beforeId === 'string') {
        const bi = current.findIndex(p => p.id === meta.beforeId)
        if (bi >= 0) {
          payload = { ...payload, beforeSlideId: current[bi]?.id ?? null, afterSlideId: current[bi + 1]?.id ?? null }
        }
      } else if (meta.beforeId === null) {
        payload = { ...payload, beforeSlideId: null, afterSlideId: current[0]?.id ?? null }
      }
      payload = { ...payload, ...(currentRevision > 0 ? { expectedRevision: currentRevision } : {}) }
      const rebuilt = buildScopedRequest(page, meta, current, currentRevision > 0 ? currentRevision : undefined)
      optimistic = rebuilt.optimistic
    } else {
      payload = { ...payload, ...(currentRevision > 0 ? { expectedRevision: currentRevision } : {}) }
      optimistic = buildScopedRequest(page, meta, current, undefined).optimistic
    }
    outcome = await tryInvoke()
  }

  if (disposed || !props.active || isEditingPage()) {
    if (!disposed) scheduleSync()
    throw new Error('提交期间画布已进入手工编辑，请核对后重试')
  }

  if (outcome && Array.isArray(outcome.state?.slides)) {
    await applyCommittedSnapshot(outcome.state.slides, page.id, outcome.state.revision ?? outcome.revision, runId, theme, meta)
  } else {
    // 浏览器简易 IPC mock 未返回 outcome 时，应用与契约一致的本地结果（真实 Tauri 始终返回 outcome）。
    await applyCommittedSnapshot(optimistic, page.id, undefined, runId, theme, meta)
  }
  await nextTick()
}

/** 一个生成页对应一次提交。重试按持久化的运行及页面标识去重，不覆盖手工修改。 */
async function commitPage(
  page: SlidePage,
  index: number,
  runId: string,
  expected?: SlidePage,
  theme?: SlideTheme,
  meta?: CommitPageMeta,
): Promise<void> {
  if (meta) return commitScopedPage(page, runId, theme, meta)
  if (disposed || !props.active) throw new Error('请回到生成中的演示文稿再继续')
  if (restoring.value) throw new Error('草稿仍在恢复中，请稍候')
  if (restoreError.value) throw new Error('草稿恢复失败，已停止操作以保护原稿')
  if (isEditingPage()) {
    throw new Error('请完成当前编辑后继续生成')
  }
  if (!runId || !page.id || !Number.isInteger(index) || index < 0) throw new Error('生成页标识无效')
  const current = slides.value
  const starting = generation?.runId !== runId
  if (starting) {
    if (index !== 0 || expected) throw new Error('草稿与生成进度不一致，请重新核对')
    if (hasContent.value) {
      const backup = createId('slide')
      try {
        await persistDeckDraft(current, activeSlideId.value, backup)
      } catch (error) {
        throw new Error(`无法保存原稿副本，已停止生成。请检查本地空间：${describeError(error)}`)
      }
      if (!touchRecent('slide', `${DECK_TITLE}（生成前副本）`, backup, true)) {
        throw new Error('无法保存原稿副本，已停止生成。请检查本地空间')
      }
      toast.info('已在最近文件中保留生成前副本')
    }
  } else {
    if (generation?.pageIds.length !== current.length ||
      generation.pageIds.some((id, i) => id !== current[i].id)) {
      throw new Error('页面顺序或数量已改变，已保留当前编辑')
    }
    if (current[index]?.id === page.id && !expected) {
      if (!props.initialImport) {
        try {
          await persistDeckDraft(current, activeSlideId.value)
        } catch (error) {
          throw new Error(`草稿写入失败，请检查本地空间：${describeError(error)}`)
        }
      }
      return
    }
    if (expected ? (expected.id !== page.id || JSON.stringify(current[index]) !== JSON.stringify(expected))
      : (index !== current.length || current.some(item => item.id === page.id))) {
      throw new Error('目标页面已改变，已保留手工修改')
    }
  }
  await submitPage(page, index, current, { runId, starting, theme })
}

/** 单图编辑与逐页创作共用快照检查与单页撤销。图片操作不会重新开始生成。 */
async function submitPage(
  page: SlidePage,
  index: number,
  current: SlidePage[],
  run?: { runId: string; starting: boolean; theme?: SlideTheme },
): Promise<void> {
  if (restoring.value) throw new Error('草稿仍在恢复中，请稍候')
  if (restoreError.value) throw new Error('草稿恢复失败，已停止操作以保护原稿')
  const pages = run?.starting ? [] : current.slice()
  pages[index] = JSON.parse(JSON.stringify(page)) as SlidePage
  const before = fileSnapshot()
  const submitted = JSON.stringify(pages)
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = null
    await updateSlideDeck(DECK_ID, current, activeSlideId.value)
  }
  if (disposed || !props.active || before !== fileSnapshot()) throw new Error('画布已改变，请核对后重试')
  await updateSlideDeck(DECK_ID, pages, page.id, current)
  if (disposed || before !== fileSnapshot() || isEditingPage()) {
    if (!disposed) scheduleSync()
    throw new Error('提交期间画布已改变，请核对后重试')
  }
  if (run) {
    generation = { runId: run.runId, pageIds: pages.map(item => item.id) }
    if (run.starting) deckTheme.value = run.theme ?? null
  }
  lastServerSlidesJson = submitted
  acknowledged = submitted
  slides.value = pages
  selectSlide(page.id)
  selectedTableId.value = selectedChartId.value = selectedSmartArtId.value = null
  ensureSlideImages([page])
  if (!props.initialImport) {
    try {
      const saved = await persistDeckDraft(pages, page.id)
      if (!saved) throw new Error('草稿写入失败，请检查本地空间')
      touchRecent('slide', DECK_TITLE, props.docId)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('草稿写入失败')) throw error
      throw new Error(`草稿写入失败，请检查本地空间：${describeError(error)}`)
    }
  }
  await nextTick()
}

function startShow(from: 'current' | 'first'): void {
  if (slides.value.length === 0) return
  showIndex.value =
    from === 'first' ? 0 : Math.max(0, slides.value.findIndex((slide) => slide.id === activeSlideId.value))
  showOpen.value = true
}

const slideDeckHooks: SlideCreationHooks = {
  getSlides: () => slides.value,
  getActiveSlideId: () => activeSlideId.value,
  getDesign: () => designState.value,
  updateDesign: (next) => {
    if (restoring.value || restoreError.value) return
    designState.value = next
    void saveSlideDesign(DECK_ID, next).catch(() => undefined)
    void persistDeckDraft(slides.value, activeSlideId.value).catch((error) => {
      toast.error(`草稿保存失败，请检查本地空间或导出文件：${describeError(error)}`)
    })
  },
  getSnapshotRevision: () => (currentRevision > 0 ? currentRevision : null),
  isEditorActive: () => props.active,
}

function handleAiRequest(instruction: string): void {
  void aiPanelRef.value?.runSlideAction(instruction)
}

function openAiPanel(): void {
  aiPanelRef.value?.focusPrompt()
}

function locate(slideId: string, elementId: string): void {
  activeSlideId.value = slideId
  selectedId.value = elementId
}

function isShortNumericLabel(text: string): boolean {
  return /^\d{1,3}$/.test(text.trim())
}

async function exportPptx(): Promise<boolean> {
  if (exporting.value) return false
  const snapshot = props.initialImport ? fileSnapshot() : ''
  exporting.value = true
  try {
    const pptx = new pptxgen()
    // LAYOUT_WIDE = 13.3333×7.5 in = 960×540 pt，与 960×540 逻辑画布严格 1:1（1 逻辑单位 = 1 pt = 12,700 EMU）。
    // 修复旧 LAYOUT_16x9（405pt 高）把逻辑像素直接当 pt 导致重开字号放大 4/3 的失真；importSlides 在 LAYOUT_WIDE 下 factor 精确为 1。
    pptx.layout = 'LAYOUT_WIDE'
    const inch = (logicalPx: number) => logicalPx / 72
    const fontFaceFor = (el: SlideTextElement) =>
      /[㐀-鿿]/.test(el.text) && (!el.fontFamily || el.fontFamily === 'Arial') ? 'Microsoft YaHei' : slideFontFace(el.fontFamily)
    for (const page of slides.value) {
      const slide = pptx.addSlide()
      slide.background = { color: (page.background || '#ffffff').replace('#', '') }
      for (const asset of orderedAssets(page)) {
        if (asset.kind === 'shape') {
          const shape = asShape(asset)
          const box = {
            x: inch(shape.x),
            y: inch(shape.y),
            w: inch(shape.width),
            h: inch(shape.height),
          }
          if (shape.kind === 'line') {
            slide.addShape(pptx.ShapeType.line, {
              ...box,
              line: { color: (shape.stroke || shape.fill).replace('#', ''), width: shape.strokeWidth ?? 2 },
            })
          } else {
            const type =
              shape.kind === 'ellipse'
                ? pptx.ShapeType.ellipse
                : shape.kind === 'roundRect'
                  ? pptx.ShapeType.roundRect
                  : pptx.ShapeType.rect
            slide.addShape(type, {
              ...box,
              fill: {
                color: shape.fill === 'transparent' ? 'FFFFFF' : shape.fill.replace('#', ''),
                transparency: shape.fill === 'transparent' ? 100 : Math.round((1 - (shape.opacity ?? 1)) * 100),
              },
              line: shape.stroke
                ? { color: shape.stroke.replace('#', ''), width: shape.strokeWidth ?? 1 }
                : { color: 'FFFFFF', width: 0 },
            })
          }
        } else if (asset.kind === 'image') {
          const image = asImage(asset)
          const w = inch(image.width)
          const h = inch(image.height)
          slide.addImage({
            data: image.src,
            x: inch(image.x),
            y: inch(image.y),
            w,
            h,
            sizing: { type: image.fit === 'contain' ? 'contain' : 'cover', w, h },
            transparency: Math.round((1 - (image.opacity ?? 1)) * 100),
          })
        } else if (asset.kind === 'table') {
          const table = asTable(asset)
          const fill = (table.fill ?? '#ffffff').replace('#', '')
          const textColor = (table.textColor ?? '#1f2328').replace('#', '')
          const headerTextColor = (table.headerTextColor ?? table.textColor ?? '#1f2328').replace('#', '')
          const borderColor = (table.borderColor ?? '#d5dae1').replace('#', '')
          const headerFill = (table.headerFill ?? '#eef1f6').replace('#', '')
          const rows = table.cells.map((row, rowIndex) =>
            row.map((text) => ({
              text,
              options: {
                bold: Boolean(table.header) && rowIndex === 0,
                fill: { color: Boolean(table.header) && rowIndex === 0 ? headerFill : fill },
                color: Boolean(table.header) && rowIndex === 0 ? headerTextColor : textColor,
                fontSize: table.fontSize ?? 14,
                border: { type: 'solid' as const, color: borderColor, pt: 1 },
                valign: 'middle' as const,
              },
            })),
          )
          slide.addTable(rows, {
            x: inch(table.x),
            y: inch(table.y),
            w: inch(table.width),
            h: inch(table.height),
            colW: Array.from({ length: table.cols }, () => inch(table.width) / table.cols),
            rowH: Array.from({ length: table.rows }, () => inch(table.height) / table.rows),
            border: { type: 'solid', color: borderColor, pt: 1 },
            fill: { color: fill },
            color: textColor,
            fontSize: table.fontSize ?? 14,
            valign: 'middle',
          })
        } else if (asset.kind === 'chart') {
          const chart = asChart(asset)
          const type =
            chart.kind === 'pie'
              ? pptx.ChartType.pie
              : chart.kind === 'line'
                ? pptx.ChartType.line
                : pptx.ChartType.bar
          const data = chart.series.map((series) => ({
            name: series.name,
            labels: chart.categories,
            values: series.values,
          }))
          slide.addChart(type, data, {
            x: inch(chart.x),
            y: inch(chart.y),
            w: inch(chart.width),
            h: inch(chart.height),
            showTitle: Boolean(chart.title?.trim()),
            title: chart.title,
            showLegend: chart.legend !== false,
            chartColors: (chart.colors ?? CHART_PALETTE).map((color) => color.replace('#', '')),
            catAxisLabelColor: (chart.axisColor ?? '#8a8f99').replace('#', ''),
            valAxisLabelColor: (chart.axisColor ?? '#8a8f99').replace('#', ''),
            dataLabelColor: (chart.textColor ?? '#1f2328').replace('#', ''),
            showSerName: chart.kind !== 'pie',
            showPercent: chart.kind === 'pie',
            showValue: chart.showValues === true,
            barGrouping: chart.stacked ? 'stacked' : 'clustered',
            border: { type: 'solid', color: 'E3E6EA', pt: 1 },
          })
        } else {
          const element = asSmartArt(asset)
          const layout = smartartLayout(element)
          const toX = (x: number) => inch(element.x + x)
          const toY = (y: number) => inch(element.y + y)
          const toW = (w: number) => inch(w)
          const toH = (h: number) => inch(h)
          for (const rect of layout.rects) {
            slide.addShape(
              rect.radius > 0 ? pptx.ShapeType.roundRect : pptx.ShapeType.rect,
              {
                x: toX(rect.x),
                y: toY(rect.y),
                w: toW(rect.width),
                h: toH(rect.height),
                fill: { color: rect.fill.replace('#', '') },
                line: rect.stroke
                  ? { color: rect.stroke.replace('#', ''), width: rect.strokeWidth ?? 1 }
                  : { color: rect.fill.replace('#', ''), width: 0 },
              },
            )
          }
          for (const line of layout.lines) {
            if (line.points.length < 4) continue
            const x1 = line.points[0]
            const y1 = line.points[1]
            const x2 = line.points[line.points.length - 2]
            const y2 = line.points[line.points.length - 1]
            slide.addShape(pptx.ShapeType.line, {
              x: toX(Math.min(x1, x2)),
              y: toY(Math.min(y1, y2)),
              w: toW(Math.abs(x2 - x1)),
              h: toH(Math.abs(y2 - y1)),
              line: {
                color: line.stroke.replace('#', ''),
                width: line.strokeWidth,
                dashType: line.dash ? 'dash' : 'solid',
              },
            })
          }
          for (const text of layout.texts) {
            slide.addText(text.text, {
              x: toX(text.x),
              y: toY(text.y),
              w: toW(text.width),
              h: toH(text.fontSize * 1.5),
              fontSize: text.fontSize,
              color: text.fill.replace('#', ''),
              bold: Boolean(text.bold),
              align: text.align ?? 'left',
              valign: 'top',
              fontFace: 'Microsoft YaHei',
              margin: 0,
              // 仅短编号禁用自动折行；正文保持 wrap="square" 与显式换行。
              wrap: !isShortNumericLabel(text.text),
            })
          }
        }
      }
      for (const element of page.elements) {
        slide.addText(element.text, {
          x: inch(element.x),
          y: inch(element.y),
          w: inch(element.width),
          h: Math.max(0.24, inch(element.fontSize * 1.5)),
          fontSize: element.fontSize,
          color: element.fill.replace('#', ''),
          fontFace: fontFaceFor(element),
          bold: Boolean(element.bold),
          italic: Boolean(element.italic),
          underline: element.underline ? { style: 'sng' } : undefined,
          align: element.align ?? 'left',
          valign: 'top',
          margin: 0,
          // 正文仍允许自动换行；短编号单行显示避免文本框内边距挤成逐字竖排。
          wrap: !isShortNumericLabel(element.text),
        })
      }
      const credits = new Set(page.images?.map(image => image.credit).filter(Boolean))
      // 导出备注仅剔除旧机器模板横幅行；用户备注与真实图片引用完整保留
      const cleanNotes = stripLegacyMachineNotes(page.notes)
      const notes = [cleanNotes, ...Array.from(credits).filter(credit => credit && !cleanNotes.includes(credit))
        .map(credit => '图片来源：' + credit)].filter(Boolean).join('\n')
      if (notes.trim()) slide.addNotes(notes)
    }
    const output = await pptx.write({ outputType: 'blob' })
    const blob =
      output instanceof Blob
        ? output
        : new Blob([output as ArrayBuffer], {
            type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          })
    const saved = await saveBlob(blob, `${DECK_TITLE}.pptx`)
    if (!saved) return false
    if (!props.initialImport) return saveNow(true)
    fileBaseline = snapshot
    toast.success('已导出 PPT')
    return fileBaseline === fileSnapshot()
  } catch (error) {
    toast.error(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    return false
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <section class="relative flex min-h-0 flex-1 flex-col bg-surface-app">
    <div class="flex min-h-0 flex-1 flex-col" :inert="editingBlocked">
    <SlideRibbon
      :slides="slides"
      :selected="selectedElement"
      :exporting="exporting"
      :zoom="zoom"
      :show-notes="showNotes"
      @export="exportPptx"
      @home="emit('home')"
      @import="emit('import')"
      @save="saveNow()"
      @ai-request="handleAiRequest"
      @open-ai="openAiPanel"
      @add-slide="addSlide"
      @add-text="addText"
      @add-image="insertImage"
      @auto-image="autoImageForActiveSlide"
      @add-shape="insertShape"
      @add-table="insertTable"
      @add-chart="insertChart"
      @add-smartart="insertSmartArt"
      @start-show="startShow"
      @copy="copySelected(false)"
      @cut="copySelected(true)"
      @paste="pasteElement"
      @locate="locate"
      @format="formatSelected"
      @update:zoom="applyManualZoom"
      @update:show-notes="showNotes = $event"
      @apply-background="applyBackground"
    />

    <div class="flex min-h-0 flex-1">
      <OfficeAiPanel ref="aiPanelRef" :active="active" :resource-id="DECK_ID" mode="slide" side="left" :commit-page="commitPage" :has-content="hasContent" :undo-pages="undoPages" :edit-image="editImage" :slide-deck-hooks="slideDeckHooks" />

      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <div class="flex min-h-0 flex-1">
          <!-- 缩略图 -->
          <aside class="slide-thumbs" :style="{ '--thumb-width': thumbnailWidth + 'px' }">
            <div ref="thumbListRef" class="thumb-list flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-y-auto p-2">
              <button
                v-for="(page, index) in slides"
                :key="page.id"
                class="thumb"
                :aria-current="page.id === activeSlideId ? 'page' : undefined"
                :title="thumbnailTitle(page)"
                :class="{ active: page.id === activeSlideId }"
                @click="selectSlide(page.id)"
              >
                <SlidePreview :slide="page" :width="thumbnailWidth" />
                <span class="mt-1 flex items-center gap-1.5 px-1 text-caption text-neutral-800">
                  <span class="tnum shrink-0 font-medium text-neutral-600">{{ index + 1 }}</span>
                  <span class="truncate">{{ thumbnailTitle(page) }}</span>
                </span>
              </button>
            </div>
            <div class="thumb-footer">
              <button class="thumb-footer-btn" :disabled="slides.length <= 1" title="删除当前页" @click="removeSlide">
                <Trash2 class="h-3.5 w-3.5" />
                删除
              </button>
              <button class="thumb-footer-btn" title="新建幻灯片" @click="addSlide">
                <Plus class="h-3.5 w-3.5" />
                新建
              </button>
            </div>
          </aside>

          <!-- 画布 + 备注 -->
          <div class="flex min-h-0 min-w-0 flex-1 flex-col">
            <!-- 资产工具栏固定占位：选中/取消只切换内容，不改变画布尺寸与位置；未选中时与画布底色融为一体 -->
            <div class="asset-bar-slot">
              <div v-if="selectedAssetBox" class="asset-bar">
                <span class="asset-title">{{ selectedAssetBox.kind === 'shape' ? '形状' : selectedAssetBox.kind === 'table' ? '表格' : selectedAssetBox.kind === 'chart' ? '图表' : selectedAssetBox.kind === 'smartart' ? 'SmartArt' : '图片' }}</span>
                <template v-if="selectedShape">
                  <label class="asset-color">
                    填充
                    <input type="color" :value="selectedShape.fill" @input="setShapeFill" />
                  </label>
                  <label class="asset-color">
                    描边
                    <input type="color" :value="selectedShape.stroke ?? '#ffffff'" @input="setShapeStroke" />
                  </label>
                </template>
                <template v-else-if="selectedImage">
                  <button class="asset-btn" @click="replaceSelectedImage">替换图片</button>
                </template>
                <template v-else-if="selectedTable">
                  <button class="asset-btn" @click="editTable(selectedTable.id)">编辑内容</button>
                  <label class="asset-check">
                    <input type="checkbox" :checked="selectedTable.header" @change="toggleTableHeader" />
                    首行表头
                  </label>
                </template>
                <template v-else-if="selectedChart">
                  <button class="asset-btn" @click="editChart(selectedChart.id)">编辑数据</button>
                </template>
                <template v-else-if="selectedSmartArt">
                  <button class="asset-btn" @click="editSmartArt(selectedSmartArt.id)">编辑内容</button>
                </template>
                <label v-if="selectedShape || selectedImage" class="asset-opacity">
                  透明度
                  <input
                    type="range"
                    min="20"
                    max="100"
                    step="5"
                    :value="Math.round((selectedShape?.opacity ?? selectedImage?.opacity ?? 1) * 100)"
                    @input="setAssetOpacity"
                  />
                </label>
                <span class="flex-1" />
                <button class="asset-btn" @click="moveAsset(-1)">下移一层</button>
                <button class="asset-btn" @click="moveAsset(1)">上移一层</button>
                <button class="asset-btn danger" @click="removeSelected">删除</button>
              </div>
            </div>
            <div ref="canvasEl" class="slide-canvas" @click.self="selectedId = null; selectedImageId = null; selectedShapeId = null; selectedTableId = null; selectedChartId = null; selectedSmartArtId = null; commitEdit()">
              <div class="slide-paper" :style="slideWrapperStyle">
                <Stage :config="stageConfig">
                  <Layer>
                    <Rect :config="backgroundConfig" />
                    <template v-for="asset in activeAssets" :key="`${asset.kind}:${asset.item.id}`">
                      <template v-if="asset.kind === 'shape'">
                        <Ellipse
                          v-if="asShape(asset).kind === 'ellipse'"
                          :config="shapeConfig(asShape(asset))"
                          @click="selectShape(asset.item.id)"
                          @dragend="onShapeDragEnd(asShape(asset), $event)"
                        />
                        <Line
                          v-else-if="asShape(asset).kind === 'line'"
                          :config="shapeConfig(asShape(asset))"
                          @click="selectShape(asset.item.id)"
                          @dragend="onShapeDragEnd(asShape(asset), $event)"
                        />
                        <Rect
                          v-else
                          :config="shapeConfig(asShape(asset))"
                          @click="selectShape(asset.item.id)"
                          @dragend="onShapeDragEnd(asShape(asset), $event)"
                        />
                        <Rect
                          v-if="selectedShapeId === asset.item.id"
                          :config="shapeSelectionConfig(asShape(asset))"
                        />
                      </template>
                      <template v-else-if="asset.kind === 'image'">
                        <KonvaImage
                          :config="imageConfig(asImage(asset))"
                          @click="selectImage(asset.item.id)"
                          @dragend="onImageDragEnd(asImage(asset), $event)"
                        />
                        <Rect
                          v-if="selectedImageId === asset.item.id"
                          :config="imageSelectionConfig(asImage(asset))"
                        />
                      </template>
                      <template v-else-if="asset.kind === 'table'">
                        <Group
                          :config="tableGroupConfig(asTable(asset))"
                          @click="selectTable(asset.item.id)"
                          @dblclick="editTable(asset.item.id)"
                          @dragend="onTableDragEnd(asTable(asset), $event)"
                        >
                          <template v-for="cell in tableCellViews(asTable(asset))" :key="cell.key">
                            <Rect :config="cell.rect" />
                            <KonvaText :config="cell.text" />
                          </template>
                        </Group>
                        <Rect
                          v-if="selectedTableId === asset.item.id"
                          :config="tableSelectionConfig(asTable(asset))"
                        />
                      </template>
                      <template v-else-if="asset.kind === 'chart'">
                        <SlideChart
                          :chart="asChart(asset)"
                          @select="selectChart(asset.item.id)"
                          @edit="editChart(asset.item.id)"
                          @dragend="onChartDragEnd(asChart(asset), $event)"
                        />
                        <Rect
                          v-if="selectedChartId === asset.item.id"
                          :config="chartSelectionConfig(asChart(asset))"
                        />
                      </template>
                      <template v-else>
                        <SlideSmartArt
                          :element="asSmartArt(asset)"
                          @select="selectSmartArt(asset.item.id)"
                          @edit="editSmartArt(asset.item.id)"
                          @dragend="onSmartArtDragEnd(asSmartArt(asset), $event)"
                        />
                        <Rect
                          v-if="selectedSmartArtId === asset.item.id"
                          :config="smartArtSelectionConfig(asSmartArt(asset))"
                        />
                      </template>
                    </template>
                    <template v-for="element in activeSlide?.elements ?? []" :key="element.id">
                      <Rect
                        v-if="selectedId === element.id"
                        :config="selectionConfig(element)"
                      />
                      <KonvaText
                        v-if="editingId !== element.id"
                        :config="textConfig(element)"
                        @click="selectElement(element.id)"
                        @dblclick="beginEdit(element)"
                        @dragend="onDragEnd(element, $event)"
                      />
                    </template>
                  </Layer>
                </Stage>

                <div
                  v-if="selectedAssetBox"
                  class="resize-frame"
                  :style="{
                    left: `${selectedAssetBox.x * scale}px`,
                    top: `${selectedAssetBox.y * scale}px`,
                    width: `${selectedAssetBox.width * scale}px`,
                    height: `${selectedAssetBox.height * scale}px`,
                  }"
                >
                  <span
                    v-for="corner in ['nw', 'ne', 'sw', 'se'] as const"
                    :key="corner"
                    class="resize-handle"
                    :class="corner"
                    @pointerdown.stop.prevent="startResize(corner, $event)"
                  />
                </div>

                <textarea
                  v-if="editingElement"
                  ref="inlineRef"
                  v-model="editingText"
                  class="inline-editor"
                  :style="inlineStyle"
                  @click.stop
                  @blur="commitEdit"
                  @keydown.enter.exact.prevent="commitEdit"
                  @keydown.esc.prevent="cancelEdit"
                />
              </div>
            </div>
          </div>
        </div>

        <div v-if="showNotes" class="notes-bar">
          <span class="notes-label">
            <StickyNote class="h-3.5 w-3.5" />
            备注
          </span>
          <textarea
            class="notes-input"
            :value="activeSlide?.notes ?? ''"
            placeholder="单击此处添加演讲者备注（随文档保存进 pptx）"
            @input="activeSlide && (activeSlide.notes = ($event.target as HTMLTextAreaElement).value)"
          />
        </div>

        <!-- 状态栏 -->
        <footer class="status-bar">
          <span class="tnum">
            幻灯片 {{ Math.max(1, activeIndex + 1) }} / {{ slides.length }}
          </span>
          <span class="flex-1" />
          <button class="status-btn" :class="{ active: showNotes }" title="显示 / 隐藏备注" @click="showNotes = !showNotes">
            <StickyNote class="h-3.5 w-3.5" />
            备注
          </button>
          <button class="status-btn" title="从当前页开始放映" @click="startShow('current')">
            <Play class="h-3.5 w-3.5" />
            放映
          </button>
          <button class="status-btn" title="上一页" :disabled="!canPrev" @click="prevSlide">
            <ChevronLeft class="h-3.5 w-3.5" />
          </button>
          <button class="status-btn" title="下一页" :disabled="!canNext" @click="nextSlide">
            <ChevronRight class="h-3.5 w-3.5" />
          </button>
          <div class="zoom">
            <button class="zoom-btn" title="缩小" @click="setZoom(zoom - 10)">−</button>
            <input :value="zoomPercent" type="range" min="30" max="200" step="1" class="zoom-range" aria-label="缩放" @input="onZoomInput" />
            <button class="zoom-btn" title="放大" @click="setZoom(zoom + 10)">＋</button>
            <span class="tnum zoom-value" title="双击恢复适应画布" @dblclick="restoreAutoFit">{{ zoomPercent }}%</span>
            <button class="zoom-btn zoom-fit" title="适应窗口" @click="restoreAutoFit">适应</button>
          </div>
        </footer>
      </div>
    </div>

    <SlideSmartArtEditor
      v-if="editingSmartArt"
      :element="editingSmartArt"
      @save="saveSmartArt"
      @cancel="editingSmartArtId = null"
    />

    <SlideChartEditor
      v-if="editingChart"
      :chart="editingChart"
      @save="saveChart"
      @cancel="editingChartId = null"
    />

    <SlideTableEditor
      v-if="editingTable"
      :table="editingTable"
      @save="saveTableEdit"
      @cancel="editingTableId = null"
    />

    <SlideShow
      v-if="showOpen"
      :slides="slides"
      :start-index="showIndex"
      @close="showOpen = false"
    />
    </div>

    <div
      v-if="editingBlocked"
      class="restore-overlay"
      :role="restoring ? 'status' : 'alert'"
      aria-live="assertive"
    >
      <div class="restore-card">
        <template v-if="restoring">
          <h2 class="restore-title">正在加载本地草稿…</h2>
          <p class="restore-text">草稿恢复完成前已暂停编辑与保存，避免覆盖原稿。</p>
        </template>
        <template v-else>
          <h2 class="restore-title">草稿恢复失败</h2>
          <p class="restore-error">{{ restoreError }}</p>
          <p class="restore-text">已暂停编辑与保存以保护原稿，请重试读取本地草稿。</p>
          <button type="button" class="restore-btn" @click="retryRestore">重试读取</button>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.slide-thumbs {
  display: flex;
  width: calc(var(--thumb-width) + 25px);
  flex-shrink: 0;
  flex-direction: column;
  border-right: 1px solid var(--color-line-strong);
  background: light-dark(#f0f1f3, var(--color-surface-raised));
}

/* 缩略图列：隐藏滚动条外观，同时避免出现横向滚动条 */
.thumb-list {
  overflow-x: hidden;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.thumb-list::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.thumb {
  position: relative;
  display: block;
  width: calc(var(--thumb-width) + 8px);
  flex-shrink: 0;
  cursor: pointer;
  border: 2px solid transparent;
  border-radius: 4px;
  padding: 2px;
  background: transparent;
}

.thumb:hover {
  background: var(--color-surface-hover);
  border-color: var(--color-line-strong);
}

.thumb.active {
  border-color: light-dark(#185abd, #85baff);
  background: var(--color-surface-active);
}

.thumb-footer {
  display: flex;
  flex-shrink: 0;
  border-top: 1px solid var(--color-line-strong);
  height: 30px;
}

.thumb-footer-btn {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 11px;
  color: light-dark(#4b5057, var(--color-neutral-600));
  cursor: pointer;
}

.thumb-footer-btn:hover:not(:disabled) {
  background: light-dark(#e7e9ed, var(--color-surface-hover));
  color: light-dark(#185abd, var(--color-blue-300));
}

.thumb-footer-btn:disabled {
  opacity: 0.38;
  cursor: default;
}

.slide-canvas {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 1;
  overflow: auto;
  background: light-dark(#d9dde3, var(--color-surface-panel));
  padding: 10px;
  /* 隐藏滚动条占位，避免自适应缩放时滚动条出现/消失造成宽度反馈抖动 */
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.slide-canvas::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.asset-bar-slot {
  display: flex;
  height: 34px;
  min-width: 0;
  flex-shrink: 0;
  align-items: center;
  overflow: hidden;
  background: light-dark(#d9dde3, var(--color-surface-panel));
}

.asset-bar {
  display: flex;
  width: 100%;
  height: 34px;
  min-width: 0;
  flex-shrink: 0;
  align-items: center;
  gap: 10px;
  overflow-x: auto;
  overflow-y: hidden;
  white-space: nowrap;
  scrollbar-width: none;
  -ms-overflow-style: none;
  border-bottom: 1px solid light-dark(#e1e4e8, var(--color-line));
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 0 10px;
  font-size: 11.5px;
  color: light-dark(#4b5057, var(--color-neutral-600));
}

.asset-bar::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.asset-title,
.asset-color,
.asset-check,
.asset-btn,
.asset-opacity {
  flex-shrink: 0;
}

.asset-title {
  font-weight: 600;
  color: light-dark(#232528, var(--color-neutral-800));
}

.asset-color {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.asset-color input[type='color'] {
  width: 24px;
  height: 20px;
  border: 1px solid light-dark(#d0d3d8, var(--color-line));
  border-radius: 3px;
  background: none;
  padding: 0;
  cursor: pointer;
}

.asset-check {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.asset-check input {
  accent-color: light-dark(#185abd, var(--color-blue-300));
}

.asset-btn {
  height: 24px;
  border: 1px solid light-dark(#e3e6ea, var(--color-line));
  border-radius: 4px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 0 8px;
  font-size: 11.5px;
  color: light-dark(#4b5057, var(--color-neutral-600));
  cursor: pointer;
}

.asset-btn:hover {
  border-color: light-dark(#185abd, var(--color-blue-300));
  color: light-dark(#185abd, var(--color-blue-300));
}

.asset-btn.danger {
  color: light-dark(#b42318, var(--color-red-400));
}

.asset-btn.danger:hover {
  border-color: light-dark(#b42318, var(--color-red-400));
  color: light-dark(#b42318, var(--color-red-400));
}

.asset-opacity {
  display: flex;
  align-items: center;
  gap: 6px;
}

.asset-opacity input[type='range'] {
  width: 80px;
  height: 3px;
  cursor: pointer;
  accent-color: light-dark(#185abd, var(--color-blue-300));
}

.slide-paper {
  position: relative;
  flex-shrink: 0;
  /* flex 容器内 margin:auto 在空间充足时四边居中，放大溢出时归零以保留四边完整滚动可达 */
  margin: auto;
  background: #fff;
  box-shadow:
    0 2px 6px rgb(0 0 0 / 22%),
    0 10px 30px rgb(0 0 0 / 12%);
}

.inline-editor {
  position: absolute;
  z-index: 5;
  resize: none;
  overflow: hidden;
  border: 1px solid #185abd;
  border-radius: 2px;
  background: rgb(255 255 255 / 92%);
  padding: 2px 3px;
  line-height: 1.25;
  outline: none;
}

.resize-frame {
  position: absolute;
  z-index: 6;
  pointer-events: none;
}

.resize-handle {
  position: absolute;
  width: 9px;
  height: 9px;
  border: 1px solid #185abd;
  border-radius: 2px;
  background: #fff;
  pointer-events: auto;
}

.resize-handle.nw {
  top: -4px;
  left: -4px;
  cursor: nwse-resize;
}

.resize-handle.ne {
  top: -4px;
  right: -4px;
  cursor: nesw-resize;
}

.resize-handle.sw {
  bottom: -4px;
  left: -4px;
  cursor: nesw-resize;
}

.resize-handle.se {
  right: -4px;
  bottom: -4px;
  cursor: nwse-resize;
}

.notes-bar {
  display: flex;
  flex-shrink: 0;
  align-items: stretch;
  gap: 8px;
  border-top: 1px solid light-dark(#d9dde3, var(--color-surface-panel));
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 8px 12px;
}

.notes-label {
  display: flex;
  width: 52px;
  flex-shrink: 0;
  align-items: flex-start;
  gap: 4px;
  padding-top: 4px;
  font-size: 11px;
  color: light-dark(#6b7077, var(--color-neutral-600));
}

.notes-input {
  min-height: 46px;
  flex: 1;
  resize: none;
  border: none;
  background: transparent;
  font-size: 12.5px;
  line-height: 1.55;
  color: light-dark(#3a3d42, var(--color-neutral-800));
  outline: none;
}

.notes-input::placeholder {
  color: light-dark(#9aa0a8, var(--color-neutral-400));
}

.status-bar {
  display: flex;
  height: 28px;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  border-top: 1px solid light-dark(#d9dde3, var(--color-surface-panel));
  background: light-dark(#f3f4f6, var(--color-surface-panel));
  padding: 0 10px;
  font-size: 11.5px;
  color: light-dark(#5c6067, var(--color-neutral-600));
}

.status-btn {
  display: inline-flex;
  height: 22px;
  align-items: center;
  gap: 3px;
  border-radius: 4px;
  padding: 0 6px;
  font-size: 11px;
  color: light-dark(#5c6067, var(--color-neutral-600));
  cursor: pointer;
}

.status-btn:hover {
  background: light-dark(#e5e7eb, var(--color-surface-hover));
  color: light-dark(#232528, var(--color-neutral-800));
}

.status-btn.active {
  color: light-dark(#185abd, var(--color-blue-300));
}

.status-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.zoom {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: 8px;
}

.zoom-btn {
  display: flex;
  height: 20px;
  width: 20px;
  align-items: center;
  justify-content: center;
  border-radius: 3px;
  font-size: 13px;
  cursor: pointer;
}

.zoom-btn:hover {
  background: light-dark(#e5e7eb, var(--color-surface-hover));
}

.zoom-range {
  width: 110px;
  height: 3px;
  cursor: pointer;
  accent-color: #8a8886;
}

.zoom-value {
  min-width: 36px;
  cursor: pointer;
  text-align: right;
  user-select: none;
}

.zoom-fit {
  width: auto;
  padding: 0 6px;
  font-size: 11px;
}

.restore-overlay {
  position: absolute;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: light-dark(rgb(255 255 255 / 92%), rgb(24 24 27 / 90%));
  backdrop-filter: blur(2px);
}

.restore-card {
  width: min(460px, 100%);
  border: 1px solid light-dark(#d9dde3, var(--color-line-strong));
  border-radius: 12px;
  background: light-dark(#fff, var(--color-surface-raised));
  padding: 24px;
  color: light-dark(#232528, var(--color-neutral-800));
  box-shadow: 0 12px 32px rgb(0 0 0 / 16%);
}

.restore-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.restore-error {
  margin: 10px 0 0;
  border-radius: 6px;
  background: light-dark(#fef3f2, rgb(180 35 24 / 16%));
  padding: 10px 12px;
  font-size: 12.5px;
  line-height: 1.5;
  color: light-dark(#b42318, #fda29b);
  overflow-wrap: anywhere;
}

.restore-text {
  margin: 10px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: light-dark(#5c6067, var(--color-neutral-600));
}

.restore-btn {
  margin-top: 16px;
  height: 32px;
  border-radius: 6px;
  background: light-dark(#185abd, var(--color-blue-300));
  padding: 0 16px;
  font-size: 13px;
  font-weight: 500;
  color: light-dark(#fff, #101828);
  cursor: pointer;
}

.restore-btn:hover {
  filter: brightness(1.06);
}
</style>
