<script setup lang="ts">
// Lightr Agent 面板：Office 窗口内的真实对话入口。
// POC 阶段直接建立独立 ACP 会话，通过 lightr-office MCP 读写当前文档 JSON。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import { Brain, ChevronRight, FileText, LoaderCircle, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Redo2, Send, Sparkles, Undo2, Wrench } from 'lucide-vue-next'
import appLogo from '../../../../src-tauri/icons/icon.png'
import { useOfficeAgent, type OfficeAgentMessage } from '../../../composables/useOfficeAgent'
import type { OfficeReference } from '../../../services/officeReferences'
import KnowledgeReferences from '../../../components/KnowledgeReferences.vue'
import MarkdownContent from '../../coding/components/MarkdownContent.vue'
import VoiceButton from '../../coding/components/VoiceButton.vue'
import PermissionCard from '../../coding/components/PermissionCard.vue'
import AskQuestionCard from '../../coding/components/AskQuestionCard.vue'
import ToolCallPart from '../../coding/components/ToolCallPart.vue'
import {
  hasActiveOfficeDocument,
  hasActiveSheet,
  hasActiveSlideDeck,
  undoOfficeDocument,
  redoOfficeDocument,
  undoSheet,
  undoSlideDeck,
} from '../../../services/officeService'
import { isTauri } from '../../../utils/isTauri'
import { formatDuration } from '../../../utils/time'
import { selectionOutput, selectionPrompt, type SelectionEditRequest } from './selectionEdit'
import ImitationWizard from './ImitationWizard.vue'
import AppSelect from '../../../components/AppSelect.vue'
import type { AppSelectOption } from '../../../components/appSelect'
import SlideWizard, { type SlideWizardResult } from './SlideWizard.vue'
import { planDeckForBrief } from './deckPlan'
import { attachDeckImages } from './deckImages'
import type { DeckSpec } from './deckTemplates'
import {
  analyzeSlideClarifications,
  DEFAULT_CLARIFY_QUESTIONS,
  type SlideClarifyQuestion,
} from './slideClarify'

const props = defineProps<{
  resourceId: string
  active?: boolean
  prepareSheet?: () => Promise<void>
  mode?: 'doc' | 'slide' | 'sheet'
  side?: 'left' | 'right'
  slideDeckHandler?: (result: SlideWizardResult, spec?: DeckSpec | null) => Promise<void> | void
}>()
const mode = props.mode ?? 'doc'
const side = props.side ?? 'right'
const toast = useMessage()
// 新 WebView 首次 setup 可能早于 Tauri internals 注入，挂载后再确认一次。
const isDesktop = ref(isTauri())
onMounted(() => {
  isDesktop.value = isTauri()
})
const prompt = ref('')
const promptRef = ref<HTMLTextAreaElement | null>(null)
const voiceActive = ref(false)
function insertVoice(text: string) {
  prompt.value += text
  void nextTick(() => promptRef.value?.focus())
}
const wizardOpen = ref(false)
const wizardTopic = ref('')
const planningLabel = ref<string | null>(null)
/** 演示模式：首次发送先走需求确认（GenOffice Step 0 的 app 侧实现） */
const slideIntakeDone = ref(mode !== 'slide')
/** 从输入框进入问卷时暂存原文，取消后还原，提交后作为「原始需求」带给 Agent */
const pendingPrompt = ref('')
const wizardFromComposer = ref(false)
/** AI 根据用户请求生成的问题；加载中先用默认问题占位但不显示 */
const clarifyQuestions = ref<SlideClarifyQuestion[]>([...DEFAULT_CLARIFY_QUESTIONS])
const clarifyLoading = ref(false)
let clarifyToken = 0
const scrollEl = ref<HTMLDivElement | null>(null)
const {
  status, messages, send, stop, preparing, waiting, busy, permission, question, canContinue,
  engine, engines, override, available, agentName, loadEngines, engineError,
} = useOfficeAgent(props.resourceId, mode)
const sources = ref<OfficeReference[]>([])
let disposed = false
onBeforeUnmount(() => {
  disposed = true
  clarifyToken++
})
watch(engine, () => {
  if (sources.value.length) toast.info('已清除知识引用，请为新 Agent 重新选择')
  sources.value = []
  slideIntakeDone.value = mode !== 'slide'
}, { flush: 'sync' })
const canEdit = computed(() => engine.value === 'lightr_agent')

/** Agent 下拉（Codex 风格）：空值代表「Office 默认」。 */
const engineSelectOptions = computed<AppSelectOption[]>(() => [
  {
    label: override.value ? 'Office 默认' : `Office 默认 · ${agentName.value}`,
    value: '',
    hint: override.value ? agentName.value : undefined,
  },
  ...engines.value.map((item) => ({
    label: item.name,
    value: item.agentType,
    disabled: !item.enabled || !item.available,
    hint: !item.enabled || !item.available ? '不可用' : undefined,
  })),
])

