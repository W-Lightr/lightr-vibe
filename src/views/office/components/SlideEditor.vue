<script setup lang="ts">
// Vue-Konva 演示编辑器：多页画布 + 文本拖拽 + pptx 导出。
// why: 先用最小元素模型（文本）打通「可视化编辑 → 真实 pptx」，
// 图片/形状/缩放后续再扩展。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import { FileDown, Plus, Trash2 } from 'lucide-vue-next'
import { Stage, Layer, Rect, Text as KonvaText } from 'vue-konva/core'
import 'konva/lib/shapes/Rect'
import 'konva/lib/shapes/Text'
import pptxgen from 'pptxgenjs'
import { createId } from '../../../utils/id'
import {
  onSlideDeckUpdated,
  registerSlideDeck,
  updateSlideDeck,
} from '../../../services/officeService'
import { saveBlob } from '../../../services/fileSave'
import type { SlideDeckSnapshot, SlidePage, SlideTextElement } from '../../../types/office'
import { touchRecent } from '../../../services/officeRecent'

const CANVAS_WIDTH = 720
const CANVAS_HEIGHT = 405
const DECK_ID = 'office-slide-deck'
const DECK_DRAFT_KEY = 'lightr.office.slideDraft.v1'
const DECK_TITLE = '演示文稿'

interface SlideDeckDraft {
  version: 1
  slides: SlidePage[]
  activeSlideId: string
  updatedAt: number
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

function loadDeckDraft(): SlideDeckDraft | null {
  try {
    const raw = localStorage.getItem(DECK_DRAFT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SlideDeckDraft>
    if (parsed.version !== 1 || !Array.isArray(parsed.slides) || parsed.slides.length === 0) {
      return null
    }
    if (!parsed.slides.every(isSlidePage) || typeof parsed.activeSlideId !== 'string') return null
    return parsed as SlideDeckDraft
  } catch {
    return null
  }
}

function persistDeckDraft(nextSlides: SlidePage[], nextActiveId: string): void {
  try {
    localStorage.setItem(
      DECK_DRAFT_KEY,
      JSON.stringify({
        version: 1,
        slides: nextSlides,
        activeSlideId: nextActiveId,
        updatedAt: Date.now(),
      } satisfies SlideDeckDraft),
    )
  } catch {
    // 配额 / 隐私模式：不阻塞编辑
  }
}

const toast = useMessage()
const exporting = ref(false)
const slides = ref<SlidePage[]>([])
const activeSlideId = ref('')
const selectedId = ref<string | null>(null)

function createText(overrides: Partial<SlideTextElement> = {}): SlideTextElement {
  return {
    id: createId('slide-text'),
    x: 60,
    y: 140,
    width: 420,
    text: '新文本',
    fontSize: 20,
    fill: '#171717',
    ...overrides,
  }
}

function createSlide(index: number): SlidePage {
  return {
    id: createId('slide'),
    title: `幻灯片 ${index}`,
    elements: [],
  }
}

function init(): void {
  const first: SlidePage = {
    id: createId('slide'),
    title: '幻灯片 1',
    elements: [
      createText({
        x: 48,
        y: 48,
        width: 620,
        text: '点击编辑标题',
        fontSize: 32,
      }),
    ],
  }
  slides.value = [first]
  activeSlideId.value = first.id
  selectedId.value = first.elements[0]?.id ?? null
}

init()

// 恢复上次的 deck：离开首页再回来、或重开窗口都不丢内容
const restoredDeck = loadDeckDraft()
if (restoredDeck) {
  slides.value = restoredDeck.slides
  activeSlideId.value = restoredDeck.activeSlideId
}

const activeSlide = computed(
  () => slides.value.find((slide) => slide.id === activeSlideId.value) ?? slides.value[0],
)

const selectedElement = computed(
  () => activeSlide.value?.elements.find((element) => element.id === selectedId.value) ?? null,
)

let syncTimer: ReturnType<typeof setTimeout> | null = null
let unlistenSlides: (() => void) | null = null

function syncDeck(): void {
  void updateSlideDeck(DECK_ID, slides.value, activeSlideId.value).catch(() => undefined)
  persistDeckDraft(slides.value, activeSlideId.value)
  touchRecent('slide', DECK_TITLE)
}

function scheduleSync(): void {
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(syncDeck, 400)
}

function applyRemoteDeck(snapshot: SlideDeckSnapshot): void {
  if (snapshot.deckId !== DECK_ID) return
  if (
    JSON.stringify(snapshot.slides) === JSON.stringify(slides.value) &&
    snapshot.activeSlideId === activeSlideId.value
  ) {
    return
  }
  slides.value = snapshot.slides
  activeSlideId.value = snapshot.activeSlideId
  selectedId.value = null
  // AI 修改 / 撤销后同样落草稿，避免回首页再进来读到旧内容
  persistDeckDraft(snapshot.slides, snapshot.activeSlideId)
  touchRecent('slide', DECK_TITLE)
}

watch([slides, activeSlideId], scheduleSync, { deep: true })

onMounted(async () => {
  await registerSlideDeck(DECK_ID, slides.value, activeSlideId.value).catch(() => undefined)
  touchRecent('slide', DECK_TITLE)
  persistDeckDraft(slides.value, activeSlideId.value)
  unlistenSlides = await onSlideDeckUpdated(applyRemoteDeck)
})

onBeforeUnmount(() => {
  // 防抖窗口里的最后一次改动先落盘再卸载
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = null
    syncDeck()
  }
  unlistenSlides?.()
  unlistenSlides = null
})

const stageConfig = { width: CANVAS_WIDTH, height: CANVAS_HEIGHT }
const backgroundConfig = {
  x: 0,
  y: 0,
  width: CANVAS_WIDTH,
  height: CANVAS_HEIGHT,
  fill: '#ffffff',
  stroke: '#e5e7eb',
  strokeWidth: 1,
}

function textConfig(element: SlideTextElement): Record<string, unknown> {
  return {
    x: element.x,
    y: element.y,
    width: element.width,
    text: element.text,
    fontSize: element.fontSize,
    fill: element.fill,
    fontFamily: 'Arial, "Noto Sans SC", sans-serif',
    draggable: true,
  }
}

function selectElement(id: string): void {
  selectedId.value = id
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
  selectedId.value = element.id
}

function removeSelected(): void {
  const slide = activeSlide.value
  if (!slide || !selectedId.value) return
  slide.elements = slide.elements.filter((element) => element.id !== selectedId.value)
  selectedId.value = null
}

function setSelectedText(value: string): void {
  if (selectedElement.value) selectedElement.value.text = value
}

function setSelectedFontSize(value: string): void {
  const size = Number(value)
  if (!selectedElement.value || !Number.isFinite(size)) return
  selectedElement.value.fontSize = Math.min(96, Math.max(8, Math.round(size)))
}

function setSelectedFill(value: string): void {
  if (selectedElement.value) selectedElement.value.fill = value
}

function addSlide(): void {
  const slide = createSlide(slides.value.length + 1)
  slides.value.push(slide)
  activeSlideId.value = slide.id
  selectedId.value = null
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
  }
}

