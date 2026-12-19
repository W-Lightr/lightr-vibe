<script setup lang="ts">
// 默认工作台与新建首页标签：一句问候 + 一个能直接开工的输入框。
//
// 设计取向：
// - 与对话画布同一张白纸：不加底色块，靠 1px 发丝线切出控件与输入卡；
// - 目标（项目）与引擎是白底描边的轻量 chip，点开才给列表；
// - 输入框是唯一主操作面：Enter 发送（Shift+Enter 换行），底栏给快捷键与当前模型。
//
// 提交时走与「新建会话」弹窗相同的链路：createDraft（延迟入列）→ startHomeSession →
// send。发送 = 首条消息，会话在此刻正式入列表（PRD R4）。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ArrowUp,
  LayoutGrid,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Folder,
  FolderPlus,
  RefreshCw,
  Search,
} from 'lucide-vue-next'
import { MODELS, useWorkspaceStore } from '../../../stores/workspace'
import appLogo from '../../../../src-tauri/icons/icon.png'
import ToolGrid from '../../tools/ToolGrid.vue'
import VoiceButton from './VoiceButton.vue'
import ComposerMenu from './ComposerMenu.vue'
import { homeApps } from '../../tools/catalog'
import { useSessionStore } from '../../../stores/session'
import { useEngineStore } from '../../../stores/engine'
import { useProjectStore } from '../../../stores/project'
import { getCachedModelOptions, refreshModelOptions, useConversation } from '../../../composables/useConversation'
import { lightrAgentService } from '../../../services/lightrAgentService'
import { useMessage } from 'naive-ui'
import { engineIcon } from '../../../utils/engineIcons'
import { modelLogo, shortModelName } from '../../../utils/modelIcons'
import type { AcpConfigOption, AcpConfigOptionGroup, AcpConfigOptionValue } from '../../../types/acp'
import type { EngineWire } from '../../../types/engine'
import type { MessageReference } from '../../../types/session'

const workspace = useWorkspaceStore()
const sessionStore = useSessionStore()
const engineStore = useEngineStore()
const projectStore = useProjectStore()
const message = useMessage()
const { send } = useConversation()

/** 目标：null = 临时会话（不选文件夹），默认跟随最近打开的项目 */
const projectId = ref<string | null>(projectStore.recentProjects[0]?.id ?? null)
/** 引擎：默认跟随上次选择（与新建会话弹窗同一预选源） */
const engineId = ref<EngineWire>(engineStore.codingEngineId)
/** 用户是否手动选过引擎：没选过时列表拉回来后跟随预选值 */
let enginePicked = false

const projectName = computed(() => projectStore.get(projectId.value)?.name ?? '临时会话')
/** 悬停给完整路径：同名项目靠路径区分（与新建会话弹窗的 title 一致） */
const projectHint = computed(
  () => projectStore.get(projectId.value)?.rootPath ?? '临时会话（不绑定文件夹）',
)
const engine = computed(() => engineStore.agents.find((a) => a.agentType === engineId.value) ?? null)
const engineName = computed(() => engine.value?.name ?? '选择引擎')

/**
 * 模型 / 思考强度：列表来源与对话输入框同一条链路 ——
 * 内置引擎用设置页 models[]，其余引擎用探针 configOptions，MODELS 静态兜底。
 */
interface FlatOption {
  label: string
  value: string
}

/** configOptions.select 展开（扁平与分组两种形态，协议 §8） */
function flattenOptions(config: AcpConfigOption | null): FlatOption[] {
  const flat: FlatOption[] = []
  for (const opt of config?.options ?? []) {
    if ('value' in opt) {
      const v = opt as AcpConfigOptionValue
      flat.push({ label: v.name ?? v.value, value: v.value })
    } else {
      const g = opt as AcpConfigOptionGroup
      for (const sub of g.options ?? []) {
        flat.push({
          label: g.group ? `${g.group} / ${sub.name ?? sub.value}` : (sub.name ?? sub.value),
          value: sub.value,
        })
      }
    }
  }
  return flat
}

