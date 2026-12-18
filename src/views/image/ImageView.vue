<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ArrowLeft, Bot, Download, Heart, ImagePlus, Images, LoaderCircle, Maximize2, Minus, Palette, Plus, RotateCcw, Settings2, SlidersHorizontal, Sparkles, X } from 'lucide-vue-next'
import { NSwitch, useMessage } from 'naive-ui'
import { imageStudio } from '../../services/imageStudio'
import { useImageStudioStore } from '../../stores/imageStudio'
import { useWorkbenchNavigation } from '../../utils/workbenchWindow'
import { getAppWindow } from '../../utils/window'
import type { Artwork, Job } from '../../types/imageStudio'
import WindowControls from '../coding/components/WindowControls.vue'
import StudioControls from './StudioControls.vue'
import StudioGallery from './StudioGallery.vue'
import PictureDetail from './PictureDetail.vue'
import Inspiration from './Inspiration.vue'
import LocalPicture from './LocalPicture.vue'

const studio = useImageStudioStore()
const { go } = useWorkbenchNavigation()
const route = useRoute()
const appWindow = getAppWindow()
const isStandalone = computed(() => route.name === 'image-window')
const toast = useMessage()
const drawer = ref(false)
const detailId = ref('')
const elapsed = ref(0)
const zoom = ref(1)
const agentBusy = ref(false)
const previewViewport = ref<HTMLElement | null>(null)
const narrow = window.matchMedia('(max-width: 720px)')
let stop: (() => void) | undefined
let disposed = false

async function refresh() {
  try { await studio.refresh() } catch (e) { toast.error(String(e)) }
}
onMounted(async () => {
  try {
    const off = await imageStudio.listen(refresh)
    if (disposed) return off()
    stop = off
  } catch (e) {
    toast.error(String(e))
  }
  await refresh()
})
onBeforeUnmount(() => {
  disposed = true
  stop?.()
})
watch(() => studio.pending, (pending, _, onCleanup) => {
  if (!pending) return
  const update = () => { elapsed.value = Math.floor((Date.now() - studio.startedAt) / 1000) }
  update()
  const timer = setInterval(update, 1000)
  onCleanup(() => clearInterval(timer))
}, { immediate: true })
watch(() => studio.selected?.id, () => {
  zoom.value = 1
})

function goBack() {
  if (isStandalone.value && appWindow) {
    void appWindow.close()
    return
  }
  void go('tools')
}
function setZoom(value: number) {
  zoom.value = Math.min(4, Math.max(0.25, Math.round(value * 100) / 100))
}
function zoomBy(delta: number) {
  setZoom(zoom.value + delta)
}
async function toggleAgentTools(enabled: boolean) {
  if (agentBusy.value) return
  agentBusy.value = true
  try {
    await studio.setAgentToolsEnabled(enabled)
    toast.success(enabled ? 'Agent 生图工具已开启' : 'Agent 生图工具已关闭')
  } catch (e) {
    toast.error(String(e))
  } finally {
    agentBusy.value = false
  }
}
async function onPreviewWheel(event: WheelEvent) {
  event.preventDefault()
  const viewport = previewViewport.value
  if (!viewport) {
    zoomBy(event.deltaY < 0 ? 0.1 : -0.1)
    return
  }
  const rect = viewport.getBoundingClientRect()
  const pointerX = event.clientX - rect.left
  const pointerY = event.clientY - rect.top
  const contentX = viewport.scrollLeft + pointerX
  const contentY = viewport.scrollTop + pointerY
  const before = zoom.value
  zoomBy(event.deltaY < 0 ? 0.1 : -0.1)
  await nextTick()
  const ratio = zoom.value / before
  viewport.scrollLeft = contentX * ratio - pointerX
  viewport.scrollTop = contentY * ratio - pointerY
}

function fill(prompt: string) {
  studio.prompt = prompt
  drawer.value = narrow.matches
  document.getElementById('image-prompt')?.focus()
}
async function submit() {
  if (studio.pending) return
  if (!studio.valid) {
    toast.warning('请确认生图渠道、模型和提示词。')
    return
  }
  drawer.value = false
  await studio.generate()
  await refresh()
}
async function cancel() {
  try { await imageStudio.cancel(studio.currentId) } catch (e) { toast.error(String(e)) }
}
async function favorite(art: Artwork) {
  try {
    await imageStudio.favorite(art.id, !art.favorite)
    await refresh()
  } catch (e) { toast.error(String(e)) }
}
async function download(art: Artwork) {
  try { await imageStudio.download(art) } catch (e) { toast.error(String(e)) }
}
function reuse(job: Job) {
  detailId.value = ''
  studio.reuse(job)
  drawer.value = narrow.matches
  toast.info('已复用参数，如需参考图请重新添加。')
}
async function reference(art: Artwork) {
  try {
    const data = await imageStudio.read(art.id, false)
    if (data.length > 14_000_000) return toast.warning('参考图不能超过 10 MB。')
    studio.reference = data
    detailId.value = ''
    studio.gallery = false
    drawer.value = narrow.matches
    toast.info(studio.supports('edit') ? '已添加参考图' : '请切换到支持编辑的渠道。')
  } catch (e) { toast.error(String(e)) }
}
</script>

