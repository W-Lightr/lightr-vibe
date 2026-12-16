<script setup lang="ts">
// 浏览器原生表面的宿主：占位元素只负责测量，页面由 Rust 持有的子 webview 绘制。
// 位置/尺寸变化经 rAF 合并后推给 browser_set_bounds；不可见时隐藏表面，
// 避免原生视图遮挡应用 UI 或抢走键盘焦点（design §9.3 / §9.4）。
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { Globe } from 'lucide-vue-next'
import type { Bounds } from '../../../../types/browser'
import { useBrowserStore } from '../../../../stores/browser'
import { useWorkspaceStore } from '../../../../stores/workspace'
import { browserService } from '../../../../services/browserService'
import { isTauri } from '../../../../utils/isTauri'

const store = useBrowserStore()
const workspace = useWorkspaceStore()

/** 浏览器 dev 没有原生表面：渲染 mock 提示框，且完全不调用 service。 */
const native = isTauri()

const slot = ref<HTMLElement | null>(null)
let frame = 0
let last: Bounds | null = null
let observer: ResizeObserver | null = null
let colEl: HTMLElement | null = null
/** 当前已被设为可见的标签，用于切换/卸载时精确隐藏。 */
let shownTabId: string | null = null
let disposed = false
let inactive = false
onDeactivated(() => {
  inactive = true
  hideShown()
  last = null
})
onActivated(() => {
  inactive = false
  schedule()
})

const displayUrl = computed(() => store.activeTab?.url ?? 'about:blank')
const displayTitle = computed(() => {
  const text = store.activeTab?.title?.trim()
  if (text) return text
  return displayUrl.value === 'about:blank' ? '空白页' : displayUrl.value
})

function sameBounds(a: Bounds, b: Bounds): boolean {
  const threshold = 0.5
  return (
    Math.abs(a.x - b.x) < threshold &&
    Math.abs(a.y - b.y) < threshold &&
    Math.abs(a.width - b.width) < threshold &&
    Math.abs(a.height - b.height) < threshold
  )
}

/** 隐藏当前可见表面；幂等，切换竞态下可安全重复调用。 */
function hideShown(): void {
  const tabId = shownTabId
  shownTabId = null
  if (!tabId) return
  void browserService.setVisible(tabId, false).catch(() => {})
}

/** 一次 show 是否仍然有效（未切标签、未折叠、未挂起、未卸载）。 */
function stillValid(target: string): boolean {
  return (
    !disposed && !inactive &&
    !store.surfaceSuspended &&
    store.activeTabId === target &&
    workspace.inspectorVisible &&
    !!slot.value
  )
}

function schedule(): void {
  if (!native) return
  if (frame) return
  frame = requestAnimationFrame(sync)
}

function sync(): void {
  frame = 0
  const el = slot.value
  const tabId = store.activeTabId
  if (inactive || !el || !tabId || !workspace.inspectorVisible || store.surfaceSuspended) {
    hideShown()
    return
  }
  const rect = el.getBoundingClientRect()
  // 占位宽/高不足 1px（折叠、隐藏页签）时只隐藏，不推 bounds。
  if (rect.width < 1 || rect.height < 1) {
    hideShown()
    return
  }
  const next: Bounds = { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
  if (last && sameBounds(last, next) && shownTabId === tabId) return
  last = next

  const target = tabId
  void (async () => {
    if (shownTabId !== target) {
      shownTabId = target
      await browserService.setVisible(target, true)
    }
    // Rust 只在标签可见时应用 bounds（browser_set_bounds），所以顺序必须是
    // visible → bounds；反过来首次显示会停在 1×1。
    if (!stillValid(target)) {
      if (shownTabId === target) shownTabId = null
      void browserService.setVisible(target, false).catch(() => {})
      return
    }
    await browserService.setBounds(target, next, null)
  })().catch((err) => {
    // 失败后清掉缓存，下一次布局变化会重试。
    last = null
    store.reportError(err)
  })
}

/** 右栏 220ms 宽度过渡结束：重新测量，纠正过渡期间的滞后。 */
function onTransitionEnd(): void {
  last = null
  schedule()
}

onMounted(() => {
  if (!native) return
  observer = new ResizeObserver(() => schedule())
  if (slot.value) observer.observe(slot.value)
  // `.col` 是工作区里带动画的列容器；过渡结束需要再量一次。
  colEl = slot.value?.closest('.col') ?? null
  colEl?.addEventListener('transitionend', onTransitionEnd)
  window.addEventListener('resize', schedule)
  schedule()
})

// 切标签：先在宿主侧隐藏旧表面，再按新标签的占位重新测量。
watch(
  () => store.activeTabId,
  () => {
    if (!native) return
    hideShown()
    last = null
    schedule()
  },
)

// 宽度、侧栏、折叠都只改变几何而不改变占位尺寸 / 触发 window.resize，
// 必须显式调度（左栏开关会平移右栏的 x 坐标）。
watch(() => workspace.rightWidth, schedule)
watch(() => workspace.leftWidth, schedule)
watch(() => workspace.sidebarVisible, schedule)
// 确认卡 / 工具栏弹层出现或消失：立即隐藏原生表面，关闭后重新测量并恢复。
watch(
  () => store.surfaceSuspended,
  (suspended) => {
    if (!native) return
    if (suspended) hideShown()
    last = null
    schedule()
  },
)
watch(
  () => workspace.inspectorVisible,
  (visible) => {
    if (!native) return
    if (!visible) {
      hideShown()
      last = null
    } else {
      schedule()
    }
  },
)

onBeforeUnmount(() => {
  disposed = true
  if (frame) {
    cancelAnimationFrame(frame)
    frame = 0
  }
  observer?.disconnect()
  observer = null
  colEl?.removeEventListener('transitionend', onTransitionEnd)
  colEl = null
  window.removeEventListener('resize', schedule)
  if (native) hideShown()
})
</script>

<template>
  <!-- 浏览器模式：没有原生表面，只显示当前标签信息 -->
  <div v-if="!native" class="flex h-full items-center justify-center bg-surface-panel px-6 text-center">
    <div class="max-w-sm">
      <Globe class="mx-auto mb-2 h-6 w-6 text-neutral-300" />
      <p class="text-body-sm font-medium text-neutral-700">浏览器模式：原生表面不可用</p>
      <p class="mt-1 truncate text-caption text-neutral-500">{{ displayTitle }}</p>
      <p class="mt-0.5 truncate text-caption text-neutral-500">{{ displayUrl }}</p>
    </div>
  </div>
  <!-- 原生表面占位：本身不渲染页面，只提供测量矩形 -->
  <div v-else ref="slot" class="h-full w-full" />
</template>