function selectSlide(id: string): void {
  activeSlideId.value = id
  selectedId.value = null
}

async function exportPptx(): Promise<void> {
  if (exporting.value) return
  exporting.value = true
  try {
    const pptx = new pptxgen()
    pptx.layout = 'LAYOUT_16x9'
    for (const page of slides.value) {
      const slide = pptx.addSlide()
      slide.background = { color: 'FFFFFF' }
      for (const element of page.elements) {
        slide.addText(element.text, {
          x: (element.x / CANVAS_WIDTH) * 10,
          y: (element.y / CANVAS_HEIGHT) * 5.625,
          w: (element.width / CANVAS_WIDTH) * 10,
          h: 0.8,
          fontSize: element.fontSize,
          color: element.fill.replace('#', ''),
          fontFace: 'Arial',
        })
      }
    }
    const output = await pptx.write({ outputType: 'blob' })
    const blob =
      output instanceof Blob
        ? output
        : new Blob([output as ArrayBuffer], {
            type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          })
    const saved = await saveBlob(blob, '演示文稿.pptx')
    if (saved) toast.success('已导出 PPT')
  } catch (error) {
    toast.error(`导出失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col bg-surface-app">
    <div class="flex h-12 shrink-0 items-center gap-3 border-b border-line-subtle bg-surface-raised px-4">
      <span class="text-title font-semibold text-neutral-900">演示</span>
      <span class="text-caption text-neutral-500">Vue-Konva</span>
      <span class="flex-1" />
      <button
        class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-surface-raised px-2.5 py-1.5 text-caption font-medium text-neutral-700 transition-colors hover:bg-surface-hover hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="exporting"
        @click="exportPptx"
      >
        <FileDown class="h-3.5 w-3.5" />
        {{ exporting ? '导出中…' : '导出 PPT' }}
      </button>
    </div>

    <div class="flex h-10 shrink-0 items-center gap-2 border-b border-line-subtle bg-surface-raised px-3">
      <button
        class="flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-caption text-neutral-600 hover:bg-surface-hover hover:text-neutral-900"
        @click="addText"
      >
        <Plus class="h-3.5 w-3.5" />
        文本
      </button>
      <button
        class="flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-caption text-neutral-600 hover:bg-surface-hover hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="!selectedElement"
        @click="removeSelected"
      >
        <Trash2 class="h-3.5 w-3.5" />
        删除
      </button>
      <span class="mx-1 h-4 w-px bg-line" />
      <input
        v-if="selectedElement"
        :value="selectedElement.text"
        class="field-focus h-7 min-w-0 flex-1 rounded-md border border-line bg-surface-raised px-2 text-body-sm text-neutral-800 outline-none"
        placeholder="文本内容"
        @input="setSelectedText(($event.target as HTMLInputElement).value)"
      />
      <input
        v-if="selectedElement"
        type="number"
        min="8"
        max="96"
        :value="selectedElement.fontSize"
        class="field-focus h-7 w-16 rounded-md border border-line bg-surface-raised px-2 text-body-sm text-neutral-800 outline-none"
        title="字号"
        @input="setSelectedFontSize(($event.target as HTMLInputElement).value)"
      />
      <input
        v-if="selectedElement"
        type="color"
        :value="selectedElement.fill"
        class="h-7 w-8 cursor-pointer rounded-md border border-line bg-surface-raised p-0.5"
        title="颜色"
        @input="setSelectedFill(($event.target as HTMLInputElement).value)"
      />
      <span v-if="!selectedElement" class="text-caption text-neutral-500">选中画布中的文本后可编辑属性</span>
    </div>

    <div class="flex min-h-0 flex-1">
      <aside class="flex w-40 shrink-0 flex-col border-r border-line-subtle bg-surface-panel p-2">
        <div class="flex items-center justify-between px-1 pb-2">
          <span class="text-caption font-medium text-neutral-600">幻灯片</span>
          <button
            class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-neutral-500 hover:bg-surface-hover hover:text-neutral-900"
            title="新建幻灯片"
            @click="addSlide"
          >
            <Plus class="h-3.5 w-3.5" />
          </button>
        </div>
        <div class="flex min-h-0 flex-1 flex-col gap-1.5 overflow-auto">
          <button
            v-for="(page, index) in slides"
            :key="page.id"
            class="w-full cursor-pointer rounded-md border p-1 text-left transition-colors"
            :class="
              page.id === activeSlideId
                ? 'border-neutral-900 bg-surface-raised'
                : 'border-line-subtle bg-surface-raised hover:border-line-strong'
            "
            @click="selectSlide(page.id)"
          >
            <div class="flex aspect-video w-full flex-col justify-center rounded bg-white px-1.5 py-1">
              <span class="truncate text-micro text-neutral-700">{{ page.title }}</span>
              <span class="truncate text-micro text-neutral-400">
                {{ page.elements[0]?.text || '空白' }}
              </span>
            </div>
            <span class="mt-1 block text-micro text-neutral-500">{{ index + 1 }}</span>
          </button>
        </div>
        <button
          class="mt-2 flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md text-caption text-neutral-600 hover:bg-surface-hover hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="slides.length <= 1"
          @click="removeSlide"
        >
          <Trash2 class="h-3.5 w-3.5" />
          删除当前页
        </button>
      </aside>

      <div class="min-h-0 min-w-0 flex-1 overflow-auto bg-surface-app p-6">
        <div class="mx-auto w-[720px] max-w-full">
          <div class="overflow-hidden rounded-card border border-line-subtle bg-white shadow-elev-1">
            <Stage :config="stageConfig">
              <Layer>
                <Rect :config="backgroundConfig" />
                <KonvaText
                  v-for="element in activeSlide?.elements ?? []"
                  :key="element.id"
                  :config="textConfig(element)"
                  @click="selectElement(element.id)"
                  @dragend="onDragEnd(element, $event)"
                />
              </Layer>
            </Stage>
          </div>
        </div>
      </div>
    </div>

    <footer class="flex h-8 shrink-0 items-center justify-between border-t border-line-subtle bg-surface-raised px-4 text-caption text-neutral-500">
      <span>演示模式 · 文本可拖拽</span>
      <span class="tnum">{{ slides.length }} 页</span>
    </footer>
  </section>
</template>