<template>
  <div class="image-studio flex h-full flex-col bg-surface-app text-body text-neutral-700" @keydown.esc="drawer = false">
    <header data-drag-region class="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface-raised px-3">
      <button class="icon" data-no-drag :title="isStandalone ? '关闭生图窗口' : '返回工具箱'" @click="goBack"><ArrowLeft class="size-4" /></button>
      <h1 class="hidden text-title font-semibold text-neutral-900 sm:block">AI 生图</h1>
      <span v-if="imageStudio.isMock" class="rounded-md bg-surface-panel px-2 py-1 text-caption text-neutral-500" title="浏览器演示，仅返回内置样图">模拟</span>
      <div class="flex-1" />
      <nav data-no-drag class="flex rounded-card bg-surface-panel p-1">
        <button class="action" :aria-pressed="!studio.gallery" @click="studio.gallery = false"><Palette class="hidden size-4 sm:block" />工作台</button>
        <button class="action" :aria-pressed="studio.gallery" @click="studio.gallery = true; drawer = false"><Images class="hidden size-4 sm:block" />生图广场</button>
      </nav>
      <div class="flex-1" />
      <div
        data-no-drag
        class="agent-gate flex items-center gap-2 rounded-lg border border-line bg-surface-raised px-2.5 py-1.5"
        :title="studio.agentToolsEnabled
          ? 'Agent 可按当前会话权限调用生图工具。自动模式直接生成，确认模式先审批，计划模式禁用。'
          : '开启后允许 Agent 按当前会话权限调用默认生图渠道。'"
      >
        <Bot class="size-4 text-neutral-500" />
        <span class="whitespace-nowrap text-body-sm text-neutral-700">Agent 工具</span>
        <NSwitch
          size="small"
          :value="studio.agentToolsEnabled"
          :loading="agentBusy"
          aria-label="开启 Agent 生图工具"
          @update:value="toggleAgentTools"
        />
      </div>
      <button class="action" data-no-drag title="生图渠道设置" @click="go('image-settings')"><Settings2 class="size-4" /><span class="hidden md:inline">渠道设置</span></button>
      <WindowControls />
    </header>

    <StudioGallery v-if="studio.gallery" @open="detailId = $event" @favorite="favorite" />
    <main v-else class="relative flex min-h-0 flex-1 overflow-hidden">
      <button v-if="drawer" class="veil absolute inset-0 z-10 bg-black/20" aria-label="收起参数" @click="drawer = false" />
      <aside class="panel flex w-[320px] shrink-0 flex-col border-r border-line bg-surface-raised" :class="{ opened: drawer }">
        <div class="mobile items-center justify-between px-4 pt-3">创作参数<button class="icon" title="收起" @click="drawer = false"><X class="size-4" /></button></div>
        <StudioControls @submit="submit" />
        <div class="border-t border-line-subtle p-4">
          <button v-if="!studio.channels.length" class="primary" @click="go('image-settings')">配置生图渠道</button>
          <button v-else class="primary" :disabled="studio.pending || !studio.valid" @click="submit">
            <Sparkles class="size-4" />{{ studio.pending ? '正在生成' : '生成图片' }}
            <span class="text-caption opacity-80">· {{ studio.supports('n') ? studio.count : 1 }} 张</span>
          </button>
        </div>
      </aside>
      <section class="flex min-w-0 flex-1 flex-col">
        <div v-if="studio.error && !studio.pending" class="m-3 flex max-h-32 items-center gap-2 overflow-auto rounded-lg border border-line bg-surface-raised px-4 py-3" role="alert">
          <p class="flex-1 wrap-anywhere">{{ studio.error }}</p>
          <button class="action shrink-0 border border-line" :disabled="!studio.valid" @click="submit">重新生成</button>
        </div>
        <div v-if="studio.pending" class="m-auto grid justify-items-center gap-3 text-center" role="status">
          <LoaderCircle class="size-7 motion-safe:animate-spin" />
          <strong class="tnum font-medium">{{ studio.current ? '正在生成' : '正在提交' }} · {{ elapsed }} 秒</strong>
          <button class="action border border-line bg-surface-raised" :disabled="studio.current?.status !== 'running'" @click="cancel">停止等待</button>
          <p class="text-caption text-neutral-500">停止后渠道可能仍会计费</p>
        </div>
        <template v-else-if="studio.selected && studio.current">
          <div class="flex flex-wrap items-center justify-center gap-2 p-3">
            <button class="action" @click="detailId = studio.selected.id"><Maximize2 class="size-4" />查看详情</button>
            <button class="action" @click="reference(studio.selected)"><ImagePlus class="size-4" />用作参考图</button>
            <button class="action" @click="favorite(studio.selected)"><Heart class="size-4" :class="{ 'fill-current': studio.selected.favorite }" />{{ studio.selected.favorite ? '已收藏' : '收藏' }}</button>
            <button class="action" @click="download(studio.selected)"><Download class="size-4" />另存为</button>
          </div>
          <div
            ref="previewViewport"
            class="preview-viewport relative min-h-0 flex-1 overflow-auto"
            @wheel.ctrl.exact.prevent="onPreviewWheel"
          >
            <button
              class="preview-canvas mx-auto flex min-h-full min-w-full cursor-zoom-in items-center justify-center p-8"
              title="查看大图。按住 Ctrl 并滚动可缩放"
              @click="detailId = studio.selected.id"
            >
              <LocalPicture
                class="preview-image max-w-none object-contain"
                :style="{ width: zoom * 100 + '%', height: zoom * 100 + '%' }"
                :id="studio.selected.id"
                :alt="studio.current.prompt"
              />
            </button>
            <div class="preview-toolbar" data-no-drag @click.stop>
              <button class="icon" aria-label="缩小预览" title="缩小预览" :disabled="zoom <= 0.25" @click="zoomBy(-0.1)">
                <Minus class="size-4" />
              </button>
              <button class="preview-zoom-value tnum" aria-label="重置预览缩放" title="重置为 100%" @click="setZoom(1)">
                {{ Math.round(zoom * 100) }}%
              </button>
              <button class="icon" aria-label="放大预览" title="放大预览" :disabled="zoom >= 4" @click="zoomBy(0.1)">
                <Plus class="size-4" />
              </button>
              <button class="icon" aria-label="重置预览缩放" title="重置为 100%" @click="setZoom(1)">
                <RotateCcw class="size-3.5" />
              </button>
            </div>
          </div>
          <div class="flex justify-center gap-2 p-4">
            <button v-for="img in studio.current.images" :key="img.id" class="size-14 overflow-hidden rounded-lg border-2"
              :class="img.id === studio.selected.id ? 'border-neutral-800' : 'border-transparent'" @click="studio.selectedId = img.id">
              <LocalPicture :id="img.id" thumbnail class="size-full object-cover" :alt="studio.current.prompt" />
            </button>
          </div>
        </template>
        <div v-else class="flex min-h-0 flex-1 overflow-auto"><Inspiration class="my-auto" @choose="fill" /></div>
        <div class="mobile items-center gap-2 border-t border-line bg-surface-raised p-3">
          <button class="action shrink-0" @click="drawer = true"><SlidersHorizontal class="size-4" />创作参数</button>
          <button class="primary" :disabled="studio.pending" @click="studio.valid ? submit() : drawer = true">{{ studio.valid ? '生成图片' : '开始创作' }}</button>
        </div>
      </section>
    </main>
    <PictureDetail v-if="detailId" :id="detailId" @close="detailId = ''" @favorite="favorite" @reuse="reuse" @reference="reference" @download="download" />
  </div>
