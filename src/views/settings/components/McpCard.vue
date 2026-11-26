<script setup lang="ts">
// MCP 卡片：状态点 + 名称 + 命令行/地址 + 传输类型 + 已分配引擎图标；
// 复制 JSON / 启停 / 更多 收进右上角悬浮工具条，hover 或键盘聚焦时显示。
// 已分配引擎图标可点击取消分配；未分配引擎不出现在卡片上，新增分配走右侧 + 选择器。
// 卡片点击打开编辑；内部按钮一律阻止冒泡（不触发编辑）。
import { computed, type Component } from 'vue'
import { NDropdown, NPopover } from 'naive-ui'
import type { DropdownOption } from 'naive-ui'
import {
  Globe,
  LoaderCircle,
  MoreHorizontal,
  Plus,
  Power,
  Radio,
  SquareTerminal,
} from 'lucide-vue-next'
import type { EngineWire } from '../../../types/engine'
import { ENGINE_LABELS } from '../../../types/engine'
import type { McpServerView, McpTransport } from '../../../types/mcp'
import { engineIcon } from '../../../utils/engineIcons'
import AgentAssignPicker from './AgentAssignPicker.vue'

const props = defineProps<{
  server: McpServerView
  /** 启停/复制/分配进行中：禁用交互并显示 spinner */
  busy: boolean
}>()

const emit = defineEmits<{
  edit: []
  copy: []
  'copy-json': []
  toggle: []
  remove: []
  assign: [agents: EngineWire[]]
}>()

/** 引擎图标顺序与 Rust `engine_targets()` 一致 */
const ENGINE_ORDER: EngineWire[] = ['lightr_agent', 'claude_code', 'open_code', 'codex']

/** 只保留已分配的引擎（顺序沿用固定引擎顺序）；未分配引擎不渲染灰化图标 */
const assignedRows = computed(() =>
  ENGINE_ORDER.filter((engine) => props.server.agents.includes(engine)).map((engine) => ({
    engine,
    label: ENGINE_LABELS[engine],
  })),
)

/** 点击已分配引擎图标 = 从全量分配中移除该引擎 */
function unassign(engine: EngineWire) {
  if (props.busy) return
  emit(
    'assign',
    props.server.agents.filter((item) => item !== engine),
  )
}

function engineTitle(row: { label: string }): string {
  return `${row.label}：点击取消分配`
}

/**
 * 传输类型：底部展示「图标 + 类型名」，黑白基调下不用颜色区分。
 * 注册表允许手工编辑，`type` 可能是未知值（Rust 侧为 String）；兜底原样展示，
 * 避免卡片渲染拿到 undefined 而整页报错。
 */
function transportMeta(transport: McpTransport): { label: string; icon: Component } {
  switch (transport) {
    case 'stdio':
      return { label: 'stdio', icon: SquareTerminal }
    case 'http':
      return { label: 'http', icon: Globe }
    case 'sse':
      return { label: 'sse', icon: Radio }
    default:
      return { label: String(transport) || '未知', icon: Globe }
  }
}

/** 描述行：stdio 展示命令行，http / sse 展示地址；凭据值不展示。 */
const summary = computed(() => {
  const server = props.server
  if (server.type === 'stdio') {
    const args = server.args.length > 0 ? ` ${server.args.join(' ')}` : ''
    return `${server.command ?? ''}${args}`.trim() || '未配置启动命令'
  }
  return server.url ?? '未配置服务地址'
})

/** 传输类型图标 / 文案：模板里底部栏使用 */
const transport = computed(() => transportMeta(props.server.type))

/** 标题前状态点：启用为绿色 + 泛光，停用为中性灰 */
const dotClass = computed(() =>
  props.server.enabled
    ? 'bg-green-500 shadow-[0_0_0_3px_rgba(34,197,94,0.16),0_0_6px_rgba(34,197,94,0.55)]'
    : 'bg-neutral-300',
)

/** 复制 / 启停 / 复制 JSON 放在悬浮工具条，更多菜单留编辑/复制/删除 */
const actionOptions: DropdownOption[] = [
  { label: '编辑', key: 'edit' },
  { label: '复制 MCP', key: 'copy' },
  { type: 'divider', key: 'divider' },
  { label: '删除', key: 'delete' },
]

function onAction(key: string | number) {
  switch (String(key)) {
    case 'edit':
      emit('edit')
      break
    case 'copy':
      emit('copy')
      break
    case 'delete':
      emit('remove')
      break
    default:
      break
  }
}

