<script setup lang="ts">
// Lightr Agent 面板：Office 窗口内的真实对话入口。
// POC 阶段直接建立独立 ACP 会话，通过 lightr-office MCP 读写当前文档 JSON。
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import { Layers, LoaderCircle, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Send, Sparkles, Square, Undo2 } from 'lucide-vue-next'
import { useOfficeAgent } from '../../../composables/useOfficeAgent'
import {
  hasActiveOfficeDocument,
  hasActiveSheet,
  hasActiveSlideDeck,
  undoOfficeDocument,
  undoSheet,
  undoSlideDeck,
} from '../../../services/officeService'
import { isTauri } from '../../../utils/isTauri'
import type { SelectionEditRequest } from './selectionEdit'

const props = defineProps<{ mode?: 'doc' | 'slide' | 'sheet'; side?: 'left' | 'right' }>()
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
const scrollEl = ref<HTMLDivElement | null>(null)
const { status, messages, toolStatus, send, stop } = useOfficeAgent(mode)

/** 面板折叠：偏好写进 localStorage，重开窗口后保持 */
const COLLAPSE_KEY = 'lightr.office.aiPanelCollapsed'
const collapsed = ref(readCollapsed())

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

/** 空态起草入口：文档/表格复用同一套气泡按钮 */
const draftPills =
  mode === 'sheet'
    ? ['汇总金额列', '找出空值和重复项', '生成月度统计']
    : mode === 'slide'
      ? ['生成标题页', '添加要点页', '精简文案']
      : ['帮我写一份项目周报', '写一篇产品发布公告', '列一个活动策划提纲']

const emptyTitle =
  mode === 'sheet' ? '让 AI 帮你处理这个工作簿' : mode === 'slide' ? '让 AI 帮你完善演示' : '让 AI 帮你从零起草'
const emptyDescription =
  mode === 'sheet'
    ? '描述想要的修改，或询问数据。'
    : mode === 'slide'
      ? '描述想要的版式或文案，AI 直接修改当前幻灯片。'
      : '描述主题、要点或粘贴参考素材，\nAI 直接为你写出初稿。'

const panelTitle =
  mode === 'slide' ? '演示创作助手' : mode === 'sheet' ? '表格创作助手' : 'Office 创作助手'
const panelDescription =
  mode === 'slide'
    ? '让 Lightr Agent 读取当前幻灯片，生成标题页、要点页或调整文案与版式。修改会直接落到画布。'
    : mode === 'sheet'
      ? '让 Lightr Agent 读取当前工作表，写入数据、补公式结果或整理汇总。修改会直接落到表格。'
      : '让 Lightr Agent 读取当前文档、起草内容、调整结构或润色文字。修改会直接落到编辑器。'