</template>

<style>
.image-studio button { cursor: pointer; }
.image-studio button:disabled { opacity: .4; cursor: not-allowed; }
.image-studio .icon, .image-studio .action, .image-studio .primary {
  display: inline-flex; align-items: center; justify-content: center;
  gap: 6px; padding: 6px 10px; border-radius: 8px; transition: background-color .15s;
}
.image-studio .icon { padding: 7px; }
.image-studio :is(.icon, .action):enabled:hover { background: var(--color-surface-hover); }
.image-studio nav .action[aria-pressed="true"] {
  color: var(--color-neutral-900); font-weight: 500;
  background: var(--color-surface-raised); box-shadow: var(--shadow-elev-1);
}
.image-studio .primary {
  color: var(--color-surface-raised); background: var(--color-neutral-900); width: 100%; height: 42px; font-weight: 500;
}
.image-studio .primary:enabled:hover { background: var(--color-neutral-700); }
.image-studio .preview-viewport {
  background-color: var(--color-surface-panel);
  background-image: radial-gradient(circle, color-mix(in srgb, var(--color-neutral-400) 18%, transparent) 1px, transparent 1px);
  background-size: 18px 18px;
}
.image-studio .preview-image { flex: none; }
.image-studio .preview-toolbar {
  position: sticky; bottom: 14px; z-index: 5;
  display: flex; width: max-content; align-items: center; gap: 2px;
  margin: -50px auto 14px; padding: 4px;
  border: 1px solid var(--color-line); border-radius: 11px;
  color: var(--color-neutral-700);
  background: color-mix(in srgb, var(--color-surface-raised) 92%, transparent);
  box-shadow: var(--shadow-elev-2); backdrop-filter: blur(12px);
}
.image-studio .preview-zoom-value {
  min-width: 52px; height: 30px; border-radius: 7px; font-size: 12px;
}
.image-studio .preview-zoom-value:hover { background: var(--color-surface-hover); }
.image-studio .mobile, .image-studio .veil { display: none; }
@media (max-width: 720px) {
  .image-studio .agent-gate { display: none; }
  .image-studio .panel { display: none; }
  .image-studio .panel.opened { display: flex; position: absolute; inset: 0 auto 0 0; max-width: 100%; z-index: 20; }
  .image-studio .mobile, .image-studio .veil { display: flex; }
}
</style>