function onAssign(agents: EngineWire[]) {
  emit('assign', agents)
}
</script>

<template>
  <div
    class="group flex cursor-pointer flex-col rounded-md border border-neutral-200 bg-white p-2.5 transition-colors hover:bg-neutral-50"
    @click="emit('edit')"
  >
    <!-- 头部：状态点 + 名称 + 悬浮工具条（复制 JSON / 启停 / 更多） -->
    <div class="flex items-start gap-2">
      <span
        class="mt-1 h-1.5 w-1.5 shrink-0 rounded-full"
        :class="dotClass"
        :title="props.server.enabled ? '已启用' : '已停用'"
      />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5">
          <span class="min-w-0 truncate text-[13px] font-medium text-neutral-800">
            {{ props.server.name }}
          </span>
          <span
            v-if="!props.server.enabled"
            class="shrink-0 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[10px] text-neutral-400"
          >
            已停用
          </span>
        </div>
        <!-- 单行摘要：窄卡靠截断保持固定高度，全文放 title -->
        <p class="mt-1 truncate font-mono text-[11px] leading-4 text-neutral-500" :title="summary">
          {{ summary }}
        </p>
      </div>

      <div
        class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity pointer-events-none group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
      >
        <button
          type="button"
          class="flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-md px-1.5 font-mono text-[10px] font-semibold text-neutral-400 transition-colors hover:bg-neutral-200/70 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="props.busy"
          title="复制 JSON 配置"
          aria-label="复制 JSON 配置"
          @click.stop="emit('copy-json')"
        >
          JSON
        </button>
        <button
          type="button"
          class="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/70 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="props.busy"
          :title="props.server.enabled ? '停用' : '启用'"
          :aria-label="props.server.enabled ? '停用 MCP' : '启用 MCP'"
          @click.stop="emit('toggle')"
        >
          <Power class="h-3.5 w-3.5" />
        </button>

        <NDropdown
          trigger="click"
          placement="bottom-end"
          :options="actionOptions"
          :disabled="props.busy"
          @select="onAction"
        >
          <button
            class="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/70 hover:text-neutral-900"
            :disabled="props.busy"
            title="更多操作"
            aria-label="更多操作"
            @click.stop
          >
            <MoreHorizontal class="h-3.5 w-3.5" />
          </button>
        </NDropdown>
      </div>
    </div>

    <!-- 底部：传输类型 ｜ 已分配引擎图标（点击取消分配） + 新增分配入口 -->
    <div
      class="mt-2 flex items-center gap-1.5 border-t border-neutral-100 pt-1.5 text-[11px] text-neutral-400"
    >
      <component :is="transport.icon" class="h-3 w-3 shrink-0" />
      <span class="shrink-0 font-mono">{{ transport.label }}</span>
      <span class="flex-1" />

      <template v-if="assignedRows.length > 0">
        <button
          v-for="row in assignedRows"
          :key="row.engine"
          type="button"
          class="flex h-5 w-5 cursor-pointer items-center justify-center rounded-sm text-neutral-700 transition-colors hover:bg-neutral-200/70 disabled:cursor-not-allowed disabled:opacity-40 [&>svg]:h-4 [&>svg]:w-4"
          :disabled="props.busy"
          :title="engineTitle(row)"
          @click.stop="unassign(row.engine)"
          v-html="engineIcon(row.engine)"
        />
      </template>
      <span v-else class="shrink-0 text-[10px] text-neutral-400">未分配</span>

      <LoaderCircle v-if="props.busy" class="h-3 w-3 shrink-0 animate-spin text-neutral-500" />

      <NPopover trigger="click" placement="bottom-end" :show-arrow="false" raw>
        <template #trigger>
          <button
            class="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-500 transition-colors hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="props.busy"
            title="分配 Agent"
            @click.stop
          >
            <Plus class="h-3.5 w-3.5" />
          </button>
        </template>
        <div class="w-64 rounded-md border border-neutral-200 bg-white p-2" @click.stop>
          <div class="mb-1.5 text-[11px] font-medium text-neutral-500">分配给 Agent</div>
          <AgentAssignPicker
            :model-value="props.server.agents"
            :disabled="props.busy"
            @update:model-value="onAssign"
          />
          <p class="mt-2 text-[10px] leading-4 text-neutral-400">
            勾选后立即保存分配；新建或重连会话后生效。
          </p>
        </div>
      </NPopover>
    </div>
  </div>
</template>
