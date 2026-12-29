<script setup lang="ts">
// 内置 Lightr Agent（goose-acp）专属详情：内置二进制状态 + 多模型设置卡。
// 该引擎无通用配置文件（config_path=None），全部配置收敛在 lightr-agent.json，
// 由 lightrAgentService 读写；保存后只在下次启动该引擎子进程时注入 GOOSE_* 环境。
// 每个模型可单独设置上下文窗口（注入 GOOSE_CONTEXT_LIMIT）与最大输出（GOOSE_MAX_TOKENS）。
import { computed, onMounted, ref } from 'vue'
import { NAutoComplete, NInputNumber, NModal, useMessage } from 'naive-ui'
import {
  Check,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Image as ImageIcon,
  Info,
  LoaderCircle,
  Plus,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-vue-next'
import type { EngineWire } from '../../../types/engine'
import type {
  LightrAgentSettings,
  LightrModelSettings,
  LightrRemoteModel,
} from '../../../types/lightrAgent'
import { emptyLightrAgentSettings } from '../../../types/lightrAgent'
import { lightrAgentService } from '../../../services/lightrAgentService'
import { fsService } from '../../../services/fsService'
import { useAgentStore } from '../../../stores/agent'
import { useEngineStore } from '../../../stores/engine'
import PrecheckPanel from './PrecheckPanel.vue'

function tokenPresets(sizes: number[]) {
  return sizes.map(size => ({
    label: size === 1024 ? '1M' : size + 'K',
    value: size * 1024,
  }))
}

const tokenFields = [
  { key: 'contextWindow', label: '上下文窗口', presets: tokenPresets([32, 64, 128, 256, 1024]) },
  { key: 'maxTokens', label: '最大输出', presets: tokenPresets([16, 32, 64, 128, 384]) },
] as const

const props = defineProps<{
  /** 当前详情聚焦的引擎 wire */
  engineId: EngineWire
  /** 引擎图标内联 SVG（由父级映射，未知为空串） */
  iconSvg: string
}>()

const agentStore = useAgentStore()
const engineStore = useEngineStore()
const message = useMessage()

const detect = computed(() => agentStore.detectResult)
const displayName = computed(() => engineStore.agentName(props.engineId))
const binaryMissing = computed(() => !!detect.value && !detect.value.installed)

const settings = ref<LightrAgentSettings>(emptyLightrAgentSettings())
const loading = ref(false)
const saving = ref(false)
const showKey = ref(false)
/** 用户可见的短技能目录（~/.lightr-vibe/lightr-vibe/skills） */
const skillsPath = ref('')

/** 已具备最小配置（provider + model） */
const configured = computed(
  () => settings.value.provider.trim() !== '' && settings.value.model.trim() !== '',
)

/** 常用 provider 预设（仅输入提示，不限制自由填写） */
const PROVIDER_PRESETS = [
  'OpenAI',
  'Anthropic',
  'Google',
  'Ollama',
  'OpenRouter',
  'DeepSeek',
  'Mistral',
  'XAI',
]

/** 联想选项（NAutoComplete 仍允许输入任意自定义值） */
const providerOptions = PROVIDER_PRESETS.map(label => ({ label, value: label.toLowerCase() }))
const providerName = computed({
  get() {
    const current = settings.value.provider
    return providerOptions.find(option => option.value === current.toLowerCase())?.label ?? current
  },
  set(input: string | null) {
    const current = input ?? ''
    settings.value.provider = providerOptions.find(option => option.value === current.toLowerCase())?.value ?? current
  },
})

/** 这些 provider 即使 Base URL 留空，Rust 侧也有默认地址可切自定义 provider */
const PROVIDERS_WITH_DEFAULT_BASE = new Set([
  'openai',
  'anthropic',
  'claude',
  'ollama',
  'openrouter',
  'deepseek',
  'mistral',
  'xai',
  'google',
  'gemini',
])

// ---------- 模型列表编辑 ----------

const manualId = ref('')

// 把输入值规整为正整数，空/非法/≤0 → null（表示“跟随上游默认”）。
function toPositiveInt(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim())
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

function isActive(id: string): boolean {
  return settings.value.model.trim().toLowerCase() === id.trim().toLowerCase()
}

function setActive(id: string) {
  settings.value.model = id
}

/** 编辑模型 id 时同步「当前模型」（否则改完 id，radio 会莫名其妙取消选中）。 */
function onIdInput(row: LightrModelSettings, event: Event) {
  const next = (event.target as HTMLInputElement).value
  const same = settings.value.model.trim().toLowerCase() === row.id.trim().toLowerCase()
  if (same) settings.value.model = next
  row.id = next
}

function hasModel(id: string): boolean {
  const key = id.trim().toLowerCase()
  return settings.value.models.some((m) => m.id.trim().toLowerCase() === key)
}

function removeModel(index: number) {
  const [removed] = settings.value.models.splice(index, 1)
  if (removed && isActive(removed.id)) {
    settings.value.model = settings.value.models[0]?.id ?? ''
  }
}

/** 手动添加一个模型（去重、去空白）。 */
function addManual() {
  const id = manualId.value.trim()
  if (!id) return
  if (hasModel(id)) {
    message.info(`模型 ${id} 已在列表中`)
    return
  }
  const row: LightrModelSettings = { id, contextWindow: null, maxTokens: null, supportsVision: null }
  settings.value.models.push(row)
  if (!settings.value.model.trim()) settings.value.model = id
  manualId.value = ''
}

// ---------- 从上游拉取 ----------

const pickerOpen = ref(false)
const fetching = ref(false)
const fetchError = ref('')
const remoteModels = ref<LightrRemoteModel[]>([])
const remoteSearch = ref('')
const picked = ref<string[]>([])

const filteredRemote = computed(() => {
  const q = remoteSearch.value.trim().toLowerCase()
  if (!q) return remoteModels.value
  return remoteModels.value.filter((m) => m.id.toLowerCase().includes(q))
})

function onPickerShow(value: boolean) {
  pickerOpen.value = value
}

async function openPicker() {
  pickerOpen.value = true
  remoteSearch.value = ''
  picked.value = []
  fetchError.value = ''
  fetching.value = true
  try {
    remoteModels.value = await lightrAgentService.fetchModels(
      settings.value.baseUrl.trim(),
      settings.value.apiKey.trim(),
    )
  } catch (e) {
    remoteModels.value = []
    fetchError.value = e instanceof Error ? e.message : String(e)
  } finally {
    fetching.value = false
  }
}

function togglePick(id: string) {
  if (hasModel(id)) return
  const index = picked.value.indexOf(id)
  if (index >= 0) picked.value.splice(index, 1)
  else picked.value.push(id)
}

/** 把勾选的模型加入列表（用上游给出的窗口/输出作为初始值）。 */
function applyPicked() {
  if (picked.value.length === 0) return
  for (const id of picked.value) {
    if (hasModel(id)) continue
    const remote = remoteModels.value.find((m) => m.id === id)
    settings.value.models.push({
      id,
      contextWindow: toPositiveInt(remote?.contextWindow),
      maxTokens: toPositiveInt(remote?.maxTokens),
      supportsVision: null,
    })
    if (!settings.value.model.trim()) settings.value.model = id
  }
  message.success(`已添加 ${picked.value.length} 个模型`)
  picked.value = []
  pickerOpen.value = false
}

// ---------- 读写 ----------

/** 旧配置只有一个 model 字段：把它补成一行，避免看不到/改不了窗口。 */
function normalizeLoaded(value: LightrAgentSettings): LightrAgentSettings {
  const models = Array.isArray(value.models)
    ? value.models
        .map((m) => ({
          id: (m?.id ?? '').trim(),
          contextWindow: toPositiveInt(m?.contextWindow),
          maxTokens: toPositiveInt(m?.maxTokens),
          supportsVision: m?.supportsVision === true ? true : null,
        }))
        .filter((m) => m.id !== '')
    : []
  const model = (value.model ?? '').trim()
  if (model && !models.some((m) => m.id.toLowerCase() === model.toLowerCase())) {
    models.push({ id: model, contextWindow: null, maxTokens: null, supportsVision: null })
  }
  return {
    provider: value.provider ?? '',
    model: model || (models[0]?.id ?? ''),
    apiKey: value.apiKey ?? '',
    baseUrl: value.baseUrl ?? '',
    models,
  }
}

async function load() {
  loading.value = true
  try {
    settings.value = normalizeLoaded(await lightrAgentService.get())
  } catch (e) {
    message.error(`读取内置引擎设置失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    loading.value = false
  }
  try {
    skillsPath.value = await lightrAgentService.skillsDir()
  } catch {
    // 技能目录只用于展示/打开，读取失败不打断设置页
  }
}

async function openSkills() {
  if (!skillsPath.value) return
  try {
    await fsService.openFolder(skillsPath.value)
  } catch (e) {
    message.error(`打开技能目录失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

async function save() {
  if (saving.value) return
  if (!configured.value) {
    message.warning('请至少填写 provider，并在模型列表里选择一个当前模型')
    return
  }
  // 去空白 + 去重（大小写不敏感，保留第一次出现）；空 id 丢弃
  const seen = new Set<string>()
  const models: LightrModelSettings[] = []
  for (const row of settings.value.models) {
    const id = row.id.trim()
    const key = id.toLowerCase()
    if (!id || seen.has(key)) continue
    seen.add(key)
    models.push({
      id,
      contextWindow: toPositiveInt(row.contextWindow) ?? undefined,
      maxTokens: toPositiveInt(row.maxTokens) ?? undefined,
      supportsVision: row.supportsVision === true ? true : undefined,
    })
  }
  // 当前模型必须在列表里（否则窗口/输出配置无处绑定）
  let model = settings.value.model.trim()
  if (model && !seen.has(model.toLowerCase())) {
    if (models.length > 0) model = models[0].id
  }
  if (!model && models.length > 0) model = models[0].id

  // 勾了「支持图片」但 provider 没有默认地址：无法生成自定义 provider，先拦下
  const visionEnabled = models.some((m) => m.supportsVision === true)
  if (
    visionEnabled &&
    !settings.value.baseUrl.trim() &&
    !PROVIDERS_WITH_DEFAULT_BASE.has(settings.value.provider.trim().toLowerCase())
  ) {
    message.warning('勾选了「支持图片」时，provider 需要能确定地址，请先填写 Base URL')
    return
  }

  saving.value = true
  try {
    await lightrAgentService.set({
      provider: settings.value.provider.trim(),
      model,
      apiKey: settings.value.apiKey.trim(),
      baseUrl: settings.value.baseUrl.trim(),
      models,
    })
    settings.value.model = model
    settings.value.models = models
    message.success('已保存；窗口/输出上限会同步到已打开的会话，「支持图片」在新建会话或重连后生效')
  } catch (e) {
    message.error(`保存失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    saving.value = false
  }
}

function resetForm() {
  settings.value = emptyLightrAgentSettings()
  showKey.value = false
  picked.value = []
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`
  return String(n)
}

onMounted(load)
</script>

<template>
  <div class="flex flex-col gap-3 p-4">
    <!-- 浏览器 dev 提示条（与其他引擎详情一致） -->
    <div
      v-if="agentStore.browserMode"
      class="flex items-center gap-1.5 rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-1.5 text-body-sm text-neutral-700"
    >
      <Info class="h-3.5 w-3.5 shrink-0 text-amber-400" />
      浏览器模式：数据为 mock，仅用于界面开发；真实引擎与设置需在桌面端运行。
    </div>

    <!-- 头部 -->
    <div class="flex items-center gap-3 card-surface p-3">
      <span
        class="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-neutral-800 [&>svg]:h-6 [&>svg]:w-6"
        v-html="props.iconSvg"
      />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <span class="text-body font-medium text-neutral-800">{{ displayName }}</span>
          <span class="rounded-md bg-blue-50 px-1.5 py-0.5 text-micro text-blue-600">内置</span>
          <span
            v-if="detect?.version"
            class="rounded-md bg-neutral-100 px-1.5 py-0.5 font-mono text-micro text-neutral-500"
          >
            v{{ detect.version }}
          </span>
        </div>
        <p class="mt-0.5 truncate text-body-sm text-neutral-500">
          随应用分发的编码 Agent，自带文件与命令工具；无需安装 Node 或外部 CLI。
        </p>
      </div>
    </div>

    <!-- 内置二进制缺失 -->
    <div
      v-if="binaryMissing"
      class="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-body-sm text-red-700"
    >
      <ShieldAlert class="mt-0.5 h-4 w-4 shrink-0" />
      <div class="min-w-0">
        <div class="font-medium">内置引擎文件缺失</div>
        <p class="mt-1 leading-5">
          未找到随应用分发的内置引擎文件。请重新安装应用后再试。
        </p>
        <p v-if="detect?.detail" class="mt-1 break-all text-caption text-red-500">
          {{ detect.detail }}
        </p>
      </div>
    </div>

    <!-- 未配置提示 -->
    <div
      v-if="!configured && !loading"
      class="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-body-sm text-amber-700"
    >
      尚未配置 provider 与模型，发送消息前请先在下方填写。
    </div>

    <!-- 设置卡 -->
    <section class="card-surface">
      <div class="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <span class="text-title-sm font-semibold text-neutral-900">模型配置</span>
        <span
          class="min-w-0 truncate text-caption text-neutral-500"
          title="保存到 ~/.lightr-vibe/lightr-vibe/lightr-agent.json"
        >
          lightr-agent.json
        </span>
      </div>

      <div class="flex flex-col gap-3 p-3">
        <label class="flex flex-col gap-1">
          <span class="text-caption text-neutral-500">Provider</span>
          <NAutoComplete
            class="w-full"
            size="medium"
            v-model:value="providerName"
            :options="providerOptions"
            :get-show="() => true"
            blur-after-select
            placeholder="OpenAI / Anthropic / Ollama …"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-caption text-neutral-500">API Key</span>
          <div class="flex items-center gap-2">
            <input
              v-model="settings.apiKey"
              :type="showKey ? 'text' : 'password'"
              class="min-w-0 flex-1 rounded-lg border border-line px-2 py-1.5 font-mono text-body-sm text-neutral-700 outline-none focus:border-blue-400"
              placeholder="sk-…（仅保存在本机应用目录）"
              autocomplete="off"
              spellcheck="false"
            />
            <button
              class="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line text-neutral-500 transition-colors hover:bg-surface-hover"
              :title="showKey ? '隐藏' : '显示'"
              @click="showKey = !showKey"
            >
              <EyeOff v-if="showKey" class="h-4 w-4" />
              <Eye v-else class="h-4 w-4" />
            </button>
          </div>
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-caption text-neutral-500">Base URL（可选）</span>
          <input
            v-model="settings.baseUrl"
            class="rounded-lg border border-line px-2 py-1.5 font-mono text-body-sm text-neutral-700 outline-none focus:border-blue-400"
            placeholder="https://api.openai.com/v1"
            spellcheck="false"
          />
          <span class="text-caption text-neutral-500">
            留空使用 provider 默认；兼容 OpenAI 的网关都填这里（`/v1` 会自动补齐，重复填写也不会变成
            `/v1/v1`）。
          </span>
        </label>

        <!-- 模型列表：表格式紧凑布局，行间分隔线代替逐行卡片 -->
        <div class="flex flex-col gap-2 border-t border-line pt-3">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-1.5">
              <span class="text-caption font-medium text-neutral-700">模型</span>
              <span
                class="rounded bg-neutral-100 px-1.5 py-0.5 text-micro tabular-nums text-neutral-500"
              >
                {{ settings.models.length }}
              </span>
            </div>
            <button
              class="flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-line px-2.5 text-caption text-neutral-500 transition-colors hover:border-line-strong hover:bg-surface-panel hover:text-neutral-700 disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="loading"
              @click="openPicker"
            >
              <Download class="h-3.5 w-3.5" />
              从上游拉取
            </button>
          </div>

          <div
            v-if="settings.models.length > 0"
            class="overflow-x-auto rounded-md border border-line"
          >
            <!-- 表头 -->
            <div
              class="grid min-w-[668px] grid-cols-[44px_minmax(0,1fr)_184px_184px_52px_28px] items-center gap-2 border-b border-line bg-surface-panel px-2 py-1.5 text-micro text-neutral-500"
            >
              <span class="text-center">当前</span>
              <span>模型</span>
              <span v-for="field in tokenFields" :key="field.key" class="pr-1 text-right">
                {{ field.label }}
              </span>
              <span class="text-center" title="该模型是否接受图片输入">图片</span>
              <span></span>
            </div>

            <!-- 模型行 -->
            <div
              v-for="(row, index) in settings.models"
              :key="index"
              class="group grid min-w-[668px] grid-cols-[44px_minmax(0,1fr)_184px_184px_52px_28px] items-start gap-2 border-b border-neutral-100 px-2 py-1.5 transition-colors last:border-b-0"
              :class="isActive(row.id) ? 'bg-blue-50/50' : 'hover:bg-surface-panel'"
            >
              <button
                class="mx-auto flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-surface-hover/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/50"
                role="radio"
                :aria-checked="isActive(row.id)"
                :aria-label="`设为当前模型 ${row.id || ''}`.trim()"
                :title="isActive(row.id) ? '当前模型' : '设为当前模型'"
                @click="setActive(row.id)"
              >
                <span
                  class="flex h-3.5 w-3.5 items-center justify-center rounded-full border transition-colors"
                  :class="isActive(row.id) ? 'border-blue-500 bg-white' : 'border-line-strong'"
                >
                  <span v-if="isActive(row.id)" class="h-1.5 w-1.5 rounded-full bg-blue-500" />
                </span>
              </button>

              <input
                :value="row.id"
                class="h-7 min-w-0 rounded-md border border-transparent bg-transparent px-1.5 font-mono text-body-sm text-neutral-700 outline-none transition-colors hover:border-line focus:border-blue-400 focus:bg-white"
                placeholder="模型 id"
                spellcheck="false"
                @input="onIdInput(row, $event)"
              />

              <div v-for="field in tokenFields" :key="field.key" class="min-w-0">
                <NInputNumber
                  class="w-full"
                  size="small"
                  :show-button="false"
                  :min="1"
                  :precision="0"
                  :value="row[field.key] ?? null"
                  :input-props="{
                    class: 'text-right font-mono',
                    'aria-label': field.label + '（tokens）',
                  }"
                  placeholder="默认"
                  @update:value="(value: number | null) => (row[field.key] = value)"
                />
                <div
                  class="mt-1 grid grid-cols-5 gap-1 whitespace-nowrap"
                  role="group"
                  :aria-label="(row.id || '新模型') + ' 的' + field.label + '快捷选择'"
                >
                  <button
                    v-for="preset in field.presets"
                    :key="preset.value"
                    type="button"
                    class="tnum h-5 cursor-pointer rounded-md border text-micro transition-colors focus-visible:ring-2 focus-visible:ring-blue-400/50"
                    :class="
                      row[field.key] === preset.value
                        ? 'border-neutral-900 bg-surface-active font-medium text-neutral-900'
                        : 'border-line text-neutral-600 hover:bg-surface-hover'
                    "
                    :aria-pressed="row[field.key] === preset.value"
                    :title="preset.value + ' tokens'"
                    @click="row[field.key] = preset.value"
                  >
                    {{ preset.label }}
                  </button>
                </div>
              </div>

              <button
                class="mx-auto flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors"
                :class="
                  row.supportsVision === true
                    ? 'text-blue-500 hover:bg-blue-50'
                    : 'text-neutral-300 hover:bg-surface-hover hover:text-neutral-500'
                "
                :aria-pressed="row.supportsVision === true"
                :title="
                  row.supportsVision === true
                    ? '已声明支持图片输入（点击取消）'
                    : '声明该模型支持图片输入；自定义网关模型不在 goose 目录里时需要手动勾选'
                "
                @click="row.supportsVision = row.supportsVision === true ? null : true"
              >
                <ImageIcon class="h-4 w-4" />
              </button>

              <button
                class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-neutral-300 transition-colors hover:bg-red-50 hover:text-red-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/40"
                title="移除该模型"
                @click="removeModel(index)"
              >
                <Trash2 class="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <!-- 空态：给出下一步，而不是一段说明 -->
          <div
            v-else-if="!loading"
            class="rounded-md border border-line bg-surface-panel/60 px-3 py-5 text-center"
          >
            <p class="text-body-sm text-neutral-500">还没有模型</p>
            <p class="mt-0.5 text-caption text-neutral-500">从上游拉取，或在下方手动输入模型 id</p>
          </div>

          <div class="flex items-center gap-2">
            <input
              v-model="manualId"
              class="h-8 min-w-0 flex-1 rounded-md border border-line bg-surface-panel/60 px-2 font-mono text-body-sm text-neutral-700 outline-none transition-colors focus:border-blue-400 focus:bg-white"
              placeholder="手动输入模型 id…"
              spellcheck="false"
              @keyup.enter="addManual"
            />
            <button
              class="flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-line px-2.5 text-caption text-neutral-700 transition-colors hover:border-line-strong hover:bg-surface-panel disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="!manualId.trim()"
              @click="addManual"
            >
              <Plus class="h-3.5 w-3.5" />
              添加
            </button>
          </div>

          <p class="text-caption leading-4 text-neutral-500">
            窗口用于上下文用量与自动压缩；输出上限用于单次回复。留空跟随上游默认（未知模型回退 128K）。
            「图片」列用于自定义网关模型：goose 目录里没有的模型默认按纯文本处理，勾选后才会把图片发给模型（需模型本身支持视觉）。
          </p>
        </div>

        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            class="cursor-pointer rounded-lg border border-line px-3 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="saving || loading"
            @click="resetForm"
          >
            清空
          </button>
          <button
            class="flex cursor-pointer items-center gap-1.5 rounded-md bg-blue-500 px-3 py-1.5 text-body-sm font-medium text-white transition-colors hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="saving || loading"
            @click="save"
          >
            <LoaderCircle v-if="saving" class="h-3.5 w-3.5 animate-spin" />
            <Save v-else class="h-3.5 w-3.5" />
            保存
          </button>
        </div>
      </div>
    </section>

    <!-- 技能目录：短路径，启动时自动同步到 goose 实际扫描的 config/skills -->
    <section class="card-surface">
      <div class="border-b border-line px-4 py-3">
        <span class="text-title-sm font-semibold text-neutral-900">技能（Skills）</span>
      </div>
      <div class="flex flex-col gap-2 p-3">
        <div class="flex items-center gap-2">
          <code
            class="min-w-0 flex-1 truncate rounded-md bg-neutral-100 px-2 py-1 font-mono text-caption text-neutral-700"
            :title="skillsPath"
          >
            {{ skillsPath || '~/.lightr-vibe/lightr-vibe/skills' }}
          </code>
          <button
            class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-hover"
            @click="openSkills"
          >
            <FolderOpen class="h-3.5 w-3.5" />
            打开目录
          </button>
        </div>
        <p class="text-caption leading-4 text-neutral-500">
          把 <code class="rounded bg-neutral-100 px-1 font-mono">&lt;name&gt;/SKILL.md</code>
          放进该目录；新建或重连会话后生效。也会自动复用
          <code class="rounded bg-neutral-100 px-1 font-mono">~/.claude/skills</code>
          与项目内 <code class="rounded bg-neutral-100 px-1 font-mono">.agents/skills</code>。
        </p>
      </div>
    </section>

    <!-- 预检（诊断按钮复用现有 store.detect） -->
    <PrecheckPanel />

    <!-- 上游模型选择 -->
    <NModal
      :show="pickerOpen"
      preset="card"
      title="从上游选择模型"
      :style="{ width: '560px' }"
      @update:show="onPickerShow"
    >
      <p class="text-body-sm leading-5 text-neutral-500">
        请求 OpenAI 兼容的 <code class="rounded bg-neutral-100 px-1 font-mono text-caption">/v1/models</code>。
        上游通常只返回模型 id，窗口与输出上限可在添加后手动填写。
      </p>

      <input
        v-model="remoteSearch"
        class="mt-3 w-full rounded-lg border border-line px-2.5 py-1.5 text-body-sm text-neutral-700 outline-none focus:border-blue-400"
        placeholder="搜索模型…"
        spellcheck="false"
      />

      <div v-if="fetching" class="mt-3 flex items-center gap-2 px-1 text-body-sm text-neutral-500">
        <LoaderCircle class="h-3.5 w-3.5 animate-spin" />
        正在拉取模型列表…
      </div>

      <div v-else-if="fetchError" class="mt-3 rounded-md bg-red-50 px-2.5 py-2">
        <p class="text-caption font-medium text-red-600">拉取失败</p>
        <p class="mt-1 break-all text-caption leading-4 text-red-600">{{ fetchError }}</p>
        <button
          class="mt-2 cursor-pointer rounded-md border border-red-200 px-2.5 py-1 text-caption text-red-600 transition-colors hover:bg-red-100"
          @click="openPicker"
        >
          重试
        </button>
      </div>

      <div
        v-else
        class="mt-2 max-h-[320px] overflow-y-auto rounded-md border border-line"
      >
        <button
          v-for="model in filteredRemote"
          :key="model.id"
          class="flex w-full cursor-pointer items-center gap-2 border-b border-neutral-100 px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-surface-panel disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="hasModel(model.id)"
          @click="togglePick(model.id)"
        >
          <span
            class="flex h-4 w-4 shrink-0 items-center justify-center rounded border"
            :class="
              hasModel(model.id)
                ? 'border-line bg-neutral-100 text-neutral-500'
                : picked.includes(model.id)
                  ? 'border-blue-500 bg-blue-500 text-white'
                  : 'border-line-strong text-transparent'
            "
          >
            <Check class="h-3 w-3" />
          </span>
          <span class="min-w-0 flex-1 truncate font-mono text-body-sm text-neutral-700">
            {{ model.id }}
          </span>
          <span v-if="model.contextWindow" class="shrink-0 text-micro text-neutral-500">
            {{ formatTokens(model.contextWindow) }}
          </span>
          <span v-if="hasModel(model.id)" class="shrink-0 text-micro text-neutral-500">已添加</span>
        </button>
        <p
          v-if="filteredRemote.length === 0"
          class="px-3 py-4 text-center text-body-sm text-neutral-500"
        >
          没有匹配的模型
        </p>
      </div>

      <template #footer>
        <div class="flex items-center justify-end gap-2">
          <button
            class="cursor-pointer rounded-md border border-line px-3 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-panel"
            @click="pickerOpen = false"
          >
            取消
          </button>
          <button
            class="flex cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-3 py-1.5 text-body-sm text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="picked.length === 0"
            @click="applyPicked"
          >
            <Plus class="h-3.5 w-3.5" />
            添加所选{{ picked.length > 0 ? `（${picked.length}）` : '' }}
          </button>
        </div>
      </template>
    </NModal>
  </div>
</template>