/** 当前引擎探针返回的配置项（model / effort 列表都从这里来） */
const engineOptions = ref<AcpConfigOption[]>([])
/** 内置引擎的模型清单（设置页 models[]，与对话输入框一致） */
const lightrModels = ref<string[]>([])
const lightrDefaultModel = ref('')
/** 探针在途（下拉底部显示「获取中…」） */
const modelsLoading = ref(false)
/** 当前引擎下选中的模型值 */
const pickedModel = ref<string>(workspace.selectedModel)
/** 每个引擎各自记住用户选过的模型，切回来不丢 */
const modelByEngine = ref<Partial<Record<EngineWire, string>>>({})
/** 用户选定的思考强度；null = 跟随引擎当前值 */
const pickedEffort = ref<string | null>(null)

const modelConfig = computed(
  () => engineOptions.value.find((o) => o.id === 'model' || o.category === 'model') ?? null,
)
const effortConfig = computed(
  () => engineOptions.value.find((o) => o.id === 'effort' || o.category === 'effort') ?? null,
)

/** 模型列表：内置引擎只用设置页配置；其余引擎走探针清单，静态清单兜底 */
const modelOptions = computed<FlatOption[]>(() => {
  if (engineId.value === 'lightr_agent' && lightrModels.value.length) {
    const opts = lightrModels.value.map((id) => ({ label: id, value: id }))
    // 当前模型可能刚在设置里被移除：仍保留一行，避免 chip 显示空白
    const cur = pickedModel.value
    if (cur && !opts.some((o) => o.value === cur)) opts.unshift({ label: cur, value: cur })
    return opts
  }
  const flat = flattenOptions(modelConfig.value)
  if (flat.length) return flat
  return MODELS.map((m) => ({ label: m, value: m }))
})

const currentModelLabel = computed(() => {
  const hit = modelOptions.value.find((m) => m.value === pickedModel.value)
  return shortModelName(hit?.label ?? pickedModel.value)
})
const currentModelLogo = computed(() => {
  const hit = modelOptions.value.find((m) => m.value === pickedModel.value)
  return modelLogo(pickedModel.value, hit?.label)
})

const effortOptions = computed<FlatOption[]>(() => flattenOptions(effortConfig.value))
const currentEffort = computed<string | null>(() => {
  if (pickedEffort.value) return pickedEffort.value
  const v = effortConfig.value?.currentValue
  return typeof v === 'string' ? v : null
})
const currentEffortLabel = computed(() => {
  const v = currentEffort.value
  if (!v) return ''
  return effortOptions.value.find((o) => o.value === v)?.label ?? v
})

/** 该引擎可选的模型值集合（判断「之前选的模型还在不在」） */
function modelValuesFor(engine: EngineWire, options: AcpConfigOption[] | null): string[] {
  if (engine === 'lightr_agent' && lightrModels.value.length) return lightrModels.value
  const opt = options?.find((o) => o.id === 'model' || o.category === 'model') ?? null
  const flat = flattenOptions(opt)
  if (flat.length) return flat.map((o) => o.value)
  return [...MODELS]
}

/** 引擎默认模型：内置引擎取设置页 model，其余取探针回来的 currentValue */
function defaultModelFor(engine: EngineWire, options: AcpConfigOption[] | null): string {
  if (engine === 'lightr_agent' && lightrDefaultModel.value) return lightrDefaultModel.value
  const opt = options?.find((o) => o.id === 'model' || o.category === 'model') ?? null
  const cur = typeof opt?.currentValue === 'string' ? opt.currentValue : ''
  return cur || MODELS[0]
}

/** 应用引擎默认值：记住的选择仍有效则保留，否则跟随该引擎默认 */
function applyEngineDefaults(engine: EngineWire, options: AcpConfigOption[] | null) {
  if (engine !== engineId.value) return
  const remembered = modelByEngine.value[engine]
  const available = modelValuesFor(engine, options)
  pickedModel.value =
    remembered && (available.length === 0 || available.includes(remembered))
      ? remembered
      : defaultModelFor(engine, options)
  // 思考强度只在首次拿到配置时落默认值，刷新模型不覆盖用户已选项
  if (pickedEffort.value === null) {
    const eff = options?.find((o) => o.id === 'effort' || o.category === 'effort')
    pickedEffort.value = typeof eff?.currentValue === 'string' ? eff.currentValue : null
  }
}

