<script setup lang="ts">
// Lightr Agent 面板：Office 窗口内的真实对话入口。
// POC 阶段直接建立独立 ACP 会话，通过 lightr-office MCP 读写当前文档 JSON。
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import { Bot, LoaderCircle, Send, Sparkles, Square, Undo2 } from 'lucide-vue-next'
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
const scrollEl = ref<HTMLDivElement | null>(null)
const { status, messages, toolStatus, send, stop } = useOfficeAgent(mode)

const quickActions =
  mode === 'slide'
    ? ['生成标题页', '添加要点页', '精简文案', '调整版式']
    : mode === 'sheet'
      ? ['汇总 B 列', '新增汇总行', '生成图表数据', '检查空值']
      : ['生成大纲', '润色全文', '扩写选中内容', '检查错别字']

/** 文档模式空态的三个起草入口（仿 GenOffice 左栏） */
const draftPills = ['帮我写一份项目周报', '写一篇产品发布公告', '列一个活动策划提纲']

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
    class="flex w-80 shrink-0 flex-col border-line-subtle"
    :class="side === 'left' ? 'border-r bg-surface-raised' : 'border-l bg-surface-panel'"
  >
    <div class="flex h-12 shrink-0 items-center gap-2 border-b border-line-subtle px-4">
      <Bot class="h-4 w-4 text-neutral-500" />
      <span class="text-title-sm font-semibold text-neutral-900">Lightr Agent</span>
      <span class="ml-auto flex items-center gap-1 rounded-md bg-surface-raised px-1.5 py-0.5 text-micro text-neutral-500">
        <span
          class="h-1.5 w-1.5 rounded-full"
          :class="status === 'error' ? 'bg-red-500' : status === 'generating' ? 'bg-neutral-900' : 'bg-green-500'"
        />
        {{ statusLabel }}
      </span>
      <button
        class="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900"
        title="撤销 AI 修改"
        @click="undoLast"
      >
        <Undo2 class="h-3.5 w-3.5" />
      </button>
    </div>

    <div ref="scrollEl" class="min-h-0 flex-1 overflow-auto px-4 py-4">
      <!-- 文档模式空态：居中的「让 AI 帮你从零起草」+ 起草入口 -->
      <div
        v-if="messages.length === 0 && mode === 'doc'"
        class="flex h-full flex-col items-center justify-center px-2 text-center"
      >
        <h2 class="text-[17px] leading-6 font-semibold text-neutral-900">让 AI 帮你从零起草</h2>
        <p class="mt-2 text-caption leading-5 text-neutral-500">
          描述主题、要点或粘贴参考素材，<br />
          AI 直接为你写出初稿。
        </p>
        <div class="mt-5 flex w-full max-w-[220px] flex-col gap-2">
          <button
            v-for="pill in draftPills"
            :key="pill"
            class="cursor-pointer rounded-full border border-line bg-surface-raised px-4 py-1.5 text-caption text-neutral-700 transition-colors hover:border-neutral-400 hover:text-neutral-900"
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
        v-if="messages.length === 0 && mode !== 'doc'"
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

      <div class="flex flex-col gap-3">
        <div
          v-for="item in messages"
          :key="item.id"
          class="max-w-[92%] rounded-card px-3 py-2 text-body-sm leading-6"
          :class="
            item.role === 'user'
              ? 'ml-auto bg-neutral-900 text-white'
              : item.status === 'error'
                ? 'bg-red-50 text-red-700'
                : 'bg-surface-raised text-neutral-700 shadow-elev-1'
          "
        >
          <p class="whitespace-pre-wrap break-words">{{ item.content || '…' }}</p>
        </div>
      </div>

      <div v-if="toolStatus" class="mt-3 flex items-center gap-1.5 text-caption text-neutral-500">
        <LoaderCircle class="h-3.5 w-3.5 animate-spin" />
        {{ toolStatus }}
      </div>

      <div v-if="messages.length > 0" class="mt-4">
        <p class="text-caption font-medium text-neutral-500">快捷指令</p>
        <div class="mt-2 flex flex-wrap gap-1.5">
          <button
            v-for="action in quickActions"
            :key="action"
            class="cursor-pointer rounded-md border border-line-subtle bg-surface-raised px-2 py-1 text-caption text-neutral-600 transition-colors hover:bg-surface-hover hover:text-neutral-900"
            @click="useQuickAction(action)"
          >
            {{ action }}
          </button>
        </div>
      </div>
    </div>

    <div class="shrink-0 border-t border-line-subtle p-3">
      <div class="rounded-lg border border-line bg-surface-raised p-2 shadow-elev-1">
        <textarea
          v-model="prompt"
          class="field-focus min-h-[72px] w-full resize-none rounded-md border border-transparent bg-transparent px-1.5 py-1 text-body text-neutral-800 outline-none placeholder:text-neutral-400"
          :placeholder="
            mode === 'slide'
              ? '描述你想生成的演示内容，或让 Agent 修改当前幻灯片…'
              : mode === 'sheet'
                ? '描述你想整理的数据，或让 Agent 修改当前工作表…'
                : '描述修改、写作要求，或直接提问…'
          "
          @keydown.enter.exact.prevent="submit"
        />
        <div class="mt-1 flex items-center justify-between">
          <span class="text-micro text-neutral-500">Enter 发送 · Shift+Enter 换行</span>
          <button
            v-if="status === 'generating'"
            class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900"
            title="停止生成"
            @click="stop"
          >
            <Square class="h-3.5 w-3.5" />
          </button>
          <button
            v-else
            class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-line bg-surface-raised text-neutral-700 transition-colors hover:border-neutral-400 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
            title="发送"
            :disabled="!canSend"
            @click="submit"
          >
            <Send class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  </aside>
</template>
