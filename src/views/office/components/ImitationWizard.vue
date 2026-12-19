<script setup lang="ts">
// 仿写向导：选参考文档 → 确认结构画像 → 填主题并生成指令。
// P0 不额外调用模型：结构/版式确定性提取，正文交给 Office Agent 写。
import { computed, ref, watch } from 'vue'
import { NButton, NCheckbox, NInput, NModal, NSelect } from 'naive-ui'
import { FileText, LoaderCircle, Sparkles } from 'lucide-vue-next'
import { openOfficeFile } from '../../../services/openOfficeFile'
import {
  buildDocProfile,
  buildImitationPrompt,
  imitationDisplay,
  ROLE_LABEL,
  type DocProfile,
  type ProfileRole,
} from '../../../services/officeImitation'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{
  close: []
  submit: [payload: { prompt: string; display: string }]
}>()

interface EditableSection {
  role: ProfileRole
  text: string
  paragraphs: number
  sample?: string
  included: boolean
}

const step = ref<1 | 2 | 3>(1)
const loading = ref(false)
const errorText = ref('')
const profile = ref<DocProfile | null>(null)
const sections = ref<EditableSection[]>([])
const topic = ref('')
const budget = ref<number>(0)
const notes = ref('')

const budgetOptions = [
  { label: '按参考结构自然展开', value: 0 },
  { label: '约 800 字', value: 800 },
  { label: '约 1500 字', value: 1500 },
  { label: '约 2500 字', value: 2500 },
  { label: '约 4000 字', value: 4000 },
]

const includedCount = computed(() => sections.value.filter((section) => section.included).length)
const canSubmit = computed(() => topic.value.trim().length > 0 && includedCount.value > 0)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    step.value = 1
    loading.value = false
    errorText.value = ''
    profile.value = null
    sections.value = []
    topic.value = ''
    budget.value = 0
    notes.value = ''
  },
)

async function pickReference(): Promise<void> {
  errorText.value = ''
  loading.value = true
  try {
    const file = await openOfficeFile()
    if (!file) return
    if (file.kind !== 'doc') {
      errorText.value = '请选择 Word 文档（.docx / .doc / .md 等）作为参考。'
      return
    }
    const next = buildDocProfile(file.data.content, file.data.pageSetup, {
      title: file.title,
      skipped: file.data.skipped,
    })
    if (!next.sections.length) {
      errorText.value = '这份文档没有可用标题结构，换一份带章节的文档试试。'
      return
    }
    profile.value = next
    sections.value = next.sections.map((section) => ({ ...section, included: true }))
    step.value = 2
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '读取参考文档失败'
  } finally {
    loading.value = false
  }
}

function submit(): void {
  if (!profile.value || !canSubmit.value) return
  const chosen = sections.value.filter((section) => section.included)
  const prompt = buildImitationPrompt(profile.value, {
    topic: topic.value,
    totalChars: budget.value,
    notes: notes.value,
    sections: chosen.map(({ role, text, paragraphs, sample }) => ({ role, text, paragraphs, sample })),
  })
  emit('submit', { prompt, display: imitationDisplay(profile.value, topic.value) })
}

function close(): void {
  if (loading.value) return
  emit('close')
}
</script>

