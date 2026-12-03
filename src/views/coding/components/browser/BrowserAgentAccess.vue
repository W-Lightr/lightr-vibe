<script setup lang="ts">
// 标签工具栏右端的「共享给 Agent」菜单（R7）。
// 触发按钮显示当前级别徽标；下拉第一块是当前标签的读取活动，其后是三个授权级别。
// 边界：未共享时不渲染 title/url；组件不 invoke、不 listen，全部经 store。
import { computed, h, onBeforeUnmount, ref, watch } from 'vue'
import type { VNodeChild } from 'vue'
import { NDropdown, NTooltip, useMessage } from 'naive-ui'
import type {
  DropdownDividerOption,
  DropdownOption,
  DropdownRenderOption,
} from 'naive-ui'
import { Check, Share2 } from 'lucide-vue-next'
import { browserErrorMessage } from '../../../../types/browser'
import type { BrowserActivity, BrowserTabState, GrantLevel } from '../../../../types/browser'
import { useBrowserStore } from '../../../../stores/browser'

const props = defineProps<{ tab: BrowserTabState }>()

const store = useBrowserStore()
const message = useMessage()

/** 与 store 的保留上限一致；本组件只做展示切片。 */
const ACTIVITY_LIMIT = 50
const COLLAPSED_COUNT = 5

const saving = ref(false)
const expanded = ref(false)

/**
 * 菜单开合由 store 持有：打开期间必须挂起原生表面，否则下拉会被页面子
 * webview（独立 HWND）盖住，选项点不到。见 store 的 `surfaceSuspended`。
 */
const menuOpen = computed<boolean>({
  get: () => store.shareMenuOpen,
  set: (open) => store.setShareMenuOpen(open),
})

/** 切换标签时回到折叠态，避免上一个标签的展开状态影响新标签。 */
watch(
  () => props.tab.id,
  () => {
    expanded.value = false
    menuOpen.value = false
  },
)

const ACTION_LABELS: Record<BrowserActivity['action'], string> = {
  read: '读取快照',
  console: '读取控制台',
  capture: '截图',
  open_tab: '打开标签',
  navigate: '导航',
  close_tab: '关闭标签',
  click: '点击',
  hover: '悬停',
  type: '输入',
  press_key: '按键',
  select_option: '选择',
  eval: '执行脚本',
}

/** 未知 action（后续阶段新增）原样显示，避免渲染 undefined。 */
function actionLabel(action: string): string {
  return Object.prototype.hasOwnProperty.call(ACTION_LABELS, action)
    ? ACTION_LABELS[action as BrowserActivity['action']]
    : action
}

const OUTCOME_LABELS: Record<BrowserActivity['outcome'], string> = {
  done: '完成',
  refused: '被拒绝',
  failed: '失败',
}

const LEVEL_LABELS: Record<GrantLevel, string> = {
  none: '未共享',
  read: '可读',
  control: '允许操作',
}

const LEVEL_OPTIONS: { level: GrantLevel; label: string }[] = [
  { level: 'none', label: '不共享' },
  { level: 'read', label: '可读' },
  { level: 'control', label: '允许操作' },
]

const currentLevel = computed<GrantLevel>(() => props.tab.agentGrant?.level ?? 'none')

/** origin 必须是 http(s)；`new URL` 解析失败按不可共享处理。 */
const originShareable = computed(() => {
  const origin = props.tab.origin
  if (!origin) return false
  try {
    return /^https?:$/.test(new URL(origin).protocol)
  } catch {
    return false
  }
})

const unshareable = computed(
  () => props.tab.loading || !props.tab.origin || !originShareable.value,
)

// 页面进入加载 / origin 失效时无法继续授权，菜单必须跟着收起，否则表面会一直
// 处于挂起状态。
watch(unshareable, (blocked) => {
  if (blocked) menuOpen.value = false
})

onBeforeUnmount(() => {
  // 组件被卸载（面板关闭、标签移除）时不能让表面停在挂起态。
  store.setShareMenuOpen(false)
})

/** 只允许在可共享时打开；禁用态下 NDropdown 仍可能冒泡 show 事件。 */
function onMenuShow(open: boolean): void {
  menuOpen.value = open && !unshareable.value
}

const triggerClass = computed(() => {
  const base =
    'flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-caption transition-colors'
  if (unshareable.value || saving.value) {
    // pointer-events-none 让禁用按钮不吞掉 hover，外层 NTooltip 才能显示说明。
    return `${base} pointer-events-none cursor-not-allowed text-neutral-500`
  }
  return `${base} cursor-pointer text-neutral-700 hover:bg-surface-hover`
})