function onEnginePick(value: string | number): void {
  override.value = value === '' ? null : (value as NonNullable<typeof override.value>)
}

/**
 * 过程区（思考 + 工具）折叠态：显式点过就用用户选择；
 * 否则运行中展开、结束后自动收起 —— 与主 Agent 的「工作了 X 秒」一致。
 */
const processOpen = ref<Record<string, boolean>>({})

function processExpanded(message: OfficeAgentMessage): boolean {
  return processOpen.value[message.id] ?? message.status === 'streaming'
}

function toggleProcess(message: OfficeAgentMessage): void {
  processOpen.value[message.id] = !processExpanded(message)
}

function hasProcess(message: OfficeAgentMessage): boolean {
  return Boolean(message.reasoning) || message.tools.length > 0
}

/**
 * 思考卡片自己的折叠态。
 *
 * **默认折叠，运行中也是**（用户要求，与编码对话一致）。标题行在流式期间
 * 显示「思考中」，足以说明 agent 还在动；用户点开则记住这次选择。
 */
const reasoningOpen = ref<Record<string, boolean>>({})

function reasoningExpanded(message: OfficeAgentMessage): boolean {
  return reasoningOpen.value[message.id] ?? false
}

function toggleReasoning(message: OfficeAgentMessage): void {
  reasoningOpen.value[message.id] = !reasoningExpanded(message)
}

/** 工具组自己的折叠态：和思考平级，不再缩在思考卡片下面 */
const toolsOpen = ref<Record<string, boolean>>({})

function toolsExpanded(message: OfficeAgentMessage): boolean {
  return toolsOpen.value[message.id] ?? message.status === 'streaming'
}

function toggleTools(message: OfficeAgentMessage): void {
  toolsOpen.value[message.id] = !toolsExpanded(message)
}

function toolFailureCount(message: OfficeAgentMessage): number {
  return message.tools.filter((tool) => tool.status === 'error').length
}

const RUNNING_LABEL: Record<string, string> = {
  execute: '正在运行命令',
  edit: '正在编辑文件',
  delete: '正在删除文件',
  move: '正在移动文件',
  read: '正在读取文件',
  search: '正在搜索',
  fetch: '正在抓取网页',
  think: '正在工作',
}

/** 过程标题：运行中显示当前动作，结束后显示「工作了 X 秒」 */
function workedLabel(message: OfficeAgentMessage): string {
  if (message.status === 'streaming') {
    const tool = [...message.tools].reverse().find((item) => item.status === 'running')
    if (tool?.kind && RUNNING_LABEL[tool.kind]) return RUNNING_LABEL[tool.kind]
    if (tool) return '正在执行'
    return '正在工作'
  }
  if (message.durationMs == null) return '工作已完成'
  return `工作了 ${formatDuration(message.durationMs)}`
}

/** 面板折叠：偏好写进 localStorage，重开窗口后保持 */
const COLLAPSE_KEY = 'lightr.office.aiPanelCollapsed'
const collapsed = ref(readCollapsed())
watch(() => collapsed.value || props.active === false, hidden => {
  if (hidden) voiceActive.value = false
})

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1'
  } catch {
    return false
  }
}

watch(collapsed, (value) => {
  try {
    localStorage.setItem(COLLAPSE_KEY, value ? '1' : '0')
  } catch {
    // 隐私模式 / 配额不足时忽略，折叠仍在本窗口生效
  }
})

const collapseIcon = side === 'left' ? PanelLeftClose : PanelRightClose
const expandIcon = side === 'left' ? PanelLeftOpen : PanelRightOpen

const quickActions =
  mode === 'slide'
    ? ['生成标题页', '添加要点页', '精简文案', '调整版式']
    : mode === 'sheet'
      ? ['汇总 B 列', '新增汇总行', '生成图表数据', '检查空值']
      : ['生成大纲', '润色全文', '扩写选中内容', '检查错别字']

/** 空态起草入口：文档/表格/演示复用同一套气泡按钮 */
const draftPills =
  mode === 'sheet'
    ? ['汇总金额列', '找出空值和重复项', '生成月度统计']
    : mode === 'slide'
      ? ['帮我做一份项目季度汇报', '做一份产品发布会演示', '做一份新人入职培训课件']
      : ['帮我写一份项目周报', '写一篇产品发布公告', '列一个活动策划提纲']

const emptyTitle =
  mode === 'sheet'
    ? '让 AI 帮你处理这个工作簿'
    : mode === 'slide'
      ? '让 AI 为你生成演示文稿'
      : '让 AI 帮你从零起草'
const emptyDescription =
  mode === 'sheet'
    ? '描述想要的修改，或询问数据。'
    : mode === 'slide'
      ? '描述主题、场合和大致页数，\nAI 直接生成整份幻灯片。'
      : '描述主题、要点或粘贴参考素材，\nAI 直接为你写出初稿。'

const panelTitle =
  mode === 'slide' ? '演示创作助手' : mode === 'sheet' ? '表格创作助手' : 'Office 创作助手'

