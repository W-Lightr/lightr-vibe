<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ImagePlus, Info, Plus, SlidersHorizontal, X } from 'lucide-vue-next'
import { useMessage } from 'naive-ui'
import { useImageStudioStore } from '../../stores/imageStudio'
import { imageStudio } from '../../services/imageStudio'
import { imageFilesFromClipboard } from '../../utils/imageAttachments'
import { useWorkbenchNavigation } from '../../utils/workbenchWindow'
import AppSelect from '../../components/AppSelect.vue'
import {
  alignImageEdge,
  dimensionsForRatio,
  inferImageResolution,
  normalizeImageSize,
  parseImageDimensions,
  type ImageResolution,
} from '../../utils/imageSize'

const emit = defineEmits<{ submit: [] }>()
const studio = useImageStudioStore()
const { go } = useWorkbenchNavigation()
const toast = useMessage()
const file = ref<HTMLInputElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const sizes = [
  { id: 'auto', name: '自动', ratioWidth: 1, ratioHeight: 1, w: 16, h: 16 },
  { id: 'square', name: '1:1', ratioWidth: 1, ratioHeight: 1, w: 16, h: 16 },
  { id: 'landscape', name: '3:2', ratioWidth: 3, ratioHeight: 2, w: 19, h: 13 },
  { id: 'portrait', name: '2:3', ratioWidth: 2, ratioHeight: 3, w: 13, h: 19 },
  { id: 'classic-landscape', name: '4:3', ratioWidth: 4, ratioHeight: 3, w: 18, h: 13 },
  { id: 'classic-portrait', name: '3:4', ratioWidth: 3, ratioHeight: 4, w: 13, h: 18 },
  { id: 'wide', name: '16:9', ratioWidth: 16, ratioHeight: 9, w: 20, h: 11 },
  { id: 'tall', name: '9:16', ratioWidth: 9, ratioHeight: 16, w: 11, h: 20 },
  { id: 'ultrawide', name: '21:9', ratioWidth: 21, ratioHeight: 9, w: 21, h: 9 },
  { id: 'ultratall', name: '9:21', ratioWidth: 9, ratioHeight: 21, w: 9, h: 21 },
]
const qualities = [
  { id: 'auto', name: '自动' },
  { id: 'high', name: '高' },
  { id: 'medium', name: '中' },
  { id: 'low', name: '低' },
  { id: 'xhigh', name: '增强' },
  { id: 'max', name: '最高' },
]
const resolutions = [
  { id: 'auto', name: 'Auto', note: '自动' },
  { id: '1K', name: '1K', note: '1024' },
  { id: '2K', name: '2K', note: '2048' },
  { id: '4K', name: '4K', note: '4096' },
] as const
const activeRatio = ref('square')
const customWidth = ref('1024')
const customHeight = ref('1024')
const alignTo16 = ref(true)
const countOptions = computed(() => Array.from({ length: studio.maxCount }, (_, index) => index + 1))
const activeResolution = computed<ImageResolution>(() => inferImageResolution(studio.size))
const selectedDimensions = computed(() => parseImageDimensions(studio.size))
const dimensionLabel = computed(() => studio.size === 'auto'
  ? '自动选择'
  : selectedDimensions.value
    ? `${selectedDimensions.value.width} × ${selectedDimensions.value.height}`
    : studio.size.replace('x', ' × '))

watch(() => studio.size, (size) => {
  const dimensions = parseImageDimensions(size)
  if (!dimensions) {
    activeRatio.value = 'auto'
    return
  }
  customWidth.value = String(dimensions.width)
  customHeight.value = String(dimensions.height)
  const resolution = inferImageResolution(size)
  if (resolution === 'custom') {
    const ratio = dimensions.width / dimensions.height
    activeRatio.value = sizes.find(item => item.id !== 'auto'
      && Math.abs(item.ratioWidth / item.ratioHeight - ratio) < 0.01)?.id ?? activeRatio.value
    return
  }
  const ratio = dimensions.width / dimensions.height
  activeRatio.value = sizes.find(item => item.id !== 'auto'
    && Math.abs(item.ratioWidth / item.ratioHeight - ratio) < 0.01)?.id ?? activeRatio.value
}, { immediate: true })

function dimensionsForControl(
  item: (typeof sizes)[number],
  resolution: Exclude<ImageResolution, 'auto' | 'custom'>,
) {
  return dimensionsForRatio(
    { width: item.ratioWidth, height: item.ratioHeight },
    resolution,
    alignTo16.value,
  )
}

