<script setup lang="ts">
// 页面设置对话框：仿 GenOffice PaperSizeDialog / MarginDialog 的字段与校验。
// 纸张预设 + 方向 + 四边页边距，单位 cm；确认后写回草稿并影响导出。
import { computed, ref } from 'vue'
import { X } from 'lucide-vue-next'
import {
  PAPER_PRESETS,
  twipsToPx,
} from '../../../services/officeDocx'
import type { PageSetup } from '../../../types/office'

const props = defineProps<{ setup: PageSetup }>()
const emit = defineEmits<{
  apply: [setup: PageSetup]
  close: []
}>()

const TWIPS_PER_CM = 1440 / 2.54
const cm = (twips: number) => (twips / TWIPS_PER_CM).toFixed(2)
const toTwips = (value: number) => Math.round(value * TWIPS_PER_CM)

const paper = ref(findPreset(props.setup))
const orientation = ref<PageSetup['orientation']>(props.setup.orientation)
const margins = ref({
  top: cm(props.setup.marginTop),
  right: cm(props.setup.marginRight),
  bottom: cm(props.setup.marginBottom),
  left: cm(props.setup.marginLeft),
})

function findPreset(setup: PageSetup): string {
  const portraitW = Math.min(setup.widthTwips, setup.heightTwips)
  const portraitH = Math.max(setup.widthTwips, setup.heightTwips)
  const match = PAPER_PRESETS.find(
    (preset) => Math.abs(preset.width - portraitW) < 50 && Math.abs(preset.height - portraitH) < 50,
  )
  return match?.label ?? 'Custom'
}

/** 当前编辑中的预览设置（页面设置基于它累积修改，避免互相覆盖） */
const preview = ref<PageSetup>({ ...props.setup })

const widthCm = computed(() => cm(Math.min(preview.value.widthTwips, preview.value.heightTwips)))
const heightCm = computed(() => cm(Math.max(preview.value.widthTwips, preview.value.heightTwips)))

const parsedMargins = computed(() => ({
  top: toTwips(Number(margins.value.top) || 0),
  right: toTwips(Number(margins.value.right) || 0),
  bottom: toTwips(Number(margins.value.bottom) || 0),
  left: toTwips(Number(margins.value.left) || 0),
}))

/** Word 要求正文区至少留 1 英寸（1440 twips） */
const bodyWidthTwips = computed(() =>
  Math.min(preview.value.widthTwips, preview.value.heightTwips) -
  parsedMargins.value.left -
  parsedMargins.value.right,
)
const bodyHeightTwips = computed(() =>
  Math.max(preview.value.widthTwips, preview.value.heightTwips) -
  parsedMargins.value.top -
  parsedMargins.value.bottom,
)
const invalid = computed(
  () => bodyWidthTwips.value < 1440 || bodyHeightTwips.value < 1440 || Object.values(parsedMargins.value).some((v) => v < 0),
)

function choosePreset(label: string): void {
  paper.value = label
  const preset = PAPER_PRESETS.find((item) => item.label === label)
  if (!preset) return
  const w = orientation.value === 'landscape' ? preset.height : preset.width
  const h = orientation.value === 'landscape' ? preset.width : preset.height
  preview.value = { ...preview.value, widthTwips: w, heightTwips: h, orientation: orientation.value }
}

function setOrientation(next: PageSetup['orientation']): void {
  orientation.value = next
  const base = preview.value
  const w = Math.min(base.widthTwips, base.heightTwips)
  const h = Math.max(base.widthTwips, base.heightTwips)
  preview.value = {
    ...base,
    widthTwips: next === 'landscape' ? h : w,
    heightTwips: next === 'landscape' ? w : h,
    orientation: next,
  }
}

function submit(): void {
  if (invalid.value) return
  const base = preview.value.widthTwips > 0 ? preview.value : props.setup
  emit('apply', {
    ...base,
    ...parsedMargins.value,
    orientation: orientation.value,
  })
}
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal" role="dialog" aria-label="页面设置">
      <div class="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 class="text-title font-semibold text-neutral-900">页面设置</h2>
        <button class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-neutral-500 hover:bg-surface-hover" @click="emit('close')">
          <X class="h-4 w-4" />
        </button>
      </div>

      <div class="flex flex-col gap-4 px-5 py-5">
        <div>
          <p class="mb-2 text-body-sm font-medium text-neutral-800">纸张</p>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="preset in PAPER_PRESETS"
              :key="preset.label"
              class="rounded-md border px-3 py-1.5 text-caption transition-colors"
              :class="paper === preset.label ? 'border-[#185abd] bg-[#e8f0fe] text-[#185abd]' : 'border-line text-neutral-600 hover:bg-surface-hover'"
              @click="choosePreset(preset.label)"
            >
              {{ preset.label }}
            </button>
            <span v-if="paper === 'Custom'" class="rounded-md border border-[#185abd] bg-[#e8f0fe] px-3 py-1.5 text-caption text-[#185abd]">
              自定义
            </span>
          </div>
          <p class="mt-2 text-caption text-neutral-500">
            宽 {{ widthCm }} cm × 高 {{ heightCm }} cm（缩放预览宽度 {{ Math.round(twipsToPx(Math.min(preview.widthTwips, preview.heightTwips))) }}px）
          </p>
        </div>

        <div>
          <p class="mb-2 text-body-sm font-medium text-neutral-800">方向</p>
          <div class="flex gap-2">
            <button
              class="rounded-md border px-3 py-1.5 text-caption"
              :class="orientation === 'portrait' ? 'border-[#185abd] bg-[#e8f0fe] text-[#185abd]' : 'border-line text-neutral-600'"
              @click="setOrientation('portrait')"
            >
              纵向
            </button>
            <button
              class="rounded-md border px-3 py-1.5 text-caption"
              :class="orientation === 'landscape' ? 'border-[#185abd] bg-[#e8f0fe] text-[#185abd]' : 'border-line text-neutral-600'"
              @click="setOrientation('landscape')"
            >
              横向
            </button>
          </div>
        </div>

        <div>
          <p class="mb-2 text-body-sm font-medium text-neutral-800">页边距（厘米）</p>
          <div class="grid grid-cols-2 gap-3">
            <label v-for="(_, side) in margins" :key="side" class="flex items-center gap-2">
              <span class="w-12 text-caption text-neutral-600">{{ { top: '上', right: '右', bottom: '下', left: '左' }[side] }}</span>
              <input
                v-model="margins[side]"
                type="number"
                step="0.1"
                min="0"
                class="field-focus h-8 w-full rounded-md border border-line px-2 text-body"
              />
            </label>
          </div>
          <p v-if="invalid" class="mt-2 text-caption text-red-600">页边距过大，正文区不足 2.54 cm。</p>
        </div>
      </div>

      <div class="flex justify-end gap-2 border-t border-line px-5 py-3">
        <button class="rounded-md border border-line px-4 py-1.5 text-caption text-neutral-700 hover:bg-surface-hover" @click="emit('close')">取消</button>
        <button class="rounded-md bg-[#185abd] px-4 py-1.5 text-caption font-medium text-white hover:bg-[#124a9e] disabled:opacity-40" :disabled="invalid" @click="submit">确定</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(0 0 0 / 50%);
  backdrop-filter: blur(4px);
}

.modal {
  width: 460px;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 20px 25px rgb(0 0 0 / 10%);
}
</style>
