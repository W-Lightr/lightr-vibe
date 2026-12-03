<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowDown, MessageSquarePlus } from 'lucide-vue-next'
import type { Session } from '../../../types/session'
import MessageItem from './MessageItem.vue'
import AssistantTurn from './AssistantTurn.vue'
import { toContentParts } from '../../../utils/contentParts'
import type { TokenUsage } from '../../../types/session'
import PlanCard from './PlanCard.vue'
import { useConversationScroll } from '../../../composables/useConversationScroll'
import { useConversation } from '../../../composables/useConversation'
import { useSessionStore } from '../../../stores/session'
import { useWorkspaceStore } from '../../../stores/workspace'
import { isTauri } from '../../../utils/isTauri'

const props = defineProps<{ session: Session }>()

const workspace = useWorkspaceStore()
const sessionStore = useSessionStore()
const listRef = ref<HTMLElement | null>(null)

const { onScroll, restore, followIfAtBottom, scrollToBottom, showBackToLatest } =
  useConversationScroll(listRef)

// 打开会话标签时懒加载落盘消息（design §4）
watch(
  () => props.session.id,
  (id) => {
    void sessionStore.ensureMessages(id)
    void restore(id)
  },
  { immediate: true },
)

// 消息新增或流式增量：处于底部才跟随
watch(
  () => {
    const ms = props.session.messages
    const last = ms[ms.length - 1]
    return `${ms.length}:${last?.content.length ?? 0}:${last?.toolCalls?.length ?? 0}`
  },
  () => void followIfAtBottom(),
)

const generating = computed(() => workspace.isGenerating(props.session.id))

/** 悬浮/聚焦「回到最新」按钮时显示箭头（运行中默认显示波浪省略号） */
const hoverBackToLatest = ref(false)

/**
 * 按钮标题随运行态变化；悬浮/聚焦时已切回箭头，标题同步回「回到最新消息」。
 * 同一份文案也作为 aria-label，避免仅依赖 title（读屏软件支持不一致）。
 */
const backToLatestLabel = computed(() =>
  generating.value && !hoverBackToLatest.value ? '正在生成，回到最新消息' : '回到最新消息',
)

// 滚回底部 / 切会话会直接卸载按钮，浏览器不会再派发 mouseleave/blur；
// 这里主动复位，避免下次出现时残留「悬浮」态而只显示箭头。
watch(showBackToLatest, (visible) => {
  if (!visible) hoverBackToLatest.value = false
})

/**
 * 渲染单元。
 *
 * 用户规则：
 * 1. 连续的工具调用要折叠（不逐条平铺）；
 * 2. 有文字就显示文字；
 * 3. **除最后一轮外，所有轮次的结果都收纳**。
 *
 * 所以：
 * - 每轮交给 `AssistantTurn`，由它派生 parts 并切出「进度 / 尾部回答」
 * - 进度可折叠，尾部回答恒可见
 */
type Block =
  | {
      kind: 'user'
      key: string
      message: Session['messages'][number]
      /** 该消息之后的对话条数：编辑发送会将这些对话一并删除 */
      laterCount: number
    }
  | {
      kind: 'turn'
      key: string
      /** 本轮全部 assistant 消息（按原顺序） */
      messages: Session['messages']
      /** 本轮最后一条消息 id —— 重新生成 / 分叉用它定位 */
      lastMessageId: string
      streaming: boolean
      current: boolean
      /**
       * 默认是否展开。
       *
       * 只有**正在生成**的那一轮默认展开；历史会话打开时全部折叠。
       * 之前直接用 `current`（= 最后一段）当默认值，导致打开旧会话时
       * 最后一轮自动展开，看起来像「内容全都没折叠」。
       */
      defaultOpen: boolean
      /** 会话所属项目 —— 文件卡片点开时需要它定位项目 */
      projectId: string
      durationMs: number | null
      completedAt: number | null
      usage: TokenUsage | null
    }

/**
 * 把消息序列切成「用户气泡 / assistant 轮次」的块列表。
 *
 * 一条用户消息之后、下一条用户消息之前的所有 assistant 消息算一轮。
 * 每轮交给 `AssistantTurn`，由它做 parts 派生与「进度 / 回答」切分 ——
 * 这一层只负责分组和计算用时，不做任何内容判断。
 */
