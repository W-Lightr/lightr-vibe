<script setup lang="ts">
// 单个工具调用卡片 —— 对齐 codeg 的 ToolCallPart。
//
// 版式（参考设计图）：
//   [>_] $ command ...                    (✓ 已完成)  ⌄
//
// - 左侧是工具图标（按 ACP `kind`）
// - 中间是标题 / 命令摘要（等宽，过长省略号截断）
// - 右侧是**状态胶囊**：已完成（绿）/ 运行中（蓝）/ 失败（红）
// - 最右是展开箭头
//
// 图标用 `kind` 而不是猜中文标题 —— 按标题关键词分类在上一轮迭代已经踩过坑。
import { computed, ref } from 'vue'
import {
  Check,
  ChevronDown,
  ChevronRight,
  FilePen,
  FileText,
  Image as ImageIcon,
  LoaderCircle,
  Maximize2,
  Search,
  SquareTerminal,
  Wrench,
  X,
} from 'lucide-vue-next'
import type { ToolCallPartData } from '../../../types/contentPart'
import { parseCodexCollabInput } from '../../../utils/codexCollab'
import DelegationCard from './DelegationCard.vue'
import LocalPicture from '../../image/LocalPicture.vue'

const props = defineProps<{ part: ToolCallPartData }>()

// adapter 的工具标题形态不稳定：`mcp__lightr-ask__delegate_to_agent`、
// `lightr-ask_delegate_to_agent`、`delegate_to_agent` 都要识别成委派卡。
const isDelegation = computed(() => /(?:^|[_-])(delegate_to_agent|get_delegation_status|cancel_delegation)$/i.test(props.part.name))
const nativeCodexCollab = computed(() => parseCodexCollabInput(props.part.input))

const expanded = ref(false)
const previewId = ref('')

/**
 * `kind` → 图标。
 *
 * `delete` / `move` 归到编辑类：对用户来说都是「改了文件」，没必要为它们
 * 再单独准备图标。
 */
const KIND_ICON = {
  execute: SquareTerminal,
  edit: FilePen,
  delete: FilePen,
  move: FilePen,
  read: FileText,
  search: Search,
  fetch: Search,
  switch_mode: Wrench,
  think: Wrench,
  other: Wrench,
} as const

const icon = computed(() => {
  const kind = props.part.kind ?? 'other'
  return KIND_ICON[kind as keyof typeof KIND_ICON] ?? Wrench
})

/** 标题：优先 agent 给的 name，缺失时按 kind 兜底 */
const title = computed(() => {
  if (props.part.name.trim()) return props.part.name
  switch (props.part.kind) {
    case 'execute':
      return '运行了命令'
    case 'edit':
      return '编辑了文件'
    case 'read':
      return '读取了文件'
    case 'search':
      return '搜索了内容'
    default:
      return '工具调用'
  }
})

/**
 * 一行摘要：命令文本或文件路径。
 *
 * 命令内容统一压成一行（换行会破坏单行布局），过长由容器省略号截断 ——
 * 不在数据层截断，那样会丢掉用户展开后想看的信息。
 */
const summary = computed(() => {
  const raw = (props.part.input || props.part.paths?.[0] || '').trim()
  return raw.replace(/\s+/g, ' ')
})

const hasDetail = computed(() => Boolean(
  props.part.input || props.part.result || props.part.artworks?.length,
))
const artworkAlt = computed(() => {
  const text = (props.part.input || props.part.result || 'Agent 生成图片').replace(/\s+/g, ' ').trim()
  return text.length > 80 ? `${text.slice(0, 80)}…` : text
})

/** 类别动词（图3 胶囊里的「等待 / 运行」位） */
const kindLabel = computed(() => {
  if (props.part.status === 'running') {
    switch (props.part.kind) {
      case 'execute':
        return '运行'
      case 'edit':
        return '编辑'
      case 'read':
        return '读取'
      case 'search':
        return '搜索'
      default:
        return '执行'
    }
  }
  switch (props.part.kind) {
    case 'execute':
      return '命令'
    case 'edit':
    case 'delete':
    case 'move':
      return '编辑'
    case 'read':
      return '读取'
    case 'search':
    case 'fetch':
      return '搜索'
    default:
      return '工具'
  }
})

/** 状态胶囊：codeg 用「✓ 已完成」这种文字胶囊，而不是裸图标 */
const statusLabel = computed(() => {
  switch (props.part.status) {
    case 'running':
      return '运行中'
    case 'error':
      return '失败'
    default:
      return '已完成'
  }
})

/** ACP 内置文件/命令类别：胶囊显示中文动词；其余（MCP、扩展工具）显示工具名 */
const VERB_KINDS = ['execute', 'edit', 'delete', 'move', 'read', 'search', 'fetch']

/**
 * 工具名：agent 的 title 形如 `context7: resolve-library-id · 描述…`，
 * 取 ` · ` 前的首段作为胶囊文字；title 缺失时 name 会回落成 toolCallId（无展示意义）。
 */
const toolName = computed(() => {
  const name = props.part.name.trim()
  if (!name || name === props.part.id) return ''
  const head = name.split(' · ')[0] ?? ''
  return head.trim() || name
})

/** 胶囊文字：避免 MCP / 未知类别一律显示「工具」，让用户知道具体是哪个工具 */
const capsuleLabel = computed(() => {
  if (VERB_KINDS.includes(props.part.kind ?? '')) return kindLabel.value
  return toolName.value || kindLabel.value
})

