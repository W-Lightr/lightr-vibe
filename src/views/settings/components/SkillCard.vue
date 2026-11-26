<script setup lang="ts">
// 技能卡片：状态点 + 名称 + 单行描述 + 底部「目录 / 时间 / 已分配引擎」。
// 打开目录、同步链接、更多（编辑/删除）收进右上角悬浮工具条，hover 或键盘聚焦时显示。
// 已分配引擎图标可点击取消分配；未分配引擎不出现在卡片上，新增分配走右侧 + 选择器。
// 卡片点击打开编辑；内部按钮一律阻止冒泡（不触发编辑）。
import { computed } from 'vue'
import { NDropdown, NPopover } from 'naive-ui'
import type { DropdownOption } from 'naive-ui'
import { Folder, FolderOpen, LoaderCircle, MoreHorizontal, Plus, RefreshCw } from 'lucide-vue-next'
import type { SkillEngineView, SkillView } from '../../../types/skills'
import type { EngineWire } from '../../../types/engine'
import { ENGINE_LABELS } from '../../../types/engine'
import { engineIcon } from '../../../utils/engineIcons'
import AgentAssignPicker from './AgentAssignPicker.vue'
import AssetSyncBadge from './AssetSyncBadge.vue'

interface EngineRow {
  engine: EngineWire
  label: string
  conflict: boolean
}

const props = defineProps<{
  skill: SkillView
  engines: SkillEngineView[]
  /** 同步/分配进行中：禁用交互并显示 spinner */
  busy: boolean
}>()

const emit = defineEmits<{
  edit: []
  remove: []
  'open-dir': []
  sync: []
  assign: [agents: EngineWire[]]
}>()

/** 引擎目标表为空时的回退（顺序与 Rust `engine_targets()` 一致） */
const FALLBACK_ENGINES: { engine: EngineWire; label: string }[] = [
  { engine: 'lightr_agent', label: ENGINE_LABELS.lightr_agent },
  { engine: 'claude_code', label: ENGINE_LABELS.claude_code },
  { engine: 'open_code', label: ENGINE_LABELS.open_code },
  { engine: 'codex', label: ENGINE_LABELS.codex },
]

/** 只保留已分配的引擎（顺序沿用引擎目标表）；未分配引擎不再渲染灰化图标 */
const assignedRows = computed<EngineRow[]>(() => {
  const source: { engine: EngineWire; label: string }[] =
    props.engines.length > 0 ? props.engines : FALLBACK_ENGINES
  return source
    .filter((item) => props.skill.agents.includes(item.engine))
    .map((item) => ({
      engine: item.engine,
      label: item.label || ENGINE_LABELS[item.engine] || item.engine,
      conflict: props.skill.links.some(
        (link) => link.engine === item.engine && link.state === 'conflict',
      ),
    }))
})

/** 悬浮工具条放高频动作，更多菜单只留编辑/删除，避免重复 */
const actionOptions: DropdownOption[] = [
  { label: '编辑', key: 'edit' },
  { type: 'divider', key: 'divider' },
  { label: '删除', key: 'delete' },
]

function onAction(key: string | number) {
  switch (String(key)) {
    case 'edit':
      emit('edit')
      break
    case 'delete':
      emit('remove')
      break
    default:
      break
  }
}

/**
 * 标题前状态点：启用为绿色 + 泛光（参考 Codex 卡片），停用为中性灰；
 * 失效 / 冲突仍用中性明暗 + 徽章文字表达，不额外引入彩色。
 */
function dotClass(): string {
  if (props.skill.state === 'missing') return 'bg-neutral-400'
  if (props.skill.state === 'conflict') return 'bg-neutral-900'
  return props.skill.enabled
    ? 'bg-green-500 shadow-[0_0_0_3px_rgba(34,197,94,0.16),0_0_6px_rgba(34,197,94,0.55)]'
    : 'bg-neutral-300'
}

