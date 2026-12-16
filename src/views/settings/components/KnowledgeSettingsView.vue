<script setup lang="ts">
// 设置页「知识库」分区：总开关 + 自动整理间隔 + 加工模型（内置引擎）+ 并发。
// 加工引擎固定为内置引擎（Lightr Agent）；模型列表取内置引擎设置页已配置的模型。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NInputNumber, NSelect, NSwitch } from 'naive-ui'
import type { SelectOption } from 'naive-ui'
import { BookOpen, Cpu, Loader2, RefreshCw, Timer, Users } from 'lucide-vue-next'
import { useKnowledgeStore } from '../../../stores/knowledge'
import { lightrAgentService } from '../../../services/lightrAgentService'
import { ENGINE_LABELS } from '../../../types/engine'
import type { KnowledgeSettings } from '../../../types/knowledge'

const store = useKnowledgeStore()

const draft = ref<KnowledgeSettings>({
  enabled: false,
  pollIntervalMinutes: 5,
  processingModelKey: null,
  agentConcurrency: 3,
})

const initialized = ref(false)
const saving = ref(false)
const saveError = ref<string | null>(null)
const loadingModels = ref(false)
const modelError = ref<string | null>(null)
const models = ref<SelectOption[]>([])

const engineName = ENGINE_LABELS.lightr_agent

const intervalOptions: SelectOption[] = [
  { label: '仅手动', value: 0 },
  { label: '每 3 分钟', value: 3 },
  { label: '每 5 分钟', value: 5 },
  { label: '每 10 分钟', value: 10 },
  { label: '每 30 分钟', value: 30 },
]

const controlsDisabled = computed(() => !initialized.value)

/** 取内置引擎设置页已配置的模型（与对话输入框同一来源）。 */
async function loadModels(): Promise<void> {
  loadingModels.value = true
  modelError.value = null
  try {
    const settings = await lightrAgentService.get()
    const ids = settings.models.map((m) => m.id.trim()).filter(Boolean)
    if (!ids.length && settings.model.trim()) ids.push(settings.model.trim())
    models.value = [...new Set(ids)].map((id) => ({ label: id, value: id }))
    const current = settings.model.trim()
    if (current && !draft.value.processingModelKey) draft.value.processingModelKey = current
  } catch {
    models.value = []
    modelError.value = '未能读取内置引擎模型，请先在「Agent 管理」里配置模型'
  } finally {
    loadingModels.value = false
  }
}

function currentSnapshot(): KnowledgeSettings {
  return {
    enabled: draft.value.enabled,
    pollIntervalMinutes: draft.value.pollIntervalMinutes,
    processingModelKey: (draft.value.processingModelKey ?? '').trim() || null,
    agentConcurrency: Math.min(8, Math.max(1, Math.round(draft.value.agentConcurrency || 3))),
  }
}

/** 最近一次成功写入的配置快照：避免无变化 / 程序回填触发多余写盘。 */
let savedSnapshot = ''
/** 防抖定时器：开关、下拉、数字连续调整合并成一次写入。 */
let saveTimer: ReturnType<typeof setTimeout> | undefined
/** 串行保存链：上一次写盘未完成时，新的改动排在后面。 */
let saveChain: Promise<void> = Promise.resolve()

function scheduleSave(): void {
  if (!initialized.value) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    queueSave()
  }, 400)
}

function queueSave(): void {
  saveChain = saveChain.then(async () => {
    const snapshot = currentSnapshot()
    const key = JSON.stringify(snapshot)
    if (key === savedSnapshot) return
    saving.value = true
    saveError.value = null
    try {
      await store.saveSettings(snapshot)
      savedSnapshot = key
    } catch (e) {
      saveError.value = e instanceof Error ? e.message : String(e)
    } finally {
      saving.value = false
    }
  })
}

// 任意控件改动后自动保存（400ms 防抖，写入串行）。
watch(
  draft,
  () => {
    scheduleSave()
  },
  { deep: true },
)

onBeforeUnmount(() => {
  // 离开页面前把最后一次改动落盘，避免防抖窗口内丢设置。
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = undefined
    queueSave()
  }
})

onMounted(async () => {
  try {
    await store.init()
    draft.value = { ...store.settings }
    // 打开页面时程序回填的模型只作展示，不算用户改动：与设置一起记为基线，不写盘。
    await loadModels()
  } finally {
    savedSnapshot = JSON.stringify(currentSnapshot())
    initialized.value = true
  }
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
        把原始资料整理成可检索的 wiki 页。加工固定使用内置引擎，使用知识库会消耗较多 Token。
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
              内置引擎：{{ engineName }}。模型列表来自内置引擎设置，未配置模型时不会自动整理。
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
                刷新模型
              </NButton>
            </div>
            <p v-if="modelError" class="mt-1.5 text-caption text-rose-600">{{ modelError }}</p>
            <p v-else-if="!loadingModels && models.length === 0" class="mt-1.5 text-caption text-neutral-500">
              内置引擎还没有可用模型，请先在「Agent 管理」里配置模型。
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

      <div class="mt-4 flex items-center justify-between gap-3">
        <span class="text-caption text-neutral-500">修改后自动保存并立即生效；正在运行的加工轮不受影响。</span>
        <span
          v-if="saveError"
          class="min-w-0 shrink-0 truncate text-caption text-rose-600"
          :title="saveError"
          aria-live="polite"
        >自动保存失败：{{ saveError }}</span>
        <span v-else class="flex shrink-0 items-center gap-1.5 text-caption text-neutral-500" aria-live="polite">
          <Loader2 v-if="saving" class="h-3.5 w-3.5 animate-spin" />
          {{ saving ? '保存中…' : '已自动保存' }}
        </span>
      </div>
    </div>
  </div>
</template>