let modelLoadToken = 0

/** 切引擎 / 挂载：缓存命中即时渲染；未命中后台探针（失败保留静态兜底，不打断输入） */
async function syncEngineModels() {
  const engine = engineId.value
  const token = ++modelLoadToken
  const cached = getCachedModelOptions(engine)
  engineOptions.value = cached ?? []
  lightrModels.value = []
  lightrDefaultModel.value = ''
  pickedEffort.value = null
  applyEngineDefaults(engine, cached)
  if (engine === 'lightr_agent') void loadLightrModels(token)
  if (cached) {
    modelsLoading.value = false
    return
  }
  modelsLoading.value = true
  try {
    const options = await refreshModelOptions(undefined, engine)
    if (token !== modelLoadToken) return
    if (options) {
      engineOptions.value = options
      applyEngineDefaults(engine, options)
    }
  } catch {
    // 探针失败：保留 MODELS 兜底，用户仍可输入发送
  } finally {
    if (token === modelLoadToken) modelsLoading.value = false
  }
}

/** 内置引擎的模型清单来自设置页（与对话输入框同一来源） */
async function loadLightrModels(token: number) {
  try {
    const settings = await lightrAgentService.get()
    if (token !== modelLoadToken) return
    const ids = settings.models.map((m) => m.id.trim()).filter(Boolean)
    if (!ids.length && settings.model.trim()) ids.push(settings.model.trim())
    lightrModels.value = [...new Set(ids)]
    lightrDefaultModel.value = settings.model.trim() || ids[0] || ''
    applyEngineDefaults('lightr_agent', engineOptions.value)
  } catch {
    // 读取失败：回退探针清单
  }
}

/** 手动重新探针：成功原地更新，失败 toast（与对话输入框一致） */
async function onRefreshModels() {
  if (modelsLoading.value) return
  const engine = engineId.value
  const token = ++modelLoadToken
  modelsLoading.value = true
  try {
    const options = await refreshModelOptions(undefined, engine)
    if (token !== modelLoadToken) return
    if (options) {
      engineOptions.value = options
      applyEngineDefaults(engine, options)
    } else {
      message.error('获取模型列表失败')
    }
  } catch {
    message.error('获取模型列表失败')
  } finally {
    if (token === modelLoadToken) modelsLoading.value = false
  }
}

function pickModel(value: string) {
  pickedModel.value = value
  modelByEngine.value[engineId.value] = value
  // 与对话输入框一致：选择同步为全局默认，后续新建会话沿用
  workspace.selectedModel = value
  openMenu.value = null
  textareaEl.value?.focus()
}

function pickEffort(value: string) {
  pickedEffort.value = value
  openMenu.value = null
  textareaEl.value?.focus()
}

const draft = ref('')
const references = ref<MessageReference[]>([])
watch([engineId, projectId], () => { references.value = references.value.filter((item) => item.kind === 'file') })
const textareaEl = ref<HTMLTextAreaElement | null>(null)
const menu = ref<InstanceType<typeof ComposerMenu> | null>(null)
const sending = ref(false)

const voiceActive = ref(false)
function insertVoice(text: string) {
  draft.value += text
  nextTick(() => {
    autoResize()
    textareaEl.value?.focus()
  })
}
const canSend = computed(() => !voiceActive.value && !!(draft.value.trim() || references.value.length) && !sending.value)

/** 项目 / 引擎 / 模型下拉互斥展开 */
const openMenu = ref<null | 'project' | 'engine' | 'model'>(null)
/** 模型浮层内的下钻面板（根 → 模型 / 思考强度） */
const modelPanel = ref<'root' | 'model' | 'effort'>('root')
const modelSearch = ref('')

/** 模型不多时不必占一行搜索框（空白页尽量短） */
const showModelSearch = computed(() => modelOptions.value.length > 5)

/** 过滤后的模型列表（按 value/name 大小写不敏感搜索） */
const filteredModels = computed(() => {
  if (!showModelSearch.value) return modelOptions.value
  const q = modelSearch.value.trim().toLowerCase()
  if (!q) return modelOptions.value
  return modelOptions.value.filter(
    (m) => m.value.toLowerCase().includes(q) || m.label.toLowerCase().includes(q),
  )
})
/** 渲染行：预解析每项的品牌 logo 路径（避免模板内重复匹配） */
const modelRows = computed(() =>
  filteredModels.value.map((m) => ({ ...m, logo: modelLogo(m.value, m.label) })),
)