function chooseRatio(item: (typeof sizes)[number]) {
  activeRatio.value = item.id
  if (item.id === 'auto') {
    studio.size = 'auto'
    return
  }
  const resolution = activeResolution.value === 'auto' || activeResolution.value === 'custom'
    ? '1K'
    : activeResolution.value
  const dimensions = dimensionsForControl(item, resolution)
  studio.size = `${dimensions.width}x${dimensions.height}`
}
function chooseResolution(id: string) {
  if (id === 'auto') {
    activeRatio.value = 'auto'
    studio.size = 'auto'
    return
  }
  if (id !== '1K' && id !== '2K' && id !== '4K') return
  const current = sizes.find(item => item.id === activeRatio.value && item.id !== 'auto')
    ?? sizes.find(item => item.id === 'square')
  if (!current) return
  activeRatio.value = current.id
  const dimensions = dimensionsForControl(current, id)
  studio.size = `${dimensions.width}x${dimensions.height}`
}
function ratioDimensions(item: (typeof sizes)[number]): string {
  if (item.id === 'auto') return '自动选择'
  const resolution = activeResolution.value === 'auto' || activeResolution.value === 'custom'
    ? '1K'
    : activeResolution.value
  const dimensions = dimensionsForControl(item, resolution)
  return `${dimensions.width} × ${dimensions.height}`
}
function applyCustomSize() {
  if (!studio.supports('size')) return
  const width = Number(customWidth.value)
  const height = Number(customHeight.value)
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) return
  const alignedWidth = alignTo16.value ? alignImageEdge(width) : width
  const alignedHeight = alignTo16.value ? alignImageEdge(height) : height
  const size = normalizeImageSize(`${alignedWidth}x${alignedHeight}`)
  if (!size) {
    toast.warning('单边不能超过 8192，总像素不能超过 24 MP。')
    return
  }
  studio.size = size
}

let loadId = 0
function attach(input?: File) {
  if (!input) return
  if (!studio.supports('edit')) return toast.warning('请先选择支持参考图的渠道。')
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(input.type) || input.size > 10 * 1024 * 1024) {
    return toast.warning('请选择 10 MB 以内的 PNG、JPEG 或 WebP 图片。')
  }
  const id = ++loadId
  const reader = new FileReader()
  reader.onload = () => {
    if (id === loadId && typeof reader.result === 'string') studio.reference = reader.result
  }
  reader.onerror = () => toast.error('无法读取图片，请重新选择。')
  reader.readAsDataURL(input)
}

function onSelect() {
  const input = file.value
  if (!input) return
  attach(input.files?.[0])
  input.value = ''
}

function paste(event: ClipboardEvent) {
  const image = imageFilesFromClipboard(event.clipboardData)[0]
  if (!image) return
  event.preventDefault()
  attach(image)
}