const selectionPending = ref(false)
const selectionUndos: (() => boolean)[] = []
const statusLabel = computed(() => {
  if (selectionPending.value) return '正在修改选区'
  switch (status.value) {
    case 'connecting':
      return '连接中'
    case 'ready':
      return '就绪'
    case 'generating':
      return '生成中'
    case 'error':
      return '异常'
    default:
      return '待命'
  }
})

const canSend = computed(
  () =>
    isDesktop.value && !voiceActive.value &&
    available.value && !busy.value &&
    prompt.value.trim().length > 0,
)

function useQuickAction(text: string): void {
  prompt.value = text
}

async function undoLast(): Promise<void> {
  if (!isDesktop.value) {
    toast.info('撤销 AI 修改需要在桌面端使用')
    return
  }
  try {
    if (mode === 'doc' && selectionUndos.length) {
      if (!selectionUndos.pop()?.()) {
        selectionUndos.length = 0
        toast.info('文档已变化，请在编辑器中按 Ctrl+Z 撤销')
        return
      }
    } else if (mode === 'slide') await undoSlideDeck(props.resourceId)
    else if (mode === 'sheet') await undoSheet(props.resourceId)
    else await undoOfficeDocument(props.resourceId)
    toast.success('已撤销上一次 AI 修改')
  } catch (error) {
    toast.warning(`撤销失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

function redoLast(): void {
  if (!isDesktop.value) {
    toast.info('重做 AI 修改需要在桌面端使用')
    return
  }
  if (mode !== 'doc') {
    toast.info('当前模式暂不支持重做')
    return
  }
  void redoOfficeDocument(props.resourceId)
    .then(() => toast.success('已重做上一次 AI 修改'))
    .catch((error: unknown) => {
      toast.warning(`重做失败：${error instanceof Error ? error.message : String(error)}`)
    })
}

function submit() {
  return submitPrompt(false)
}

async function submitPrompt(resume: boolean): Promise<void> {
  if (busy.value || voiceActive.value) return
  const text = resume ? '继续执行' : prompt.value.trim()
  if (!text) return

  // 第一次对话：演示模式不管发什么，都先用问答确认主题/对象/重点/风格
  if (isDesktop.value && !available.value) {
    toast.warning('当前 Agent 不可用，请切换或重新检测')
    return
  }
  override.value = engine.value
  if (mode === 'slide' && !resume && !canContinue.value && !slideIntakeDone.value && (canEdit.value || !isDesktop.value)) {
    prompt.value = ''
    openIntake(text, true)
    return
  }

  if (!isDesktop.value) {
    toast.info('Agent 需要在桌面端运行')
    return
  }
  preparing.value = true
  try {
    if (canEdit.value) await props.prepareSheet?.()
    const active = !canEdit.value || (
      mode === 'slide'
        ? await hasActiveSlideDeck()
        : mode === 'sheet'
          ? await hasActiveSheet()
          : await hasActiveOfficeDocument()
    )
    if (disposed) return
    if (!active) {
      toast.warning(
        mode === 'slide'
          ? '请先打开演示文稿，注册当前幻灯片'
          : mode === 'sheet'
            ? '请先打开表格，注册当前工作表'
            : '请先在文档中写入内容，注册当前文档',
      )
      return
    }
    if (!resume) prompt.value = ''
    if (await send(text, undefined, sources.value)) sources.value = []
    else if (!resume && !canContinue.value && !prompt.value) prompt.value = text
  } catch (error) {
    toast.error(`无法读取当前文件：${String(error)}`)
  } finally {
    preparing.value = false
  }
}

async function sendSelectionEdit(request: SelectionEditRequest, apply: (parts: string[]) => (() => boolean) | null): Promise<void> {
  if (!isDesktop.value) {
    toast.info('AI 修改需要在桌面端使用')
    return
  }
  if (!canEdit.value) {
    toast.warning('修改选区请先切换至 Lightr Agent')
    return
  }
  if (busy.value) {
    toast.info('Agent 正在生成，请稍后再试')
    return
  }
  if (!available.value) {
    toast.warning('Lightr Agent 不可用，请检查配置')
    return
  }
  if (collapsed.value) collapsed.value = false
  const { system, prompt: original, display, multi } = selectionPrompt(request)
  if (!original.trim()) return
  selectionPending.value = true
  try {
    await send(`${system}\n\n选区原文：\n${original}`, display, [], reply => {
      if (disposed || !canEdit.value) throw new Error('Agent 已切换，未修改选区')
      const parts = selectionOutput(reply, multi)
      const undo = apply(parts)
      if (!undo) return '选中内容无需修改'
      selectionUndos.push(undo)
      if (selectionUndos.length > 20) selectionUndos.shift()
      toast.success('已修改选区，可按 Ctrl+Z 撤销')
      return parts.join('\n\n')
    })
  } finally {
    selectionPending.value = false
  }
}

/** 表格 / 演示功能区 AI 按钮：直接向 Agent 发送一条任务 */
async function runPanelAction(instruction: string, display?: string | null): Promise<void> {
  if (!isDesktop.value) {
    toast.info('AI 功能需要在桌面端使用')
    return
  }
  if (!canEdit.value) {
    toast.warning('直接编辑请先切换至 Lightr Agent')
    return
  }
  if (busy.value) {
    toast.info('Agent 正在生成，请稍后再试')
    return
  }
  const text = instruction.trim()
  if (!text) return
  if (collapsed.value) collapsed.value = false
  preparing.value = true
  try {
    await props.prepareSheet?.()
    if (await send(text, display, sources.value)) sources.value = []
  } catch (error) {
    toast.error(`无法同步工作表：${String(error)}`)
  } finally {
    preparing.value = false
  }
}

const runSheetAction = runPanelAction
const runSlideAction = runPanelAction

/** 仿写向导：选参考文档 → 确认结构 → 填主题，然后交给 Agent 写。 */
const imitationOpen = ref(false)
function openImitation(): void {
  if (collapsed.value) collapsed.value = false
  imitationOpen.value = true
}
async function submitImitation(payload: { prompt: string; display: string }): Promise<void> {
  imitationOpen.value = false
  await runPanelAction(payload.prompt, payload.display)
}

/** 点击功能区「Lightr AI」：展开面板并聚焦输入框 */
function focusPrompt(): void {
  if (collapsed.value) collapsed.value = false
  void nextTick(() => promptRef.value?.focus())
}

/** 打开需求确认：先用默认问题占位，再让 AI 按请求生成问题 */
function openIntake(topic: string, fromComposer: boolean): void {
  if (collapsed.value) collapsed.value = false
  wizardTopic.value = topic
  wizardFromComposer.value = fromComposer
  pendingPrompt.value = fromComposer ? topic : ''
  wizardOpen.value = true
  waiting.value = true
  clarifyQuestions.value = [...DEFAULT_CLARIFY_QUESTIONS]
  const token = ++clarifyToken
  clarifyLoading.value = isDesktop.value
  if (!isDesktop.value) return

  void analyzeSlideClarifications(topic)
    .then((questions) => {
      if (token !== clarifyToken || !wizardOpen.value) return
      if (questions.length >= 2) clarifyQuestions.value = questions
    })
    .catch(() => {
      if (token === clarifyToken) toast.warning('AI 分析失败，先用默认问题')
    })
    .finally(() => {
      if (token === clarifyToken) clarifyLoading.value = false
    })
}

function chooseDraftPill(pill: string): void {
  // 气泡只负责把话放进输入框；用户按发送后才进入问答确认
  prompt.value = pill
  if (collapsed.value) collapsed.value = false
  void nextTick(() => promptRef.value?.focus())
}

/** 关闭需求确认：从输入框进来的把原文还回去，并视为用户主动跳过 */
function cancelWizard(): void {
  waiting.value = false
  clarifyToken += 1
  clarifyLoading.value = false
  wizardOpen.value = false
  if (wizardFromComposer.value) {
    prompt.value = pendingPrompt.value
    wizardFromComposer.value = false
    pendingPrompt.value = ''
  }
  slideIntakeDone.value = true
}

async function submitWizard(result: SlideWizardResult): Promise<void> {
  if (status.value === 'generating' || planningLabel.value) {
    toast.info('Agent 正在生成，请稍后再试')
    return
  }
  preparing.value = true
  waiting.value = false
  wizardOpen.value = false
  clarifyToken += 1
  clarifyLoading.value = false
  const originalRequest = pendingPrompt.value.trim()
  // 需求确认完成：本次会话后续消息不再强制问卷
  slideIntakeDone.value = true
  wizardFromComposer.value = false
  pendingPrompt.value = ''
  // 桌面端：先让 LLM 规划结构，再按开关自动配图（失败都回退本地/占位排版）。
  let spec: DeckSpec | null = null
  if (isDesktop.value) {
    planningLabel.value = '正在规划演示结构…'
    try {
      const plan = await planDeckForBrief(result)
      if (plan.source === 'llm') spec = plan.spec
      else if (plan.reason) toast.warning(`AI 规划未生效，已使用本地模板：${plan.reason}`)

      if (spec && result.imageSearch) {
        planningLabel.value = '正在搜索配图…'
        const enriched = await attachDeckImages(spec, (progress) => {
          planningLabel.value = `正在搜索配图（${progress.index + 1}/${progress.total}）…`
        })
        spec = enriched.spec
        if (enriched.attached > 0) {
          toast.success(`已自动配图 ${enriched.attached} 张，来源与授权已写入页面备注`)
        }
        if (enriched.failed > 0) {
          toast.info(`${enriched.failed} 张配图未找到，已保留原排版`)
        }
      }
    } catch (error) {
      toast.warning(`自动配图失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      planningLabel.value = null
    }
  }
  if (disposed) return
  try {
    await props.slideDeckHandler?.(result, spec)
  } catch (error) {
    status.value = 'error'
    toast.error(`创建演示失败：${String(error)}`)
    preparing.value = false
    return
  }
  if (disposed) return
  const theme = spec?.theme ?? result.theme
  const promptText = [
    spec
      ? `画布已按 AI 规划生成 ${spec.pages.length} 页，主题已应用。页面结构：\n${spec.pages
          .map((page, index) => `${index + 1}. ${page.title}（${page.kind}）`)
          .join('\n')}`
      : '画布已根据问卷生成 8 页骨架（封面、目录、项目概况、目标与进展、关键里程碑、数据与增长、风险与下一步、结尾），主题已应用。',
    spec?.pages.some((page) => page.imageSrc)
      ? '封面/正文页已自动配图，署名写在页面备注；不要删除、替换或新增图片，只打磨文字。'
      : '',
    `主题：${result.topic}`,
    `项目类型：${result.projectType}`,
    `汇报对象：${result.audience}`,
    `重点内容：${result.focus.join('、')}`,
    `风格：${theme.name}（背景 ${theme.background}，主色 ${theme.accent}，文字 ${theme.text}）。`,
    ...(result.clarifications.length > 0
      ? [
          '需求确认：',
          ...result.clarifications.map((item) => `- ${item.question}：${item.answer.join('、')}`),
        ]
      : []),
    originalRequest && originalRequest !== result.topic
      ? `原始需求：${originalRequest.slice(0, 500)}`
      : '',
    spec
      ? '请先调用 slide_get 读取现有页面，然后用 set_slide_text / set_slide_element 打磨标题与要点文案；保持现有页数与版式，不要新增或删除页面。'
      : '请先调用 slide_get 读取现有页面，然后逐页用 set_slide_text / set_slide_element 补全真实文字与要点；不要重复生成已经存在的页面，需要时最多补充 1–2 页。',
    '每页标题不超过 18 字，正文要点 3–5 条；数据不确定时使用示例数据并注明“示例”，不要编造精确数字。',
  ]
    .filter((line) => line !== '')
    .join('\n')
  // 问卷生成的编排 prompt 属于内部指令：不插入用户气泡
  try {
    if (isDesktop.value) {
      if (await send(promptText, null, sources.value)) sources.value = []
      else if (!canContinue.value && !prompt.value) prompt.value = `请根据参考资料完善现有演示：${result.topic}`
    }
  } finally {
    preparing.value = false
  }
}

