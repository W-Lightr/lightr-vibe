<script setup lang="ts">
// OOXML 样式工具：检查 docx 并批量改样式字体（改的是 XML，未编辑内容原样保留）。
// 面向“把全部二级标题改成宋体”这类需求；单条改字体仍可在编辑器里直接做。
import { computed, ref, watch } from 'vue'
import { NModal, useMessage } from 'naive-ui'
import { FileText, LoaderCircle, Wand2 } from 'lucide-vue-next'
import AppSelect from '../../../components/AppSelect.vue'
import { officeOoxml, type OoxmlInspect } from '../../../services/officeOoxml'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const toast = useMessage()

const loading = ref(false)
const applying = ref(false)
const path = ref('')
const inspected = ref<OoxmlInspect | null>(null)
const styleId = ref<string>('')
const font = ref('宋体')
const sizePt = ref<string>('')
const report = ref<{ outputPath: string; summaries: string[] } | null>(null)
const errorText = ref('')

const styleOptions = computed(() =>
  (inspected.value?.styles ?? []).map((style) => ({
    label: `${style.id}${style.name ? ` · ${style.name}` : ''}${style.font ? `（${style.font}）` : ''}`,
    value: style.id,
  })),
)
const summary = computed(() => {
  const info = inspected.value
  if (!info) return ''
  return `${info.blocks.length} 块 · ${info.styles.length} 样式 · 页眉 ${info.hasHeader ? '有' : '无'} · 页脚 ${
    info.hasFooter ? '有' : '无'
  } · 批注 ${info.comments} · 修订 ${info.revisions} · 节 ${info.sections}`
})

watch(
  () => props.open,
  (open) => {
    if (!open) return
    path.value = ''
    inspected.value = null
    styleId.value = ''
    font.value = '宋体'
    sizePt.value = ''
    report.value = null
    errorText.value = ''
  },
)

async function pick(): Promise<void> {
  errorText.value = ''
  try {
    const selected = await officeOoxml.pickDocx()
    if (!selected) return
    loading.value = true
    path.value = selected
    inspected.value = await officeOoxml.inspect(selected)
    const firstHeading = inspected.value.blocks.find((block) => block.headingLevel !== null)
    styleId.value = firstHeading?.styleId ?? inspected.value.styles[0]?.id ?? ''
    font.value = firstHeading?.font ?? '宋体'
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  } finally {
    loading.value = false
  }
}

async function apply(): Promise<void> {
  if (!path.value || !styleId.value) return
  const size = Number.parseFloat(sizePt.value)
  applying.value = true
  errorText.value = ''
  try {
    report.value = await officeOoxml.patch(path.value, [
      {
        op: 'set_style_font',
        styleId: styleId.value,
        font: font.value.trim() || undefined,
        sizePt: Number.isFinite(size) && size > 0 ? size : undefined,
        includeDirect: true,
      },
    ])
    toast.success('已生成新文件，原文件未改动')
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  } finally {
    applying.value = false
  }
}

async function copyPath(): Promise<void> {
  if (!report.value) return
  try {
    await navigator.clipboard.writeText(report.value.outputPath)
    toast.success('已复制输出路径')
  } catch {
    toast.error('复制失败')
  }
}

function close(): void {
  if (loading.value || applying.value) return
  emit('close')
}
</script>

<template>
  <NModal
    :show="props.open"
    preset="card"
    :style="{ width: '620px', maxWidth: '92vw' }"
    :bordered="false"
    title="Word 样式工具（OOXML）"
    @update:show="(value: boolean) => !value && close()"
  >
    <div class="flex flex-col gap-3 text-body-sm">
      <p class="text-caption leading-relaxed text-neutral-500">
        直接修改 docx 的样式定义：未编辑的内容（页眉页脚、批注、域、图表等）保持原样。适合“把所有二级标题改成宋体”这类批量格式。
      </p>

      <div class="flex items-center gap-2">
        <button
          class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-hover"
          :disabled="loading || applying"
          @click="pick"
        >
          <FileText class="h-3.5 w-3.5" />
          选择 docx
        </button>
        <span class="min-w-0 flex-1 truncate text-caption text-neutral-500" :title="path">
          {{ path || '未选择文件' }}
        </span>
      </div>

      <p v-if="loading" class="flex items-center gap-1.5 text-caption text-neutral-500">
        <LoaderCircle class="h-3.5 w-3.5 animate-spin" /> 正在解析…
      </p>
      <p v-if="summary" class="rounded-lg border border-line bg-surface-raised px-3 py-2 text-caption text-neutral-600">
        {{ summary }}
      </p>

      <template v-if="inspected">
        <div class="grid gap-2 rounded-lg border border-line bg-white p-3">
          <label class="grid gap-1 text-caption text-neutral-500">
            样式
            <AppSelect
              block
              :model-value="styleId"
              :options="styleOptions"
              aria-label="要修改的样式"
              @update:model-value="(value: string | number) => (styleId = String(value))"
            />
          </label>
          <div class="grid grid-cols-2 gap-2">
            <label class="grid gap-1 text-caption text-neutral-500">
              字体
              <input
                v-model="font"
                class="field-focus h-8 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                placeholder="如：宋体 / SimSun"
              />
            </label>
            <label class="grid gap-1 text-caption text-neutral-500">
              字号（可选，pt）
              <input
                v-model="sizePt"
                inputmode="decimal"
                class="field-focus h-8 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                placeholder="如：14"
              />
            </label>
          </div>
          <p class="text-micro text-neutral-400">
            会同时刷新使用该样式的段落里已有的直接格式（Word 中直接格式优先，只改样式可能看不到变化）。
          </p>
          <button
            class="mt-1 flex w-fit cursor-pointer items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-body-sm font-medium text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-300"
            :disabled="applying || !font.trim()"
            @click="apply"
          >
            <LoaderCircle v-if="applying" class="h-3.5 w-3.5 animate-spin" />
            <Wand2 v-else class="h-3.5 w-3.5" />
            应用到该样式并另存
          </button>
        </div>
      </template>

      <div v-if="report" class="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-caption text-emerald-800">
        <p class="font-medium">已生成：{{ report.outputPath }}</p>
        <p v-for="line in report.summaries" :key="line" class="mt-0.5">{{ line }}</p>
        <button class="mt-1 cursor-pointer text-emerald-700 underline" @click="copyPath">复制路径</button>
      </div>

      <p v-if="errorText" class="text-caption text-red-600">{{ errorText }}</p>
    </div>
  </NModal>
</template>