/** 胶囊 hover 提示：完整工具标题；name 回落成 toolCallId（或为空）时不给无意义的 id */
const capsuleTitle = computed(() => {
  const name = props.part.name.trim()
  return name && name !== props.part.id ? name : undefined
})
</script>

<template>
  <div class="min-w-0 max-w-full">
    <DelegationCard v-if="isDelegation || nativeCodexCollab" :part="part" :native-collab="nativeCodexCollab" />
    <div v-else class="max-w-full overflow-hidden rounded-md">
    <button
      class="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-body-sm transition-colors hover:bg-surface-hover/70"
      :class="hasDetail ? 'cursor-pointer' : 'cursor-default'"
      :disabled="!hasDetail"
      @click="expanded = !expanded"
    >
      <!-- 状态点：运行中绿点脉冲（图3 的「●」），结束变灰 -->
      <span
        class="h-1.5 w-1.5 shrink-0 rounded-full"
        :class="{
          'bg-emerald-500': part.status === 'running',
          'bg-red-500': part.status === 'error',
          'bg-neutral-300': part.status === 'done',
        }"
      />

      <!-- 类别胶囊：图标 + 动词 / 工具名（MCP 等未知类别显示具体工具） -->
      <span
        class="flex shrink-0 items-center gap-1 rounded-md bg-neutral-100 px-1.5 py-0.5 text-caption text-neutral-500"
        :title="capsuleTitle"
      >
        <component :is="icon" class="h-3 w-3 shrink-0" />
        <span class="max-w-[180px] truncate">{{ capsuleLabel }}</span>
      </span>

      <!-- 标题 + 摘要。命令类只显示 `$ xxx`，标题已在胶囊里聚合过，不必重复 -->
      <span
        v-if="summary"
        class="min-w-0 flex-1 truncate font-mono text-caption tabular-nums text-neutral-700"
        :title="summary"
      >
        <span v-if="part.kind === 'execute'" class="text-neutral-500">$ </span>{{ summary }}
      </span>
      <span v-else class="min-w-0 flex-1 truncate text-neutral-700">{{ title }}</span>

      <!-- 状态胶囊 -->
      <span
        class="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-caption"
        :class="{
          'bg-neutral-100 text-neutral-500': part.status === 'done',
          'bg-red-50 text-red-600': part.status === 'error',
          'bg-blue-50 text-blue-600': part.status === 'running',
        }"
      >
        <LoaderCircle v-if="part.status === 'running'" class="h-3 w-3 animate-spin" />
        <X v-else-if="part.status === 'error'" class="h-3 w-3" />
        <Check v-else class="h-3 w-3" />
        {{ statusLabel }}
      </span>

      <ChevronDown v-if="expanded" class="h-3.5 w-3.5 shrink-0 text-neutral-300" />
      <ChevronRight v-else-if="hasDetail" class="h-3.5 w-3.5 shrink-0 text-neutral-300" />
    </button>

    <div
      v-if="part.artworks?.length"
      class="mb-1 mt-1 grid gap-1.5 px-1.5"
      :class="part.artworks.length === 1 ? 'mx-auto max-w-[420px] grid-cols-1' : 'grid-cols-2'"
      aria-label="生成图片"
    >
      <button
        v-for="art in part.artworks"
        :key="art.id"
        class="group relative aspect-square overflow-hidden rounded-lg border border-line bg-surface-panel"
        :aria-label="`查看生成图片 ${art.id}`"
        :title="`查看生成图片 ${art.id}`"
        @click.stop="previewId = art.id"
      >
        <LocalPicture :id="art.id" thumbnail class="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]" :alt="artworkAlt" />
        <span class="absolute bottom-1.5 right-1.5 grid size-7 place-items-center rounded-md bg-neutral-900/75 text-white opacity-0 transition-opacity group-hover:opacity-100">
          <Maximize2 class="size-3.5" />
        </span>
      </button>
    </div>

    <div v-if="expanded && hasDetail" class="mt-1 px-1.5 pb-1">
      <p v-if="part.artworks?.length" class="mb-1 flex items-center gap-1 text-micro font-medium text-neutral-500">
        <ImageIcon class="size-3" />{{ part.artworks.length }} 张本地作品
      </p>
      <template v-if="part.input">
        <p class="text-micro font-medium text-neutral-500">参数</p>
        <pre
          class="mt-0.5 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-surface-panel px-2 py-1.5 font-mono text-caption leading-5 text-neutral-700"
        >{{ part.input }}</pre>
      </template>

      <template v-if="part.result">
        <p class="mt-2 text-micro font-medium text-neutral-500">输出</p>
        <pre
          class="mt-0.5 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-surface-panel px-2 py-1.5 font-mono text-caption leading-5 text-neutral-700"
        >{{ part.result }}</pre>
      </template>
    </div>
    </div>

    <Teleport to="body">
      <div
        v-if="previewId"
        class="fixed inset-0 z-[100] grid bg-black/75 p-6 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        aria-label="生成图片预览"
        @click.self="previewId = ''"
        @keydown.esc="previewId = ''"
      >
        <button class="absolute right-5 top-5 z-10 grid size-10 place-items-center rounded-lg bg-white/12 text-white hover:bg-white/20" title="关闭预览" aria-label="关闭预览" @click="previewId = ''">
          <X class="size-5" />
        </button>
        <LocalPicture :id="previewId" class="m-auto max-h-full max-w-full object-contain" :alt="artworkAlt" />
      </div>
    </Teleport>
  </div>
</template>