const badgeClass = computed(() => {
  switch (currentLevel.value) {
    case 'read':
      return 'bg-blue-50 text-blue-600'
    case 'control':
      return 'bg-blue-100 text-blue-700'
    default:
      return 'bg-neutral-100 text-neutral-500'
  }
})

/** 相对时间：<60s 刚刚，<60min N 分钟前，<24h N 小时前，否则「M月D日 HH:mm」。 */
function relativeTime(at: number): string {
  const diff = Date.now() - at
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  const date = new Date(at)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hh}:${mm}`
}

/** 阻止下拉菜单把 render 区内的点击当成「选中并关闭」。 */
function stopEvent(event: MouseEvent): void {
  event.stopPropagation()
}

function renderActivity(): VNodeChild {
  const all = store.activityFor(props.tab.id)
  const visible = expanded.value ? all.slice(0, ACTIVITY_LIMIT) : all.slice(0, COLLAPSED_COUNT)

  const rows: VNodeChild[] = visible.map((item) =>
    h(
      'div',
      {
        class:
          'flex items-center justify-between gap-3 rounded px-1 py-0.5 text-caption leading-5 hover:bg-surface-panel',
        onClick: stopEvent,
      },
      [
        h(
          'span',
          { class: 'min-w-0 truncate text-neutral-700' },
          `${actionLabel(item.action)} · ${OUTCOME_LABELS[item.outcome]}`,
        ),
        h('span', { class: 'shrink-0 text-neutral-500' }, relativeTime(item.at)),
      ],
    ),
  )

  const body: VNodeChild =
    rows.length > 0
      ? h('div', { class: 'py-0.5' }, rows)
      : h('p', { class: 'px-1 py-1 text-caption text-neutral-500' }, 'Agent 尚未访问此标签')

  const toggle: VNodeChild =
    all.length > COLLAPSED_COUNT
      ? h(
          'button',
          {
            type: 'button',
            class:
              'mt-1 w-full cursor-pointer rounded px-1 py-0.5 text-left text-caption text-blue-600 hover:bg-surface-panel',
            onClick: (event: MouseEvent) => {
              event.stopPropagation()
              expanded.value = !expanded.value
            },
          },
          expanded.value ? '收起' : `展开全部（最多 ${ACTIVITY_LIMIT} 条）`,
        )
      : null

  return h(
    'div',
    { class: 'w-64 px-2 py-1.5', onClick: stopEvent },
    [
      h('p', { class: 'px-1 pb-1 text-caption font-medium text-neutral-500' }, 'Agent 活动'),
      body,
      toggle,
    ],
  )
}

const options = computed<
  (DropdownOption | DropdownDividerOption | DropdownRenderOption)[]
>(() => {
  const levelOptions = LEVEL_OPTIONS.map((item) =>
    currentLevel.value === item.level
      ? {
          key: item.level,
          label: item.label,
          icon: () => h(Check, { class: 'h-3.5 w-3.5 text-blue-600' }),
        }
      : { key: item.level, label: item.label },
  )
  return [
    { type: 'render', key: 'activity', render: renderActivity },
    { type: 'divider', key: 'divider' },
    ...levelOptions,
  ]
})

async function onSelect(key: string | number): Promise<void> {
  if (key !== 'none' && key !== 'read' && key !== 'control') return
  if (saving.value || unshareable.value) return
  saving.value = true
  try {
    await store.setAgentGrant(props.tab.id, key)
    message.success(
      key === 'none' ? '已取消共享' : `已共享为「${LEVEL_LABELS[key]}」`,
    )
  } catch (err) {
    message.error(browserErrorMessage(err))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <NTooltip :disabled="!unshareable" placement="bottom-end">
    <template #trigger>
      <span class="inline-flex shrink-0">
        <NDropdown
          trigger="click"
          placement="bottom-end"
          :options="options"
          :show="menuOpen"
          :disabled="unshareable || saving"
          @update:show="onMenuShow"
          @select="onSelect"
        >
          <button type="button" :class="triggerClass" :disabled="unshareable || saving">
            <Share2 class="h-3.5 w-3.5 shrink-0" />
            <span class="shrink-0">共享给 Agent</span>
            <span class="shrink-0 rounded-full px-1.5 py-px text-micro" :class="badgeClass">
              {{ LEVEL_LABELS[currentLevel] }}
            </span>
          </button>
        </NDropdown>
      </span>
    </template>
    当前页面不可共享
  </NTooltip>
</template>