defineExpose({ sendSelectionEdit, runSheetAction, runSlideAction, focusPrompt })

watch(
  messages,
  async () => {
    await nextTick()
    const el = scrollEl.value
    if (el) el.scrollTop = el.scrollHeight
  },
  { deep: true },
)
</script>

<template>
  <aside
    class="flex shrink-0 flex-col overflow-hidden border-line bg-white transition-[width] duration-200 ease-out"
    :class="[side === 'left' ? 'border-r' : 'border-l', collapsed ? 'w-12' : 'w-[360px]']"
  >
    <!-- 折叠态：只留一条窄轨，按钮可展开 -->
    <div v-if="collapsed" class="flex h-full w-12 flex-col items-center gap-2 py-2">
      <button
        class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900"
        :title="`展开${panelTitle}`"
        @click="collapsed = false"
      >
        <component :is="expandIcon" class="h-4 w-4" />
      </button>
      <img :src="appLogo" alt="Lightr" class="size-7 shrink-0 object-contain" />
      <span
        class="h-1.5 w-1.5 rounded-full"
        :class="
          status === 'error'
            ? 'bg-red-500'
            : status === 'generating'
              ? 'animate-pulse bg-blue-500 shadow-[0_0_0_3px_rgba(59,130,246,0.25)]'
              : 'bg-green-500'
        "
        :title="statusLabel"
      />
    </div>

    <div v-else class="flex h-full w-[360px] min-h-0 flex-col">
      <div class="flex shrink-0 items-center gap-2 border-b border-line px-3.5 py-2.5">
      <img :src="appLogo" alt="Lightr" class="size-[22px] shrink-0 object-contain" />
      <span class="text-[14px] font-semibold text-neutral-900">{{ panelTitle }}</span>
      <span class="ml-auto flex items-center gap-1 text-micro text-neutral-500">
        <span
          class="h-1.5 w-1.5 rounded-full"
          :class="
            status === 'error'
              ? 'bg-red-500'
              : status === 'generating'
                ? 'animate-pulse bg-blue-500 shadow-[0_0_0_3px_rgba(59,130,246,0.2)]'
                : 'bg-green-500'
          "
        />
        <span :class="status === 'generating' ? 'text-blue-600' : ''">{{ statusLabel }}</span>
      </span>
      <button
        class="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900"
        title="撤销 AI 修改"
        :disabled="busy"
        @click="undoLast"
      >
        <Undo2 class="h-4 w-4" />
      </button>
      <button
        v-if="mode === 'doc'"
        class="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900"
        title="重做 AI 修改"
        :disabled="busy"
        @click="redoLast"
      >
        <Redo2 class="h-4 w-4" />
      </button>
      <button
        class="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900"
        :title="`收起${panelTitle}`"
        @click="collapsed = true"
      >
        <component :is="collapseIcon" class="h-4 w-4" />
      </button>
    </div>

      <!-- 工作中：顶部流光条，面板收起/展开都能看到状态点脉冲 -->
      <div v-if="status === 'generating'" class="generating-bar" aria-hidden="true" />

    <div ref="scrollEl" class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4" :class="wizardOpen ? 'py-4' : 'py-8'">
      <SlideWizard
        v-if="mode === 'slide' && wizardOpen"
        :topic="wizardTopic"
        :questions="clarifyQuestions"
        :loading="clarifyLoading"
        @cancel="cancelWizard"
        @submit="submitWizard"
      />

      <div
        v-if="planningLabel"
        class="flex items-center gap-2 rounded-lg border border-line bg-surface-panel px-3 py-2.5 text-caption text-neutral-600"
      >
        <LoaderCircle class="h-3.5 w-3.5 animate-spin" />
        {{ planningLabel }}（失败会自动回退）
      </div>

      <!-- 文档 / 表格 / 演示空态：仿 GenOffice 的「让 AI 帮你…」 -->
      <div v-if="messages.length === 0 && !wizardOpen && !planningLabel" class="mt-9 px-2.5 text-center">
        <h2 class="mb-2 text-[15px] font-semibold text-neutral-900">{{ emptyTitle }}</h2>
        <p class="whitespace-pre-line text-caption leading-relaxed text-neutral-500">
          {{ emptyDescription }}
        </p>
        <div class="mt-4 flex flex-col items-center gap-2">
          <button
            v-for="pill in draftPills"
            :key="pill"
            class="cursor-pointer rounded-[30px] border border-line bg-white px-4 py-2 text-[13px] leading-[1.4] text-neutral-900 transition-colors hover:border-line-strong hover:bg-surface-hover active:scale-[0.98]"
            @click="chooseDraftPill(pill)"
          >
            {{ pill }}
          </button>
          <button
            v-if="mode === 'doc'"
            class="mt-1 flex cursor-pointer items-center gap-1.5 rounded-[30px] border border-dashed border-line px-4 py-2 text-[13px] leading-[1.4] text-neutral-600 transition-colors hover:border-line-strong hover:bg-surface-hover hover:text-neutral-900"
            @click="openImitation"
          >
            <FileText class="h-3.5 w-3.5" />
            仿照旧文档写作
          </button>
        </div>
        <p v-if="!isDesktop" class="mt-4 text-micro text-neutral-400">
          浏览器预览不启动 Agent；请在桌面端使用。
        </p>
      </div>

      <template v-for="item in messages" :key="item.id">
        <div
          v-if="item.role === 'system'"
          class="my-1 flex items-center gap-2 text-micro text-neutral-400"
          title="CLI 已压缩上下文，早期消息被总结成摘要后继续"
        >
          <span class="h-px flex-1 bg-line" />
          <span class="shrink-0">{{ item.content }}</span>
          <span class="h-px flex-1 bg-line" />
        </div>
        <div
          v-else-if="item.role === 'user'"
          class="ml-auto max-w-[80%] rounded-[14px] bg-surface-hover px-4 py-2 text-body leading-[1.5] text-neutral-900"
        >
          <p class="whitespace-pre-wrap break-words">{{ item.content || '…' }}</p>
        </div>
        <div
          v-else
          class="min-w-0 text-body leading-relaxed text-neutral-900"
        >
          <p class="mb-1 text-micro text-neutral-500">{{ item.agentName }}</p>
          <p v-for="(source, index) in item.sources" :key="index" class="break-all text-caption text-neutral-600">
            [{{ index + 1 }}] {{ source }}
          </p>
          <!-- 过程区：思考 + 工具，标题行「正在… / 工作了 X 秒」 -->
          <div v-if="hasProcess(item)" class="mb-2">
            <button
              class="flex w-full cursor-pointer items-center gap-1.5 border-b border-line pb-1.5 text-left text-body-sm font-medium text-neutral-500 transition-colors hover:text-neutral-700"
              :title="processExpanded(item) ? '收起过程' : '展开过程'"
              @click="toggleProcess(item)"
            >
              <LoaderCircle
                v-if="item.status === 'streaming'"
                class="h-3.5 w-3.5 shrink-0 animate-spin opacity-70"
              />
              <span class="min-w-0 truncate">{{ workedLabel(item) }}</span>
              <span class="flex-1" />
              <ChevronRight
                class="h-3.5 w-3.5 shrink-0 opacity-50 transition-transform"
                :class="processExpanded(item) && 'rotate-90'"
              />
            </button>

            <div v-if="processExpanded(item)" class="mt-2 flex flex-col gap-2">
              <!-- 思考卡片：单独折叠，避免原始思考直接铺在标题下面 -->
              <div v-if="item.reasoning">
                <button
                  class="flex w-full cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-left text-body-sm text-neutral-500 transition-colors hover:text-neutral-700"
                  :title="reasoningExpanded(item) ? '收起思考' : '展开思考'"
                  @click="toggleReasoning(item)"
                >
                  <Brain class="h-3.5 w-3.5 shrink-0 opacity-60" />
                  <span>{{ item.status === 'streaming' && !item.content ? '思考中' : '思考' }}</span>
                  <span class="flex-1" />
                  <ChevronRight
                    class="h-3.5 w-3.5 shrink-0 opacity-50 transition-transform"
                    :class="reasoningExpanded(item) && 'rotate-90'"
                  />
                </button>
                <div
                  v-if="reasoningExpanded(item)"
                  class="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-line pl-3 text-body-sm leading-5 text-neutral-500"
                >
                  {{ item.reasoning }}
                </div>
              </div>
              <!-- 工具组：与思考平级，自己带标题和折叠 -->
              <div v-if="item.tools.length > 0">
                <button
                  class="flex w-full cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-left text-body-sm text-neutral-500 transition-colors hover:text-neutral-700"
                  :title="toolsExpanded(item) ? '收起工具' : '展开工具'"
                  @click="toggleTools(item)"
                >
                  <Wrench class="h-3.5 w-3.5 shrink-0 opacity-60" />
                  <span>{{ item.tools.length }} 个工具</span>
                  <span
                    v-if="item.status === 'streaming'"
                    class="flex items-center gap-1 text-caption text-blue-600"
                  >
                    <LoaderCircle class="h-3 w-3 animate-spin" />
                    运行中
                  </span>
                  <span
                    v-else-if="toolFailureCount(item) > 0"
                    class="text-caption text-red-500"
                  >
                    · {{ toolFailureCount(item) }} 个失败
                  </span>
                  <span v-else class="text-caption text-neutral-400">· 已完成</span>
                  <span class="flex-1" />
                  <ChevronRight
                    class="h-3.5 w-3.5 shrink-0 opacity-50 transition-transform"
                    :class="toolsExpanded(item) && 'rotate-90'"
                  />
                </button>
                <div
                  v-if="toolsExpanded(item)"
                  class="mt-1 flex flex-col gap-1.5 border-l border-line pl-2"
                >
                  <ToolCallPart v-for="tool in item.tools" :key="tool.id" :part="tool" />
                </div>
              </div>
            </div>
          </div>

          <!-- 最终输出：恒可见，不参与过程折叠 -->
          <MarkdownContent v-if="item.content" :content="item.content" />
          <div v-if="item.status === 'error'" class="mt-2">
            <p class="whitespace-pre-wrap break-all text-red-600">{{ item.error }}</p>
            <button
              v-if="canContinue && !sources.length && item.id === messages[messages.length - 1]?.id"
              type="button"
              class="mt-2 cursor-pointer rounded-lg border border-line px-3 py-1.5 text-body-sm hover:bg-surface-hover disabled:opacity-50"
              :disabled="busy || !available"
              @click="submitPrompt(true)"
            >继续执行</button>
          </div>
          <p v-else-if="item.status === 'streaming' && !item.content && !hasProcess(item)" class="text-neutral-500">
            …
          </p>
        </div>
      </template>

      <!-- 会话底部的工作动画：和顶部流光条互补，滚到底也能看到在动 -->
      <div
        v-if="status === 'generating'"
        class="flex items-center gap-1.5 text-caption text-neutral-500"
      >
        <span class="typing-dots" aria-hidden="true" title="正在工作">
          <span />
          <span />
          <span />
        </span>
        <span>正在工作</span>
      </div>

      <div v-if="messages.length > 0">
        <p class="text-caption font-medium text-neutral-500">快捷指令</p>
        <div class="mt-2 flex flex-wrap gap-1.5">
          <button
            v-for="action in quickActions"
            :key="action"
            class="cursor-pointer rounded-[30px] border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover hover:text-neutral-900"
            @click="useQuickAction(action)"
          >
            {{ action }}
          </button>
        </div>
      </div>
    </div>

    <div class="shrink-0 px-3 pt-2 pb-3">
      <p v-if="engineError || (engine && !available)" role="alert" class="mb-1 text-caption text-red-600">
        {{ engineError || `${agentName} 不可用` }} <button :disabled="busy" class="underline" @click="loadEngines">重新检测</button>
      </p>
      <p v-if="engine && !canEdit" class="mb-1 px-1 text-caption text-neutral-500">仅文字建议，不能直接读写文件。编辑请选 Lightr Agent。</p>
      <PermissionCard v-if="permission" :key="permission.requestId" :event="permission" />
      <AskQuestionCard v-if="question" :key="question.requestId" :event="question" />
      <button
        v-if="mode === 'doc'"
        type="button"
        class="mb-1.5 flex cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface-hover px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:border-line-strong hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="busy"
        aria-haspopup="dialog"
        title="选一份旧文档，仿照它的结构与风格写新内容"
        @click="openImitation"
      >
        <FileText class="size-3.5" />
        仿写
      </button>
      <KnowledgeReferences v-else v-model="sources" :agent-name="agentName" :disabled="busy" />
      <div class="rounded-2xl border border-line bg-white shadow-[0_6px_30px_rgb(0_0_0/8%)]">
        <textarea
          ref="promptRef"
          v-model="prompt"
          rows="2"
          class="block min-h-12 w-full resize-none border-none bg-transparent px-3.5 pt-3 pb-1 text-body leading-6 text-neutral-900 outline-none placeholder:text-neutral-400"
          :placeholder="
            mode === 'slide'
              ? '描述你想生成的演示内容，或让 Agent 修改当前幻灯片…'
              : mode === 'sheet'
                ? '描述你想整理的数据，或让 Agent 修改当前工作表…'
                : '描述修改、写作要求，或直接提问…'
          "
          @keydown.enter.exact.prevent="submit"
        />
        <div class="flex items-center gap-2 px-2.5 pt-1 pb-2">
          <span
            class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-1 text-caption text-neutral-600"
            :class="{ 'flex-1': mode === 'doc' }"
          >
            <Sparkles class="h-3 w-3 shrink-0" />
            <AppSelect
              size="sm"
              block
              :model-value="override ?? ''"
              :options="engineSelectOptions"
              :disabled="busy"
              aria-label="当前文件 Agent"
              @update:model-value="onEnginePick"
            />
          </span>
          <span v-if="mode !== 'doc'" class="truncate text-micro text-neutral-400">Enter 发送</span>
          <VoiceButton
            v-if="mode === 'doc' && props.active !== false"
            :context="resourceId"
            :disabled="busy && !voiceActive"
            @active="voiceActive = $event"
            @insert="insertVoice"
          />
          <button
            v-if="selectionPending || status === 'generating'"
            class="stop-button ml-auto flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[35%] text-white"
            title="暂停生成"
            @click="stop"
          >
            <span class="block h-3 w-3 rounded-[2px] bg-white" />
          </button>
          <button
            v-else
            class="ml-auto flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[35%] bg-neutral-900 text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-200 disabled:text-neutral-400"
            title="发送"
            :disabled="!canSend"
            @click="submit"
          >
            <Send class="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
    </div>
  </aside>

  <ImitationWizard :open="imitationOpen" @close="imitationOpen = false" @submit="submitImitation" />