const statusLabel = computed(() => {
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
  () => isDesktop.value && status.value !== 'generating' && prompt.value.trim().length > 0,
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
    if (mode === 'slide') await undoSlideDeck()
    else if (mode === 'sheet') await undoSheet()
    else await undoOfficeDocument()
    toast.success('已撤销上一次 AI 修改')
  } catch (error) {
    toast.warning(`撤销失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

async function submit(): Promise<void> {
  if (!isDesktop.value) {
    toast.info('Lightr Agent 需要在桌面端运行')
    return
  }
  if (status.value === 'generating') return
  const text = prompt.value.trim()
  if (!text) return
  const active =
    mode === 'slide'
      ? await hasActiveSlideDeck()
      : mode === 'sheet'
        ? await hasActiveSheet()
        : await hasActiveOfficeDocument()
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
  prompt.value = ''
  await send(text)
}

/**
 * 选区气泡的「AI 修改」入口：把选中范围 + 要求交给 Agent。
 * 由 WordEditor 通过 ref 调用；折叠状态会先展开面板。
 */
async function sendSelectionEdit(request: SelectionEditRequest): Promise<void> {
  if (!isDesktop.value) {
    toast.info('AI 修改需要在桌面端使用')
    return
  }
  if (status.value === 'generating') {
    toast.info('Agent 正在生成，请稍后再试')
    return
  }
  const instruction = request.instruction.trim()
  const selected = request.text.trim()
  if (!instruction || !selected) return

  if (collapsed.value) collapsed.value = false

  const blocks =
    request.blockFrom === request.blockTo
      ? `块 #${request.blockFrom}`
      : `块 #${request.blockFrom}–#${request.blockTo}`
  const quoted = selected.length > 3000 ? `${selected.slice(0, 3000)}…` : selected
  const promptText = [
    `请修改我选中的内容（${blocks}）。`,
    '',
    '选中文字：',
    `「${quoted}」`,
    '',
    `修改要求：${instruction}`,
    '',
    '只修改选中的范围，其他内容保持不变。',
  ].join('\n')

  await send(promptText)
}

/** 表格功能区 AI 按钮：直接向 Agent 发送一条任务 */
async function runSheetAction(instruction: string): Promise<void> {
  if (!isDesktop.value) {
    toast.info('AI 分析需要在桌面端使用')
    return
  }
  if (status.value === 'generating') {
    toast.info('Agent 正在生成，请稍后再试')
    return
  }
  const text = instruction.trim()
  if (!text) return
  if (collapsed.value) collapsed.value = false
  await send(text)
}

/** 点击功能区「Lightr AI」：展开面板并聚焦输入框 */
function focusPrompt(): void {
  if (collapsed.value) collapsed.value = false
  void nextTick(() => promptRef.value?.focus())
}

defineExpose({ sendSelectionEdit, runSheetAction, focusPrompt })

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
    class="flex shrink-0 flex-col overflow-hidden border-[#d9d9d9] bg-white transition-[width] duration-200 ease-out"
    :class="[side === 'left' ? 'border-r' : 'border-l', collapsed ? 'w-12' : 'w-[360px]']"
  >
    <!-- 折叠态：只留一条窄轨，按钮可展开 -->
    <div v-if="collapsed" class="flex h-full w-12 flex-col items-center gap-2 py-2">
      <button
        class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-[#f5f5f5] hover:text-neutral-900"
        :title="`展开${panelTitle}`"
        @click="collapsed = false"
      >
        <component :is="expandIcon" class="h-4 w-4" />
      </button>
      <span class="flex h-7 w-7 items-center justify-center rounded-[7px] bg-neutral-900 text-white">
        <Layers class="h-3.5 w-3.5" />
      </span>
      <span
        class="h-1.5 w-1.5 rounded-full"
        :class="status === 'error' ? 'bg-red-500' : status === 'generating' ? 'bg-neutral-900' : 'bg-green-500'"
        :title="statusLabel"
      />
    </div>

    <div v-else class="flex h-full w-[360px] min-h-0 flex-col">
      <div class="flex shrink-0 items-center gap-2 border-b border-[#e3e6ea] px-3.5 py-2.5">
      <span
        class="flex h-[22px] w-[22px] items-center justify-center rounded-[7px] bg-neutral-900 text-white"
      >
        <Layers class="h-3.5 w-3.5" />
      </span>
      <span class="text-[14px] font-semibold text-neutral-900">Lightr Agent</span>
      <span class="ml-auto flex items-center gap-1 text-micro text-neutral-500">
        <span
          class="h-1.5 w-1.5 rounded-full"
          :class="status === 'error' ? 'bg-red-500' : status === 'generating' ? 'bg-neutral-900' : 'bg-green-500'"
        />
        {{ statusLabel }}
      </span>
      <button
        class="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-[#f5f5f5] hover:text-neutral-900"
        title="撤销 AI 修改"
        @click="undoLast"
      >
        <Undo2 class="h-4 w-4" />
      </button>
      <button
        class="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-[#f5f5f5] hover:text-neutral-900"
        :title="`收起${panelTitle}`"
        @click="collapsed = true"
      >
        <component :is="collapseIcon" class="h-4 w-4" />
      </button>
    </div>

    <div ref="scrollEl" class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-8">
      <!-- 文档 / 表格空态：仿 GenOffice 的「让 AI 帮你…」 -->
      <div v-if="messages.length === 0 && mode !== 'slide'" class="mt-9 px-2.5 text-center">
        <h2 class="mb-2 text-[15px] font-semibold text-neutral-900">{{ emptyTitle }}</h2>
        <p class="whitespace-pre-line text-caption leading-relaxed text-neutral-500">
          {{ emptyDescription }}
        </p>
        <div class="mt-4 flex flex-col items-center gap-2">
          <button
            v-for="pill in draftPills"
            :key="pill"
            class="cursor-pointer rounded-[30px] border border-[#d9d9d9] bg-white px-4 py-2 text-[13px] leading-[1.4] text-neutral-900 transition-colors hover:border-[#b9b9b9] hover:bg-[#f5f5f5] active:scale-[0.98]"
            @click="prompt = pill"
          >
            {{ pill }}
          </button>
        </div>
        <p v-if="!isDesktop" class="mt-4 text-micro text-neutral-400">
          浏览器预览不启动 Agent；请在桌面端使用。
        </p>
      </div>

      <div
        v-if="messages.length === 0 && mode === 'slide'"
        class="rounded-card border border-line-subtle bg-surface-raised p-3 shadow-elev-1"
      >
        <div class="flex items-center gap-2">
          <Sparkles class="h-4 w-4 text-neutral-500" />
          <span class="text-body-sm font-medium text-neutral-800">{{ panelTitle }}</span>
        </div>
        <p class="mt-2 text-caption leading-5 text-neutral-500">{{ panelDescription }}</p>
        <p v-if="!isDesktop" class="mt-2 text-caption text-neutral-500">
          浏览器预览不启动 Agent；请在桌面端使用。
        </p>
      </div>

      <template v-for="item in messages" :key="item.id">
        <div
          v-if="item.role === 'user'"
          class="ml-auto max-w-[80%] rounded-[14px] bg-[#f5f5f5] px-4 py-2 text-body leading-[1.5] text-neutral-900"
        >
          <p class="whitespace-pre-wrap break-words">{{ item.content || '…' }}</p>
        </div>
        <div
          v-else
          class="text-body leading-relaxed"
          :class="item.status === 'error' ? 'text-red-600' : 'text-neutral-900'"
        >
          <p class="whitespace-pre-wrap break-words">{{ item.content || '…' }}</p>
        </div>
      </template>

      <div v-if="toolStatus" class="mt-3 flex items-center gap-1.5 text-caption text-neutral-500">
        <LoaderCircle class="h-3.5 w-3.5 animate-spin" />
        {{ toolStatus }}
      </div>

      <div v-if="messages.length > 0">
        <p class="text-caption font-medium text-neutral-500">快捷指令</p>
        <div class="mt-2 flex flex-wrap gap-1.5">
          <button
            v-for="action in quickActions"
            :key="action"
            class="cursor-pointer rounded-[30px] border border-[#d9d9d9] bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-[#f5f5f5] hover:text-neutral-900"
            @click="useQuickAction(action)"
          >
            {{ action }}
          </button>
        </div>
      </div>
    </div>

    <div class="shrink-0 px-3 pt-2 pb-3">
      <div class="rounded-2xl border border-[#e3e6ea] bg-white shadow-[0_6px_30px_rgb(0_0_0/8%)]">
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
            class="flex items-center gap-1 rounded-md bg-[#f5f5f5] px-1.5 py-1 text-micro text-neutral-600"
          >
            <Sparkles class="h-3 w-3" />
            Lightr Agent
          </span>
          <span class="truncate text-micro text-neutral-400">Enter 发送 · Shift+Enter 换行</span>
          <button
            v-if="status === 'generating'"
            class="ml-auto flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[35%] bg-[#f5f5f5] text-neutral-700 transition-colors hover:bg-[#ececec]"
            title="停止生成"
            @click="stop"
          >
            <Square class="h-3.5 w-3.5" />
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
</template>