/** 紧凑相对时间：刚刚 / N分钟前 / N小时前 / N天前 / N年前 */
function formatMtime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts)
  const min = Math.floor(diff / 60_000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min}分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour}小时前`
  const day = Math.floor(hour / 24)
  if (day < 365) return `${day}天前`
  return `${Math.floor(day / 365)}年前`
}

function onAssign(agents: EngineWire[]) {
  emit('assign', agents)
}

/** 点击已分配引擎图标 = 从全量分配中移除该引擎 */
function unassign(engine: EngineWire) {
  if (props.busy) return
  emit(
    'assign',
    props.skill.agents.filter((item) => item !== engine),
  )
}

/** 已分配图标的提示：说明点击语义，冲突时追加标记 */
function engineTitle(row: EngineRow): string {
  return `${row.label}：点击取消分配${row.conflict ? '（冲突）' : ''}`
}
</script>

<template>
  <div
    class="group flex cursor-pointer flex-col rounded-md border border-neutral-200 bg-white p-3 transition-colors hover:bg-neutral-50"
    @click="emit('edit')"
  >
    <!-- 头部：状态点 + 名称 + 悬浮工具条（打开目录 / 同步 / 更多） -->
    <div class="flex items-start gap-2">
      <span class="mt-1 h-1.5 w-1.5 shrink-0 rounded-full" :class="dotClass()" />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5">
          <span class="min-w-0 truncate text-[13px] font-medium text-neutral-800">
            {{ props.skill.name }}
          </span>
          <AssetSyncBadge v-if="props.skill.state !== 'ok'" :state="props.skill.state" />
        </div>
        <p
          class="mt-1 truncate text-[12px] leading-4 text-neutral-500"
          :title="props.skill.description || '暂无描述'"
        >
          {{ props.skill.description || '暂无描述' }}
        </p>
      </div>

      <div
        class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity pointer-events-none group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
      >
        <button
          type="button"
          class="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/70 hover:text-neutral-900"
          title="打开技能目录"
          aria-label="打开技能目录"
          @click.stop="emit('open-dir')"
        >
          <FolderOpen class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          class="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/70 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="props.busy"
          title="同步链接"
          aria-label="同步链接"
          @click.stop="emit('sync')"
        >
          <RefreshCw class="h-3.5 w-3.5" />
        </button>

        <NDropdown
          trigger="click"
          placement="bottom-end"
          :options="actionOptions"
          :disabled="props.busy"
          @select="onAction"
        >
          <button
            type="button"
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

    <!-- 底部：目录 + 相对时间 ｜ 已分配引擎图标（点击取消分配） + 新增分配入口 -->
    <div
      class="mt-2 flex items-center gap-1.5 border-t border-neutral-100 pt-1.5 text-[11px] text-neutral-400"
    >
      <Folder class="h-3 w-3 shrink-0" />
      <span class="min-w-0 truncate font-mono">{{ props.skill.dir }}</span>
      <span class="shrink-0">·</span>
      <span class="shrink-0">{{ formatMtime(props.skill.mtimeMs) }}</span>
      <span class="flex-1" />

      <template v-if="assignedRows.length > 0">
        <button
          v-for="row in assignedRows"
          :key="row.engine"
          type="button"
          class="flex h-5 w-5 cursor-pointer items-center justify-center rounded-sm text-neutral-700 transition-colors hover:bg-neutral-200/70 disabled:cursor-not-allowed disabled:opacity-40 [&>svg]:h-4 [&>svg]:w-4"
          :class="row.conflict ? 'ring-1 ring-neutral-900' : ''"
          :disabled="props.busy"
          :title="engineTitle(row)"
          @click.stop="unassign(row.engine)"
          v-html="engineIcon(row.engine)"
        />
      </template>
      <span v-else class="shrink-0 text-[11px] text-neutral-400">未分配</span>

      <LoaderCircle v-if="props.busy" class="h-3 w-3 shrink-0 animate-spin text-neutral-500" />

      <NPopover trigger="click" placement="bottom-end" :show-arrow="false" raw>
        <template #trigger>
          <button
            type="button"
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
            :model-value="props.skill.agents"
            :engines="props.engines"
            :disabled="props.busy"
            @update:model-value="onAssign"
          />
          <p class="mt-2 text-[10px] leading-4 text-neutral-400">
            勾选后立即创建目录链接；新建或重连会话后生效。
          </p>
        </div>
      </NPopover>
    </div>
  </div>
</template>