</template>

<style scoped>
/* 生成中：顶部流光条，替代不明显的静态状态 */
.generating-bar {
  height: 2px;
  flex-shrink: 0;
  background-image: linear-gradient(90deg, transparent, #3b82f6, #60a5fa, transparent);
  background-size: 45% 100%;
  background-repeat: no-repeat;
  background-position: -50% 0;
  animation: generating-slide 1.15s linear infinite;
}

@keyframes generating-slide {
  from {
    background-position: -50% 0;
  }
  to {
    background-position: 150% 0;
  }
}

/* 暂停生成：红色 + 呼吸光晕，明确表示「点这里可以停」 */
.stop-button {
  background: #dc2626;
  animation: stop-glow 1.8s ease-out infinite;
}

.stop-button:hover {
  background: #b91c1c;
}

@keyframes stop-glow {
  0% {
    box-shadow: 0 0 0 0 rgb(220 38 38 / 55%);
  }
  70% {
    box-shadow: 0 0 0 9px rgb(220 38 38 / 0%);
  }
  100% {
    box-shadow: 0 0 0 0 rgb(220 38 38 / 0%);
  }
}

/* 会话底部的三点跳动：滚到底时也能确认 Agent 还在工作 */
.typing-dots {
  display: inline-flex;
  align-items: flex-end;
  gap: 3px;
  height: 14px;
}

.typing-dots > span {
  width: 5px;
  height: 5px;
  border-radius: 9999px;
  background-color: currentColor;
  animation: typing-bounce 1.2s ease-in-out infinite;
}

.typing-dots > span:nth-child(2) {
  animation-delay: 0.16s;
}

.typing-dots > span:nth-child(3) {
  animation-delay: 0.32s;
}

@keyframes typing-bounce {
  0%,
  60%,
  100% {
    transform: translateY(0);
    opacity: 0.4;
  }
  30% {
    transform: translateY(-4px);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .typing-dots > span {
    animation: none;
    opacity: 0.6;
  }

  .generating-bar {
    animation: none;
    background: #3b82f6;
    background-size: 100% 100%;
    background-position: 0 0;
  }

  .stop-button {
    animation: none;
    box-shadow: 0 0 0 3px rgb(220 38 38 / 25%);
  }
}
</style>
