<script setup lang="ts">
// 设置页「知识库」分区：总开关 + 自动整理间隔 + 加工模型（默认引擎）+ 并发。
// 加工引擎固定为应用默认引擎；模型列表通过 ACP 探针获取（与新建会话同一来源）。
import { computed, onMounted, ref } from 'vue'
import { NButton, NInputNumber, NSelect, NSwitch, useMessage } from 'naive-ui'
import type { SelectOption } from 'naive-ui'
import { BookOpen, Cpu, Loader2, RefreshCw, Timer, Users } from 'lucide-vue-next'
import { useKnowledgeStore } from '../../../stores/knowledge'
import { engineService } from '../../../services/engineService'
import { acpService } from '../../../services/acpService'
import type { AcpConfigOption, AcpConfigOptionGroup, AcpConfigOptionValue } from '../../../types/acp'
import type { KnowledgeSettings } from '../../../types/knowledge'

const store = useKnowledgeStore()
const message = useMessage()

const draft = ref<KnowledgeSettings>({
  enabled: false,
  pollIntervalMinutes: 5,
  processingModelKey: null,
  agentConcurrency: 3,
})

const initialized = ref(false)
const saving = ref(false)
const loadingModels = ref(false)
const modelError = ref<string | null>(null)
const engineId = ref('lightr_agent')
const engineName = ref('Lightr Agent')
const models = ref<SelectOption[]>([])

const intervalOptions: SelectOption[] = [
  { label: '仅手动', value: 0 },
  { label: '每 3 分钟', value: 3 },
  { label: '每 5 分钟', value: 5 },
  { label: '每 10 分钟', value: 10 },
  { label: '每 30 分钟', value: 30 },
]

const controlsDisabled = computed(() => !initialized.value || saving.value)

function flattenOptions(option: AcpConfigOption | undefined): AcpConfigOptionValue[] {
  if (!option?.options) return []
  const flat: AcpConfigOptionValue[] = []
  for (const entry of option.options) {
    const group = entry as AcpConfigOptionGroup
    if (Array.isArray(group.options)) flat.push(...group.options)
    else flat.push(entry as AcpConfigOptionValue)
  }
  return flat
}

/** 取默认引擎的模型列表（与空白首页/任务编辑器同一探针）。 */
async function loadModels(): Promise<void> {
  loadingModels.value = true
  modelError.value = null
  try {
    const engine = await engineService.defaultGet()
    engineId.value = engine
    const agents = await engineService.list()
    engineName.value = agents.find((agent) => agent.agentType === engine)?.name ?? engine
    const options = await acpService.probeOptions(undefined, engine)
    const modelOption =
      options?.find((option) => option.category === 'model') ??
      options?.find((option) => option.id === 'model')
    models.value = flattenOptions(modelOption).map((item) => ({
      label: item.name || item.value,
      value: item.value,
    }))
    if (modelOption?.currentValue != null) {
      const current = String(modelOption.currentValue)
      if (!draft.value.processingModelKey && models.value.some((m) => m.value === current)) {
        draft.value.processingModelKey = current
      }
    }
  } catch {
    models.value = []
    modelError.value = '未能获取模型列表，请确认默认引擎可用'
  } finally {
    loadingModels.value = false
  }
}

async function save(): Promise<void> {
  saving.value = true
  try {
    await store.saveSettings({
      ...draft.value,
      processingModelKey: (draft.value.processingModelKey ?? '').trim() || null,
    })
    message.success('知识库设置已保存')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  } finally {
    saving.value = false
  }
}