let disposed = false
let stop: (() => void) | undefined
onMounted(async () => {
  if (imageStudio.isMock) return
  try {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview')
    const unlisten = await getCurrentWebview().onDragDropEvent(async ({ payload }) => {
      if (payload.type !== 'drop' || !payload.paths.length) return
      const rect = panel.value?.getBoundingClientRect()
      const x = payload.position.x / window.devicePixelRatio
      const y = payload.position.y / window.devicePixelRatio
      if (!rect || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return
      try {
        const input = await imageStudio.droppedFile(payload.paths[0])
        if (!disposed) attach(input)
      } catch (e) {
        toast.error(String(e))
      }
    })
    if (disposed) unlisten()
    else stop = unlisten
  } catch {
    // 旧版 WebView 仍可通过系统文件选择器和粘贴导入。
  }
})
onBeforeUnmount(() => {
  ++loadId
  disposed = true
  stop?.()
})
</script>

<template>
  <div ref="panel" class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5 text-body"
    @dragover.prevent @drop.prevent="attach($event.dataTransfer?.files[0])" @paste="paste">
    <section class="grid gap-2">
      <div class="flex items-center justify-between">
        <span class="font-medium text-neutral-900">渠道与模型</span>
        <button class="flex items-center gap-1 text-caption text-neutral-500 hover:text-neutral-900"
          @click="go('image-settings')"><Plus class="size-3.5" />添加渠道</button>
      </div>
      <AppSelect
        v-if="studio.channels.length"
        block
        :model-value="studio.channelId"
        :options="[
          { label: '请选择渠道', value: '', disabled: true },
          ...studio.channels.map(item => ({ label: item.name, value: item.id })),
        ]"
        aria-label="渠道"
        @update:model-value="(value: string | number) => studio.selectChannel(String(value))"
      />
      <button v-else class="rounded-lg border border-dashed border-line-strong p-3 text-left text-neutral-500 hover:bg-surface-hover"
        @click="go('image-settings')">配置渠道后即可开始生成</button>
      <AppSelect
        v-if="studio.channel"
        block
        :model-value="studio.model"
        :options="studio.channel.models.map(item => ({ label: item, value: item }))"
        aria-label="生图模型"
        @update:model-value="(value: string | number) => (studio.model = String(value))"
      />
      <p v-if="studio.warning" class="text-neutral-600" role="alert">{{ studio.warning }}</p>
    </section>

    <section>
      <div class="mb-2 flex items-center justify-between">
        <label for="image-prompt" class="font-medium text-neutral-900">提示词</label>
        <button v-if="studio.prompt" class="text-caption text-neutral-500 hover:text-neutral-900" @click="studio.prompt = ''">清空</button>
      </div>
      <textarea id="image-prompt" v-model="studio.prompt" rows="4"
        class="field-focus block min-h-20 w-full resize-y rounded-lg border border-line bg-surface-app p-3 outline-none"
        placeholder="描述你想创作的画面、风格、构图与光线…"
        @keydown.ctrl.enter.prevent="emit('submit')" @keydown.meta.enter.prevent="emit('submit')" />
    </section>

    <section v-if="studio.supports('edit') || studio.reference">
      <div class="mb-2 flex items-center gap-2 font-medium text-neutral-900">参考图<span class="text-caption font-normal text-neutral-500">可选</span></div>
      <input ref="file" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onSelect" />
      <div v-if="studio.reference" class="flex items-center gap-3 rounded-lg border border-line p-2">
        <img :src="studio.reference" alt="参考图" class="size-14 rounded-md object-contain" />
        <button class="min-w-0 flex-1 text-left" @click="file?.click()">更换参考图</button>
        <button class="icon" title="移除参考图" @click="studio.reference = ''"><X class="size-4" /></button>
      </div>
      <button v-else class="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-line-strong py-3 text-neutral-500 hover:bg-surface-hover"
        @click="file?.click()"><ImagePlus class="size-4" />点击上传、拖入或粘贴图片</button>
      <p v-if="!studio.supports('edit')" role="alert">当前渠道不支持编辑，请移除参考图或切换渠道。</p>
    </section>

    <section data-testid="output-settings" class="space-y-4 rounded-card border border-line-subtle bg-surface-panel/60 p-3">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2 font-medium text-neutral-900"><SlidersHorizontal class="size-4" />输出设置</div>
        <span class="text-caption text-neutral-500">按渠道能力发送</span>
      </div>

      <div>
        <div class="mb-2 flex items-center justify-between">
          <span class="font-medium text-neutral-900">画质</span>
          <span class="text-caption text-neutral-500">质量档位</span>
        </div>
        <div class="grid grid-cols-3 gap-1.5">
          <button
            v-for="item in qualities"
            :key="item.id"
            class="choice h-8 min-w-0 px-1"
            :disabled="!studio.supports('quality')"
            :title="studio.supports('quality') ? `画质：${item.name}` : '当前渠道未声明画质能力'"
            :aria-pressed="studio.quality === item.id"
            @click="studio.quality = item.id"
          >{{ item.name }}</button>
        </div>
      </div>

      <div>
        <div class="mb-2 flex items-center justify-between">
          <span class="font-medium text-neutral-900">分辨率</span>
          <span data-testid="image-size-summary" class="tnum text-caption text-neutral-500">{{ dimensionLabel }}</span>
        </div>
        <div class="grid grid-cols-4 gap-1.5">
          <button
            v-for="item in resolutions"
            :key="item.id"
            class="choice grid h-10 min-w-0 place-items-center gap-0 px-1"
            :disabled="!studio.supports('size')"
            :title="studio.supports('size') ? `${item.name}：${item.note}` : '当前渠道未声明尺寸能力'"
            :aria-pressed="activeResolution === item.id"
            @click="chooseResolution(item.id)"
          >
            <span class="font-medium">{{ item.name }}</span>
            <span class="max-w-full truncate text-caption text-neutral-500">{{ item.note }}</span>
          </button>
        </div>
      </div>

      <div class="rounded-lg border border-line bg-surface-raised p-2.5">
        <div class="mb-2 flex items-center justify-between gap-2">
          <span class="font-medium text-neutral-900">自定义尺寸</span>
          <span class="text-caption text-neutral-500">W × H</span>
        </div>
        <div class="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          <label class="grid gap-1 text-caption text-neutral-500">W
            <input
              v-model="customWidth"
              type="number"
              min="1"
              max="8192"
              inputmode="numeric"
              :disabled="!studio.supports('size')"
              aria-label="宽度"
              @change="applyCustomSize"
            />
          </label>
          <span class="mt-5 text-neutral-400">↔</span>
          <label class="grid gap-1 text-caption text-neutral-500">H
            <input
              v-model="customHeight"
              type="number"
              min="1"
              max="8192"
              inputmode="numeric"
              :disabled="!studio.supports('size')"
              aria-label="高度"
              @change="applyCustomSize"
            />
          </label>
        </div>
        <div class="mt-2 flex items-center justify-between gap-2 text-caption text-neutral-500">
          <span>16 倍数对齐</span>
          <input
            v-model="alignTo16"
            type="checkbox"
            :disabled="!studio.supports('size')"
            aria-label="16 倍数对齐"
            @change="applyCustomSize"
          />
        </div>
        <p class="mt-2 flex items-start gap-1.5 leading-5 text-neutral-500">
          <Info class="mt-0.5 size-3.5 shrink-0" />渠道收到实际宽高，单边不超过 8192，总像素不超过 24 MP。
        </p>
      </div>

      <div>
        <div class="mb-2 flex items-center justify-between">
          <span class="font-medium text-neutral-900">宽高比</span>
          <span class="text-caption text-neutral-500">按当前分辨率精确换算</span>
        </div>
        <div class="grid grid-cols-5 gap-1.5">
          <button
            v-for="item in sizes"
            :key="item.id"
            class="choice grid h-12 min-w-0 place-items-center gap-0.5 px-1 py-1 text-caption"
            :disabled="!studio.supports('size')"
            :title="ratioDimensions(item)"
            :aria-label="`${item.name} ${ratioDimensions(item)}`"
            :aria-pressed="activeRatio === item.id"
            @click="chooseRatio(item)"
          >
            <span
              class="rounded-[2px] border-[1.5px]"
              :class="{ 'border-dashed': item.id === 'auto' }"
              :style="{ width: Math.min(item.w, 20) + 'px', height: Math.min(item.h, 20) + 'px' }"
            />
            <span class="font-medium">{{ item.name }}</span>
          </button>
        </div>
      </div>

      <div>
        <div class="mb-2 flex items-center justify-between">
          <span class="font-medium text-neutral-900">生成张数</span>
          <span class="text-caption text-neutral-500">最多 {{ studio.maxCount }} 张</span>
        </div>
        <div class="grid grid-cols-4 gap-1.5">
          <button
            v-for="n in countOptions"
            :key="n"
            class="choice tnum h-8"
            :disabled="!studio.supports('n')"
            :aria-pressed="studio.count === n"
            @click="studio.count = n"
          >{{ n }}</button>
        </div>
        <p v-if="studio.supports('n8')" class="mt-2 text-caption text-neutral-500">该渠道已明确声明 8 张生成能力。</p>
      </div>

      <div class="grid gap-2 border-t border-line-subtle pt-3">
        <div class="grid grid-cols-[1fr_auto] gap-2">
          <label class="grid gap-1 text-caption text-neutral-500">输出格式
            <AppSelect
              block
              :model-value="studio.format"
              :options="[{ label: 'PNG', value: 'png' }, { label: 'JPEG', value: 'jpeg' }, { label: 'WebP', value: 'webp' }]"
              :disabled="!studio.supports('output_format')"
              aria-label="输出格式"
              @update:model-value="(value: string | number) => { studio.format = String(value) as typeof studio.format; studio.transparent = false }"
            />
          </label>
          <label
            class="choice flex h-[34px] cursor-pointer items-center gap-2 self-end px-3"
            :class="{ 'pointer-events-none opacity-40': !studio.supports('background') || studio.format === 'jpeg' }"
            title="开启后生成无背景的透明图像，仅部分模型可用"
          >
            <input
              v-model="studio.transparent"
              type="checkbox"
              class="accent-neutral-900"
              :disabled="!studio.supports('background') || studio.format === 'jpeg'"
            />
            <span class="text-caption">透明背景</span>
          </label>
        </div>
        <p v-if="!studio.supports('quality') || !studio.supports('output_format') || !studio.supports('background')"
          class="text-caption leading-5 text-neutral-500">
          灰色选项表示当前渠道未声明对应能力，保存渠道时可在设置中调整。
        </p>
      </div>
    </section>
  </div>
</template>

<style scoped>
select, .choice, input:not([type="checkbox"]) {
  color: var(--color-neutral-700);
  background: var(--color-surface-raised);
  border: 1px solid var(--color-line);
  border-radius: 8px;
}
select, .choice { cursor: pointer; }
select { width: 100%; min-width: 0; padding: 7px 8px; }
input:not([type="checkbox"]) { width: 100%; min-width: 0; padding: 6px 8px; text-align: center; }
select:hover:enabled, .choice:hover:enabled { background: var(--color-surface-hover); }
select:disabled, input:disabled, .choice:disabled { cursor: not-allowed; }
.choice:disabled { opacity: .48; }
.choice:disabled:hover { background: var(--color-surface-raised); }
.choice[aria-pressed="true"] {
  border-color: var(--color-neutral-800);
  color: var(--color-neutral-900);
  background: var(--color-surface-app);
  font-weight: 500;
}
</style>