const blocks = computed<Block[]>(() => {
  const msgs = props.session.messages
  const out: Block[] = []
  let turn: Session['messages'] = []

  const flushTurn = (isLast: boolean) => {
    if (turn.length === 0) return
    const first = turn[0]
    const last = turn[turn.length - 1]
    const streaming = isLast && generating.value
    // 用时 = 首尾消息 createdAt 之差。Message 没有 updatedAt，这是近似值
    // （正文消息在流式开始时就创建，实际耗时会略偏短）。
    const durationMs =
      last.createdAt >= first.createdAt ? last.createdAt - first.createdAt : null
    out.push({
      kind: 'turn',
      key: `turn-${first.id}`,
      messages: turn,
      lastMessageId: last.id,
      streaming,
      current: isLast,
      defaultOpen: streaming,
      projectId: props.session.projectId ?? '',
      durationMs,
      completedAt: streaming ? null : last.createdAt,
      usage: isLast ? (props.session.tokenUsage ?? null) : null,
    })
    turn = []
  }

  for (let i = 0; i < msgs.length; i += 1) {
    const m = msgs[i]
    if (m.role === 'user') {
      flushTurn(false)
      out.push({
        kind: 'user',
        key: m.id,
        message: m,
        laterCount: msgs.length - i - 1,
      })
      continue
    }
    turn.push(m)
  }
  flushTurn(true)

  return out
})

/**
 * 折叠态，按轮次 key 存开合。
 *
 * `foldEpoch` 在每次发送新消息时 +1，旧 epoch 的记录一律失效 ——
 * 「发送新消息收起上方所有轮次」因此只是一次计数器自增，而不是遍历线程
 * （遍历会丢掉用户手动展开过的记录）。
 */

/**
 * 本轮是否展开。
 *
 * 规则（用户明确要求）：**结束后一律收起，要看自己展开**。
 *
 * 所以用户的手动选择**只在运行中有效** —— 一轮跑完（`streaming` 变 false）后
 * 选择作废，回到默认收起状态。这样：
 * - 运行中：默认展开（看实时输出），用户可临时收起/再展开；
 * - 结束后：不管之前怎么点过，一律收起成「工作了 X 秒」一行；
 * - 用户想看：点一下折叠头即可，且这次展开在**下一次发送新消息前**一直有效。
 *
 * `sealedAt` 记录「用户在每个轮次上的最后一次选择」，配合 `streaming` 判断
 * 是否仍然有效，而不是靠 epoch 遍历。
 */
const userChoice = ref<Record<string, boolean>>({})
const turnEpoch = ref<Record<string, number>>({})
const foldEpoch = ref(0)

function isTurnOpen(block: Extract<Block, { kind: 'turn' }>): boolean {
  // 运行中：默认展开，用户的临时选择优先
  if (block.streaming) {
    if (turnEpoch.value[block.key] !== foldEpoch.value) return block.defaultOpen
    return userChoice.value[block.key] ?? block.defaultOpen
  }
  // 已结束：一律收起，除非用户**在结束后**手动展开过
  if (turnEpoch.value[block.key] !== foldEpoch.value) return false
  const afterEnd = endedChoices.value[block.key]
  return afterEnd ?? false
}

/**
 * 结束之后用户手动展开的记录。
 *
 * 与运行中的临时选择分开存：运行中的点击属于「临时收起/展开」，不该跨越
 * 结算边界；只有结算后的操作才代表「我要看这一轮」。
 */
const endedChoices = ref<Record<string, boolean>>({})

function setTurnOpen(block: Extract<Block, { kind: 'turn' }>, open: boolean) {
  if (block.streaming) {
    // 运行中：临时选择，结算即作废
    userChoice.value = { ...userChoice.value, [block.key]: open }
    turnEpoch.value = { ...turnEpoch.value, [block.key]: foldEpoch.value }
    return
  }
  // 已结束：这才是「用户要一直看这一轮」的记录
  endedChoices.value = { ...endedChoices.value, [block.key]: open }
  turnEpoch.value = { ...turnEpoch.value, [block.key]: foldEpoch.value }
}

// 用户消息数变化 = 发送了新消息 → epoch +1 → 上方全部回到默认收起
watch(
  () => props.session.messages.filter((m) => m.role === 'user').length,
  () => {
    foldEpoch.value += 1
  },
)

/**
 * 最后一段（当前轮）是否仍在生成。
 *
 * 用于抑制底部的「正在生成…」兜底提示 —— 当前轮的进度行已经有 spinner，
 * 两处同时提示属于重复表达。
 */
const lastTurnStreaming = computed(() => {
  const msgs = props.session.messages
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i].role === 'assistant') {
      return generating.value && i === msgs.length - 1
    }
  }
  return false
})

const { regenerate, fork, editAndResend } = useConversation()

function onRegenerate(block: Extract<Block, { kind: 'turn' }>) {
  regenerate(props.session.id, block.lastMessageId)
}

function onEditResend(block: Extract<Block, { kind: 'user' }>, content: string) {
  editAndResend(props.session.id, block.message.id, content)
}

function onFork(block: Extract<Block, { kind: 'turn' }>) {
  const forked = fork(props.session.id, block.lastMessageId)
  if (forked) workspace.openSession(forked.id)
}
</script>