onMounted(async () => {
  try {
    await store.init()
    draft.value = { ...store.settings }
  } finally {
    initialized.value = true
  }
  await loadModels()
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <header class="shrink-0 border-b border-line bg-white px-5 py-4">
      <div class="flex items-center gap-2">
        <h2 class="text-title-sm font-semibold text-neutral-900">知识库</h2>
        <span
          class="rounded-full px-1.5 py-0.5 text-caption"
          :class="draft.enabled ? 'bg-blue-50 text-blue-600' : 'bg-neutral-100 text-neutral-500'"
        >
          {{ draft.enabled ? '已开启' : '已关闭' }}
        </span>
      </div>
      <p class="mt-1 text-body-sm text-neutral-500">
        把原始资料整理成可检索的 wiki 页。加工固定使用应用默认引擎，使用知识库会消耗较多 Token。
      </p>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <!-- 总开关 -->
      <section class="rounded-lg border border-line bg-white">
        <div class="flex items-center gap-3 px-4 py-3.5">
          <BookOpen class="h-4 w-4 shrink-0 text-neutral-500" />
          <div class="min-w-0 flex-1">
            <p class="text-body font-medium text-neutral-800">启用知识库</p>
            <p class="mt-0.5 text-caption text-neutral-500">
              开启后会话可检索 wiki 页，并按间隔自动整理新增资料；关闭时保留已生成内容。
            </p>
          </div>
          <NSwitch v-model:value="draft.enabled" :disabled="controlsDisabled" />
        </div>
      </section>

      <!-- 自动整理间隔 -->
      <section class="mt-3 rounded-lg border border-line bg-white">
        <div class="flex items-center gap-3 px-4 py-3.5">
          <Timer class="h-4 w-4 shrink-0 text-neutral-500" />
          <div class="min-w-0 flex-1">
            <p class="text-body font-medium text-neutral-800">自动整理间隔</p>
            <p class="mt-0.5 text-caption text-neutral-500">
              惰性轮询：攒批后交给后台会话加工，避免频繁调用模型。
            </p>
          </div>
          <div class="w-32 shrink-0">
            <NSelect
              v-model:value="draft.pollIntervalMinutes"
              :options="intervalOptions"
              :disabled="controlsDisabled"
            />
          </div>
        </div>
      </section>

      <!-- 加工模型 -->
      <section class="mt-3 rounded-lg border border-line bg-white">
        <div class="flex items-start gap-3 px-4 py-3.5">
          <Cpu class="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
          <div class="min-w-0 flex-1">
            <p class="text-body font-medium text-neutral-800">加工模型</p>
            <p class="mt-0.5 text-caption text-neutral-500">
              默认引擎：{{ engineName }}。模型列表来自引擎上游，未配置模型时不会自动整理。
            </p>
            <div class="mt-2 flex items-center gap-2">
              <div class="min-w-0 flex-1">
                <NSelect
                  v-model:value="draft.processingModelKey"
                  :options="models"
                  :loading="loadingModels"
                  :disabled="controlsDisabled"
                  filterable
                  clearable
                  placeholder="选择加工模型"
                />
              </div>
              <NButton
                size="small"
                :loading="loadingModels"
                :disabled="controlsDisabled"
                @click="loadModels"
              >
                <template #icon>
                  <RefreshCw class="h-3.5 w-3.5" />
                </template>
                获取上游
              </NButton>
            </div>
            <p v-if="modelError" class="mt-1.5 text-caption text-rose-600">{{ modelError }}</p>
            <p v-else-if="!loadingModels && models.length === 0" class="mt-1.5 text-caption text-neutral-500">
              默认引擎还没有可用模型，请先在「Agent 管理」里配置模型。
            </p>
          </div>
        </div>
      </section>

      <!-- 并发 -->
      <section class="mt-3 rounded-lg border border-line bg-white">
        <div class="flex items-center gap-3 px-4 py-3.5">
          <Users class="h-4 w-4 shrink-0 text-neutral-500" />
          <div class="min-w-0 flex-1">
            <p class="text-body font-medium text-neutral-800">加工并发</p>
            <p class="mt-0.5 text-caption text-neutral-500">
              同时运行的加工会话数；大批量导入时适当调高，过高会争抢模型额度。
            </p>
          </div>
          <div class="w-24 shrink-0">
            <NInputNumber
              v-model:value="draft.agentConcurrency"
              :min="1"
              :max="8"
              :disabled="controlsDisabled"
            />
          </div>
        </div>
      </section>

      <div class="mt-4 flex items-center justify-end gap-3">
        <span class="text-caption text-neutral-500">修改后立即生效；正在运行的加工轮不受影响。</span>
        <button
          class="flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-body-sm text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="!initialized || saving"
          @click="save"
        >
          <Loader2 v-if="saving" class="h-3.5 w-3.5 animate-spin" />
          保存设置
        </button>
      </div>
    </div>
  </div>
</template>