<template>
  <NModal
    :show="props.open"
    preset="card"
    :style="{ width: '680px', maxWidth: '92vw' }"
    :bordered="false"
    :mask-closable="!loading"
    title="仿照文档写作"
    @update:show="(value: boolean) => !value && close()"
  >
    <div class="flex min-h-[380px] flex-col">
      <!-- 步骤条 -->
      <div class="mb-4 flex items-center gap-2 text-caption text-neutral-500">
        <span :class="step >= 1 ? 'text-neutral-900 font-medium' : ''">1 选择参考</span>
        <span class="text-neutral-300">/</span>
        <span :class="step >= 2 ? 'text-neutral-900 font-medium' : ''">2 确认结构</span>
        <span class="text-neutral-300">/</span>
        <span :class="step >= 3 ? 'text-neutral-900 font-medium' : ''">3 填写主题</span>
      </div>

      <p v-if="errorText" class="mb-3 rounded-md bg-red-50 px-3 py-2 text-caption text-red-600">
        {{ errorText }}
      </p>

      <!-- 1 选择参考 -->
      <div v-if="step === 1" class="flex flex-1 flex-col items-center justify-center gap-3 py-8 text-center">
        <FileText class="h-10 w-10 text-neutral-300" />
        <p class="text-body text-neutral-700">选一份以前写过的文档作为参考</p>
        <p class="max-w-[420px] text-caption leading-relaxed text-neutral-500">
          会读取它的章节结构、表格位置与标题版式，作为新文档的骨架；正文由 AI 重新撰写，不会照抄原句。
        </p>
        <button
          class="mt-2 flex cursor-pointer items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2 text-body text-white transition-colors hover:bg-neutral-800 disabled:cursor-wait disabled:bg-neutral-400"
          :disabled="loading"
          @click="pickReference"
        >
          <LoaderCircle v-if="loading" class="h-4 w-4 animate-spin" />
          {{ loading ? '正在解析…' : '选择文档' }}
        </button>
        <p class="text-micro text-neutral-400">支持 .docx / .doc / .md / .pdf（后两者按纯文本导入）</p>
      </div>

      <!-- 2 确认结构 -->
      <div v-else-if="step === 2 && profile" class="flex min-h-0 flex-1 flex-col">
        <div class="mb-3 rounded-lg border border-line bg-surface-raised px-3 py-2.5 text-caption text-neutral-600">
          <p class="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span class="font-medium text-neutral-800">{{ profile.title }}</span>
            <span>{{ profile.sections.length }} 个章节</span>
            <span>{{ profile.tables.length }} 张表格</span>
            <span>约 {{ profile.totalChars }} 字</span>
            <span v-if="profile.assets.abstract">含摘要</span>
            <span v-if="profile.assets.toc">含目录</span>
            <span v-if="profile.assets.references">含参考文献</span>
          </p>
          <p v-if="profile.assets.numbering !== 'none'" class="mt-1 text-neutral-500">
            编号体系：{{ profile.assets.numbering }}
          </p>
          <p v-if="profile.skipped.length" class="mt-1 text-amber-700">
            参考文档中 {{ profile.skipped.join('、') }} 未能导入，不会纳入画像。
          </p>
        </div>

        <p class="mb-2 text-caption text-neutral-500">
          勾选要沿用的章节，标题可以按新主题改写（{{ includedCount }} / {{ sections.length }}）：
        </p>
        <div class="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
          <div
            v-for="(section, index) in sections"
            :key="index"
            class="flex items-center gap-2 rounded-md border border-line px-2 py-1.5"
            :class="section.included ? 'bg-white' : 'bg-surface-raised opacity-60'"
          >
            <NCheckbox v-model:checked="section.included" />
            <span class="w-14 shrink-0 text-micro text-neutral-400">{{ ROLE_LABEL[section.role] }}</span>
            <NInput
              v-model:value="section.text"
              size="small"
              :disabled="!section.included"
              placeholder="章节标题"
            />
            <span class="w-14 shrink-0 text-right text-micro text-neutral-400">
              {{ section.paragraphs ? `${section.paragraphs} 段` : '—' }}
            </span>
          </div>
        </div>

        <div class="mt-3 flex justify-between">
          <NButton size="small" secondary @click="step = 1">重新选择</NButton>
          <NButton size="small" type="primary" :disabled="includedCount === 0" @click="step = 3">
            下一步
          </NButton>
        </div>
      </div>

      <!-- 3 填写主题 -->
      <div v-else-if="step === 3 && profile" class="flex min-h-0 flex-1 flex-col gap-3">
        <div>
          <p class="mb-1 text-caption font-medium text-neutral-700">新主题 <span class="text-red-500">*</span></p>
          <NInput
            v-model:value="topic"
            type="textarea"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="例如：基于 Spring AI 的智能客服网关设计与实现"
          />
        </div>
        <div class="flex items-center gap-3">
          <p class="w-20 shrink-0 text-caption font-medium text-neutral-700">目标篇幅</p>
          <div class="w-56">
            <NSelect v-model:value="budget" size="small" :options="budgetOptions" />
          </div>
        </div>
        <div class="min-h-0 flex-1">
          <p class="mb-1 text-caption font-medium text-neutral-700">补充要求（可选）</p>
          <NInput
            v-model:value="notes"
            type="textarea"
            :autosize="{ minRows: 3, maxRows: 6 }"
            placeholder="读者对象、必须包含的要点、参考资料、不要写的内容…"
          />
        </div>
        <p class="text-micro text-neutral-400">
          将按 {{ includedCount }} 个章节生成；AI 会先写骨架再逐节补全，过程中可在右侧面板查看进度。
        </p>
        <div class="flex justify-between">
          <NButton size="small" secondary @click="step = 2">上一步</NButton>
          <NButton size="small" type="primary" :disabled="!canSubmit" @click="submit">
            <template #icon><Sparkles class="h-3.5 w-3.5" /></template>
            开始仿写
          </NButton>
        </div>
      </div>
    </div>
  </NModal>
</template>
