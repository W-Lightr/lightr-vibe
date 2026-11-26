<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { NConfigProvider, NDialogProvider, NMessageProvider } from 'naive-ui'
import type { GlobalThemeOverrides } from 'naive-ui'
import { getAppWindow } from './utils/window'

/**
 * Codex 风格：黑白灰。
 *
 * naive-ui 的对话框与消息提示默认按语义上色（warning 橙、success 绿、info 蓝），
 * 与整体的黑白基调冲突。这里只改「提示 / 确认」这一层：
 * - 确认按钮（warning）统一为黑底白字；
 * - 对话框与消息图标统一深灰，消息底色统一白色，避免彩色块。
 * 业务表单里的主色控件不受影响。
 */
const themeOverrides: GlobalThemeOverrides = {
  Button: {
    colorWarning: '#171717',
    colorHoverWarning: '#262626',
    colorPressedWarning: '#0a0a0a',
    colorFocusWarning: '#171717',
    borderWarning: '1px solid #171717',
    borderHoverWarning: '1px solid #262626',
    borderPressedWarning: '1px solid #0a0a0a',
    borderFocusWarning: '1px solid #171717',
    textColorWarning: '#ffffff',
    textColorHoverWarning: '#ffffff',
    textColorPressedWarning: '#ffffff',
    textColorFocusWarning: '#ffffff',
  },
  Dialog: {
    iconColor: '#171717',
    iconColorInfo: '#171717',
    iconColorSuccess: '#171717',
    iconColorWarning: '#171717',
    iconColorError: '#171717',
  },
  Message: {
    colorInfo: '#ffffff',
    colorSuccess: '#ffffff',
    colorWarning: '#ffffff',
    colorError: '#ffffff',
    colorLoading: '#ffffff',
    textColorInfo: '#171717',
    textColorSuccess: '#171717',
    textColorWarning: '#171717',
    textColorError: '#171717',
    textColorLoading: '#171717',
    iconColorInfo: '#171717',
    iconColorSuccess: '#171717',
    iconColorWarning: '#171717',
    iconColorError: '#171717',
    iconColorLoading: '#171717',
  },
}

// ---- 无边框窗口：全局拖拽 / 双击最大化 ----
// 拖拽区域由 [data-drag-region] 标记；交互控件与 [data-no-drag] 区域排除在外
// 浏览器 dev 环境 appWindow 为 null：拖拽逻辑自动停用（AC7）
const appWindow = getAppWindow()

const INTERACTIVE = 'button, a, input, textarea, select, [data-no-drag]'

function dragTarget(e: MouseEvent): HTMLElement | null {
  if (e.button !== 0) return null
  const target = e.target as HTMLElement
  if (target.closest(INTERACTIVE)) return null
  return target.closest('[data-drag-region]')
}

function onMouseDown(e: MouseEvent) {
  if (!appWindow || !dragTarget(e)) return
  // 双击拖拽区放大/还原：必须在 mousedown 里判断 click 次数。
  // 原生 startDragging() 会进入系统拖拽循环，后续 dblclick 事件不会到达。
  if (e.detail === 2) {
    void appWindow.toggleMaximize()
    return
  }
  void appWindow.startDragging()
}

onMounted(() => {
  window.addEventListener('mousedown', onMouseDown)
})
onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onMouseDown)
})
</script>

<template>
  <NConfigProvider class="h-full" :theme-overrides="themeOverrides">
    <NMessageProvider>
      <NDialogProvider>
        <div class="h-screen overflow-hidden bg-white text-neutral-800">
          <RouterView />
        </div>
      </NDialogProvider>
    </NMessageProvider>
  </NConfigProvider>
</template>