function toggleModelMenu() {
  if (openMenu.value === 'model') {
    openMenu.value = null
    return
  }
  openMenu.value = 'model'
  modelPanel.value = 'root'
  modelSearch.value = ''
}

onMounted(() => {
  // 引擎列表只在设置/新建弹窗里拉取过：空白页也拉一次，避免展示静态兜底名
  void engineStore.load()
  // 按当前引擎取模型清单（缓存命中即时显示，否则后台探针）
  void syncEngineModels()
  // 落地页直接可输入：进入无标签工作区就把光标放到输入框
  textareaEl.value?.focus()
  window.addEventListener('keydown', onGlobalKeydown)
})

onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeydown))

/** 下拉打开时 Esc 收起（与桌面端弹层的习惯一致） */
function onGlobalKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && openMenu.value) {
    e.stopPropagation()
    openMenu.value = null
  }
}

watch(
  () => engineStore.codingEngineId,
  (id) => {
    if (!enginePicked) engineId.value = id
  },
)

/** 切引擎 = 换一套模型清单（记住的引擎选择仍有效则保留） */
watch(engineId, () => {
  openMenu.value = null
  void syncEngineModels()
})

function toggleMenu(menu: 'project' | 'engine') {
  openMenu.value = openMenu.value === menu ? null : menu
}

function pickProject(id: string | null) {
  projectId.value = id
  openMenu.value = null
  textareaEl.value?.focus()
}

function pickEngine(id: EngineWire) {
  engineId.value = id
  enginePicked = true
  engineStore.pickEngine(id)
  openMenu.value = null
  textareaEl.value?.focus()
}