<template>
  <div class="relative min-h-0 flex-1">
    <div ref="listRef" class="no-scrollbar h-full overflow-y-auto" @scroll="onScroll">
      <div class="mx-auto max-w-3xl px-6 py-6">
        <template v-for="block in blocks" :key="block.key">
          <MessageItem
            v-if="block.kind === 'user'"
            :message="block.message"
            :editable="!generating"
            :later-count="block.laterCount"
            @edit-resend="onEditResend(block, $event)"
          />
          <AssistantTurn
            v-else
            :parts="toContentParts(block.messages)"
            :streaming="block.streaming"
            :current="block.current"
            :duration-ms="block.durationMs"
            :usage="block.usage"
            :completed-at="block.completedAt"
            :open="isTurnOpen(block)"
            :project-id="block.projectId"
            @update:open="(open) => setTurnOpen(block, open)"
            @regenerate="onRegenerate(block)"
            @fork="onFork(block)"
          />
        </template>

        <!-- 空会话引导 -->
        <div v-if="session.messages.length === 0" class="flex flex-col items-center gap-3 pt-28 text-neutral-500">
          <MessageSquarePlus class="h-8 w-8 text-neutral-400" />
          <p class="text-title-sm font-medium text-neutral-700">开始一段新的对话</p>
          <p class="text-body-sm text-neutral-500">
            {{ isTauri() ? '由 OpenCode Agent 提供真实回复' : '当前为本地 Mock 服务，回复内容仅用于界面演示' }}
          </p>
        </div>

        <!-- 计划卡（plan update）：随会话 planEntries 渲染，无条目则隐藏 -->
        <PlanCard :entries="session.planEntries ?? []" />

        <!--
          生成中兜底提示：三个点依次跳起（typing indicator）。
          之前是「脉冲蓝点 + 扫光文字」，蓝点与下方内容抢注意力，且扫光在长文本
          状态里显得吵；三点跳动是最小、最不打扰的「还在动」信号。
        -->
        <div
          v-if="generating && !lastTurnStreaming"
          class="mb-4 flex items-center gap-1.5 text-body-sm text-neutral-500"
        >
          <span class="typing-dots" aria-hidden="true" title="正在生成">
            <span />
            <span />
            <span />
          </span>
        </div>
      </div>
    </div>

    <!-- 返回最新消息：输入框正上方居中，不在底部时出现；运行中显示波浪省略号，悬浮/聚焦时变成箭头 -->
    <button
      v-if="showBackToLatest"
      type="button"
      class="absolute bottom-4 left-1/2 flex h-8 w-8 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-line bg-white text-neutral-500 shadow-elev-1 hover:bg-surface-panel"
      :title="backToLatestLabel"
      :aria-label="backToLatestLabel"
      @mouseenter="hoverBackToLatest = true"
      @mouseleave="hoverBackToLatest = false"
      @focus="hoverBackToLatest = true"
      @blur="hoverBackToLatest = false"
      @click="scrollToBottom"
    >
      <span v-if="generating && !hoverBackToLatest" class="scroll-wave" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <ArrowDown v-else class="h-4 w-4" />
    </button>
  </div>
</template>

<style scoped>
/*
 * 三点跳动加载指示。
 * 每个点用同样的 keyframes，靠 animation-delay 错开，形成依次起落的节奏。
 * 用 opacity + translateY 而不是缩放：在 12px 文字旁缩放几乎看不出来，
 * 位移才让人感到「在动」。
 */
.typing-dots {
  display: inline-flex;
  align-items: flex-end;
  gap: 3px;
  height: 16px;
}

.typing-dots > span {
  width: 6px;
  height: 6px;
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
    transform: translateY(-5px);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .typing-dots > span {
    animation: none;
    opacity: 0.6;
  }
}

/*
 * 「回到最新」按钮的运行态：三点波浪抖动。
 * 比打字指示器更小（按钮内 8px 见方），振幅也压到 3px，避免在圆形按钮里跳得发散；
 * 悬浮后由模板切回箭头，所以这里不需要 hover 规则。
 */
.scroll-wave {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.scroll-wave > span {
  width: 4px;
  height: 4px;
  border-radius: 9999px;
  background-color: currentColor;
  animation: scroll-wave 1.1s ease-in-out infinite;
}

.scroll-wave > span:nth-child(2) {
  animation-delay: 0.15s;
}

.scroll-wave > span:nth-child(3) {
  animation-delay: 0.3s;
}

@keyframes scroll-wave {
  0%,
  60%,
  100% {
    transform: translateY(0);
    opacity: 0.45;
  }
  30% {
    transform: translateY(-3px);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .scroll-wave > span {
    animation: none;
    opacity: 0.6;
  }
}
</style>