/** textarea 随内容增高，最高 200px 后内部滚动 */
function autoResize() {
  const el = textareaEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 200)}px`
}

function onInput(event: Event) {
  autoResize()
  menu.value?.onInput(event)
}

function onKeydown(e: KeyboardEvent) {
  if (menu.value?.keydown(e)) return
  // 中文输入法组字中的 Enter 属于选词，不能当成发送
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void submit()
  }
}

async function submit() {
  menu.value?.close()
  const text = draft.value.trim()
  if (!canSend.value) return
  sending.value = true
  try {
    const project = projectStore.get(projectId.value)
    const session = sessionStore.createDraft(pickedModel.value, {
      kind: project ? 'folder' : 'tmp',
      projectId: project?.id,
      cwd: project?.rootPath,
      engineId: engineId.value,
    })
    // 思考强度：建连（session/new）后由 useConversation 回放，进程默认值不会吞掉选择
    if (pickedEffort.value) session.preferredEffort = pickedEffort.value
    // 与对话输入框一致：本次选择成为后续新建会话的默认
    workspace.selectedModel = pickedModel.value
    draft.value = ''
    workspace.startHomeSession(session.id)
    // 发送失败（门禁拦截等）时 send 内部已提示，会话保留为草稿，用户可在输入框里继续
    await send(session.id, text, { references: references.value })
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <div class="start flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 py-10">
    <div class="my-auto w-full max-w-[800px]">
      <div class="mb-7 text-center">
        <h1 class="flex items-center justify-center gap-3 text-hero font-semibold tracking-tight text-neutral-900"><img :src="appLogo" alt="" class="size-10" />Lightr Vibe</h1>
        <p class="mt-3 text-body-lg text-neutral-600">天才就是 1% 的灵感加 99% 的 Token</p>
      </div>

      <div class="composer relative rounded-2xl border border-line-strong bg-white shadow-elev-2">
        <ComposerMenu
          ref="menu" v-model="draft" v-model:references="references" :input="textareaEl"
          :engine="engineId" :cwd="projectStore.get(projectId)?.rootPath"
        />
        <textarea
          :readonly="sending" ref="textareaEl" v-model="draft" rows="3"
          aria-label="新会话消息" placeholder="描述任务、粘贴报错，或提出你的问题…"
          title="Enter 发送，Shift + Enter 换行"
          class="block max-h-[200px] min-h-[94px] w-full resize-none bg-transparent px-5 pt-4 text-body-lg leading-relaxed text-neutral-800 outline-none placeholder:text-neutral-400"
          @input="onInput" @keydown="onKeydown"
        />
        <div class="toolbar flex flex-wrap items-center gap-2 px-3 pb-3">
        <div class="relative">
          <button
            type="button"
            class="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-body-sm text-neutral-600 hover:bg-surface-panel"
            :class="openMenu === 'project' && 'bg-surface-panel text-neutral-800'"
            :title="projectHint"
            @click="toggleMenu('project')"
          >
            <Folder v-if="projectId" class="h-3.5 w-3.5 shrink-0 text-neutral-500" />
            <FolderPlus v-else class="h-3.5 w-3.5 shrink-0 text-neutral-500" />
            <span class="max-w-[180px] truncate">{{ projectName }}</span>
            <ChevronDown
              class="h-3.5 w-3.5 shrink-0 text-neutral-400 transition-transform"
              :class="openMenu === 'project' && 'rotate-180'"
            />
          </button>

          <div
            v-if="openMenu === 'project'"
            class="absolute left-0 z-20 mt-1 w-60 overflow-hidden rounded-xl border border-line-subtle bg-surface-raised shadow-elev-3"
          >
            <div class="px-2.5 pt-2 pb-1 text-caption text-neutral-500">选择文件夹</div>
            <div class="max-h-56 overflow-y-auto pb-1">
              <button
                v-for="p in projectStore.projects"
                :key="p.id"
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-surface-hover"
                :title="p.rootPath"
                @click="pickProject(p.id)"
              >
                <Folder class="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                <span class="min-w-0 flex-1 truncate text-body-sm text-neutral-800">{{ p.name }}</span>
                <Check v-if="projectId === p.id" class="h-3.5 w-3.5 shrink-0 text-blue-500" />
              </button>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-surface-hover"
                @click="pickProject(null)"
              >
                <FolderPlus class="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                <span class="min-w-0 flex-1 truncate text-body-sm text-neutral-800">临时会话</span>
                <Check v-if="projectId === null" class="h-3.5 w-3.5 shrink-0 text-blue-500" />
              </button>
            </div>
          </div>
        </div>

        <div class="relative">
          <button
            type="button"
            class="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-surface-panel px-2 text-body-sm text-neutral-800 hover:bg-surface-active"
            :class="openMenu === 'engine' && 'bg-surface-active'"
            :title="engine?.description || engineName"
            @click="toggleMenu('engine')"
          >
            <span
              v-if="engine"
              class="h-3.5 w-3.5 shrink-0 text-neutral-600 [&>svg]:h-3.5 [&>svg]:w-3.5"
              v-html="engineIcon(engine.agentType)"
            />
            <span class="max-w-[160px] truncate">{{ engineName }}</span>
            <ChevronDown
              class="h-3.5 w-3.5 shrink-0 text-neutral-400 transition-transform"
              :class="openMenu === 'engine' && 'rotate-180'"
            />
          </button>

          <div
            v-if="openMenu === 'engine'"
            class="absolute left-0 z-20 mt-1 w-64 overflow-hidden rounded-xl border border-line-subtle bg-surface-raised shadow-elev-3"
          >
            <div class="px-2.5 pt-2 pb-1 text-caption text-neutral-500">切换智能体</div>
            <div class="max-h-60 overflow-y-auto pb-1">
              <button
                v-for="agent in engineStore.agents"
                :key="agent.agentType"
                type="button"
                class="flex w-full cursor-pointer items-start gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
                :disabled="!agent.enabled"
                @click="pickEngine(agent.agentType)"
              >
                <span
                  class="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-600 [&>svg]:h-3.5 [&>svg]:w-3.5"
                  v-html="engineIcon(agent.agentType)"
                />
                <span class="min-w-0 flex-1">
                  <span class="flex items-center gap-1.5">
                    <span class="truncate text-body-sm text-neutral-800">{{ agent.name }}</span>
                    <span v-if="!agent.available" class="shrink-0 text-micro text-amber-500">未安装</span>
                  </span>
                  <span v-if="agent.description" class="mt-0.5 block truncate text-caption text-neutral-500">
                    {{ agent.description }}
                  </span>
                </span>
                <Check
                  v-if="engineId === agent.agentType"
                  class="mt-1 h-3.5 w-3.5 shrink-0 text-blue-500"
                />
              </button>
            </div>
          </div>
        </div>
          <div class="ml-auto flex min-w-0 items-center gap-2">
          <!-- 模型 / 思考强度：与对话输入框同一套 chip + 下钻浮层 -->
          <div class="relative shrink-0">
            <button
              type="button"
              class="flex h-6 max-w-[240px] cursor-pointer items-center gap-1 rounded-md border border-line bg-surface-panel px-1.5 text-micro text-neutral-500 transition-colors hover:border-line-strong hover:text-neutral-700"
              :class="openMenu === 'model' && 'border-blue-400 text-neutral-800'"
              :title="`模型与思考强度：${currentModelLabel}${currentEffortLabel ? ` · ${currentEffortLabel}` : ''}`"
              @click="toggleModelMenu"
            >
              <img
                v-if="currentModelLogo"
                :src="currentModelLogo"
                alt=""
                class="h-3 w-3 shrink-0 object-contain"
              />
              <Cpu v-else class="h-3 w-3 shrink-0 text-neutral-400" />
              <span class="min-w-0 flex-1 truncate font-mono">{{ currentModelLabel }}</span>
              <template v-if="currentEffortLabel">
                <span class="shrink-0 text-neutral-300">|</span>
                <span class="shrink-0 text-neutral-400">{{ currentEffortLabel }}</span>
              </template>
              <ChevronDown
                class="h-3 w-3 shrink-0 text-neutral-400 transition-transform"
                :class="openMenu === 'model' && 'rotate-180'"
              />
            </button>

            <div
              v-if="openMenu === 'model'"
              class="absolute right-0 bottom-full z-20 mb-1 w-[264px] overflow-hidden rounded-xl border border-line-subtle bg-surface-raised p-1 shadow-elev-3"
            >
              <!-- 根：模型 / 思考强度入口 -->
              <template v-if="modelPanel === 'root'">
                <button
                  type="button"
                  class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-body text-neutral-700 hover:bg-surface-hover"
                  @click="modelPanel = 'model'"
                >
                  <span class="flex-1">模型</span>
                  <span class="max-w-[150px] truncate text-body-sm text-neutral-500">
                    {{ currentModelLabel }}
                  </span>
                  <ChevronRight class="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                </button>
                <button
                  v-if="effortOptions.length"
                  type="button"
                  class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-body text-neutral-700 hover:bg-surface-hover"
                  @click="modelPanel = 'effort'"
                >
                  <span class="flex-1">思考强度</span>
                  <span class="text-body-sm text-neutral-500">{{ currentEffortLabel }}</span>
                  <ChevronRight class="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                </button>
              </template>

              <!-- 模型面板 -->
              <template v-else-if="modelPanel === 'model'">
                <button
                  type="button"
                  class="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-body font-medium text-neutral-700 hover:bg-surface-hover"
                  @click="modelPanel = 'root'"
                >
                  <ChevronLeft class="h-3.5 w-3.5 text-neutral-500" />
                  <span>选择模型</span>
                </button>
                <div v-if="showModelSearch" class="relative px-1 pb-1">
                  <Search
                    class="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-neutral-500"
                  />
                  <input
                    v-model="modelSearch"
                    type="text"
                    placeholder="搜索模型"
                    class="field-focus w-full rounded-lg border border-line bg-surface-raised py-1 pr-2 pl-7 text-body-sm text-neutral-700 outline-none placeholder:text-neutral-500"
                  />
                </div>
                <div class="max-h-[200px] overflow-y-auto px-0.5">
                  <button
                    v-for="m in modelRows"
                    :key="m.value"
                    type="button"
                    class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-body-sm hover:bg-surface-hover"
                    @click="pickModel(m.value)"
                  >
                    <img v-if="m.logo" :src="m.logo" alt="" class="h-4 w-4 shrink-0 object-contain" />
                    <Cpu v-else class="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                    <span
                      class="min-w-0 flex-1 truncate"
                      :class="m.value === pickedModel ? 'text-blue-500' : 'text-neutral-700'"
                    >
                      {{ m.label }}
                    </span>
                    <Check v-if="m.value === pickedModel" class="h-3.5 w-3.5 shrink-0 text-blue-500" />
                  </button>
                  <div
                    v-if="!filteredModels.length"
                    class="px-2 py-3 text-center text-body-sm text-neutral-500"
                  >
                    无匹配模型
                  </div>
                </div>
                <!-- 底部：内置引擎的模型由设置页维护；其余引擎走真实探针刷新 -->
                <div class="mt-0.5 border-t border-line px-0.5 pt-1">
                  <p
                    v-if="engineId === 'lightr_agent'"
                    class="px-2 py-1 text-center text-caption text-neutral-500"
                  >
                    模型在「Agent 管理 → Lightr Agent」中管理
                  </p>
                  <button
                    v-else
                    type="button"
                    class="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-body-sm text-neutral-500 hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
                    :disabled="modelsLoading"
                    title="从 Agent 重新获取模型列表"
                    @click="onRefreshModels"
                  >
                    <RefreshCw class="h-3.5 w-3.5" :class="modelsLoading ? 'animate-spin' : ''" />
                    <span>{{ modelsLoading ? '获取中…' : '重新获取模型' }}</span>
                  </button>
                </div>
              </template>

              <!-- 思考强度面板 -->
              <template v-else>
                <button
                  type="button"
                  class="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-body font-medium text-neutral-700 hover:bg-surface-hover"
                  @click="modelPanel = 'root'"
                >
                  <ChevronLeft class="h-3.5 w-3.5 text-neutral-500" />
                  <span>思考强度</span>
                </button>
                <div class="px-0.5 pb-0.5">
                  <button
                    v-for="o in effortOptions"
                    :key="o.value"
                    type="button"
                    class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-body-sm hover:bg-surface-hover"
                    @click="pickEffort(o.value)"
                  >
                    <span
                      class="min-w-0 flex-1 truncate"
                      :class="o.value === currentEffort ? 'text-blue-500' : 'text-neutral-700'"
                    >
                      {{ o.label }}
                    </span>
                    <Check v-if="o.value === currentEffort" class="h-3.5 w-3.5 shrink-0 text-blue-500" />
                  </button>
                </div>
              </template>
            </div>
          </div>
          <VoiceButton
            :context="[projectId, engineId].join(':')" :disabled="sending"
            @active="voiceActive = $event" @insert="insertVoice"
          />
          <button
            type="button"
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors"
            :class="
              canSend
                ? 'cursor-pointer bg-neutral-900 text-white hover:bg-neutral-700'
                : 'cursor-not-allowed bg-neutral-100 text-neutral-400'
            "
            :disabled="!canSend"
            title="发送"
            @click="submit"
          >
            <ArrowUp class="h-4 w-4" />
          </button>
          </div>
        </div>
      </div>

      <h2 class="mt-8 mb-3 flex items-center gap-2 text-body font-medium text-neutral-700"><LayoutGrid class="size-4" />快捷应用</h2>
      <ToolGrid :items="homeApps" />
    </div>

    <!-- 点空白处收起下拉：透明遮罩，不拦截滚动/布局 -->
    <div v-if="openMenu" class="fixed inset-0 z-10" @mousedown="openMenu = null" />
  </div>
</template>

<style scoped>
.start { container-type:inline-size }
.composer {
  border-color:light-dark(#d2e3fa, #414b5a);
  box-shadow:0 0 24px rgb(94 166 255 / 10%), 0 4px 12px rgb(37 93 155 / 4%);
}
.composer:focus-within {
  border-color:light-dark(#a9c9f3, #6387b5);
  box-shadow:0 0 0 3px rgb(124 183 255 / 8%), 0 0 30px rgb(82 158 255 / 15%);
}
@media (prefers-reduced-motion:no-preference) {
  .composer { transition:border-color 180ms,box-shadow 180ms }
}
@container (max-width:680px) {
  .toolbar>div.relative { position:static }
  .toolbar { position:relative }
  .toolbar>div.relative>div { top:100%; left:4px; max-width:95% }
}
</style>
