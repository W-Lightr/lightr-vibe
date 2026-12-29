<script setup lang="ts">
import { onBeforeUnmount, onMounted, provide, shallowRef } from 'vue'
import { useAppearance } from './composables/useAppearance'
import { darkTheme, NConfigProvider, NDialogProvider, NMessageProvider } from 'naive-ui'
import type { GlobalThemeOverrides } from 'naive-ui'
import { getAppWindow } from './utils/window'
import { useWorkbenchWindowEvents } from './utils/workbenchWindow'
import { listenForRestart } from './services/updateService'
import { canRestart } from './composables/useRestartGuard'
import { useWorkspaceStore } from './stores/workspace'
import UpdatePanel from './components/UpdatePanel.vue'
import CloseMainDialog from './components/CloseMainDialog.vue'
import { updatePanelKey } from './components/updatePanelKey'

const updatePanel = shallowRef<InstanceType<typeof UpdatePanel> | null>(null)
provide(updatePanelKey, updatePanel)

useWorkbenchWindowEvents()

/**
 * Codex 风格：黑白灰。
 *
 * 全局主色统一为 neutral-900（黑），焦点环、输入框焦点与文本选区也走中性灰，
 * 避免蓝色主按钮与彩色焦点；语义状态（成功/警告/错误）仍保留颜色。
 */
const FONT_SANS =
  '"Inter Variable", "Noto Sans SC Variable", "Segoe UI Variable Text", ' +
  '"Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC", ' +
  '"Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", ' +
  '"Noto Sans SC", system-ui, sans-serif'

const FONT_MONO =
  '"JetBrains Mono Variable", "Cascadia Code", "Cascadia Mono", ui-monospace, ' +
  'SFMono-Regular, Menlo, Consolas, monospace'

const { isDark } = useAppearance()
const darkOverrides: GlobalThemeOverrides = {
  common: {
    fontFamily: FONT_SANS,
    fontFamilyMono: FONT_MONO,
    borderRadius: '8px',
    borderRadiusSmall: '6px',
    primaryColor: '#ebebef',
    primaryColorHover: '#ffffff',
    primaryColorPressed: '#cdced4',
    primaryColorSuppl: '#ebebef',
    bodyColor: '#191a1e',
    cardColor: '#25262c',
    popoverColor: '#292a31',
    modalColor: '#25262c',
  },
}

const themeOverrides: GlobalThemeOverrides = {
  common: {
    fontFamily: FONT_SANS,
    fontFamilyMono: FONT_MONO,
    fontSize: '14px',
    fontSizeSmall: '13px',
    fontSizeMedium: '14px',
    borderRadius: '8px',
    borderRadiusSmall: '6px',
    heightMedium: '34px',
    heightSmall: '30px',
    primaryColor: '#171717',
    primaryColorHover: '#262626',
    primaryColorPressed: '#0a0a0a',
    primaryColorSuppl: '#171717',
    textColorBase: '#262626',
    textColor1: '#171717',
    textColor2: '#404040',
    textColor3: '#737373',
    placeholderColor: '#8a8a8a',
    borderColor: 'rgba(17, 24, 39, 0.12)',
    dividerColor: 'rgba(17, 24, 39, 0.08)',
    inputColor: '#ffffff',
    popoverColor: '#ffffff',
    cardColor: '#ffffff',
    modalColor: '#ffffff',
    bodyColor: '#ffffff',
    boxShadow1:
      '0 4px 12px -2px rgba(16, 24, 40, 0.08), 0 2px 4px -2px rgba(16, 24, 40, 0.04)',
    boxShadow2:
      '0 4px 12px -2px rgba(16, 24, 40, 0.08), 0 2px 4px -2px rgba(16, 24, 40, 0.04)',
    boxShadow3:
      '0 16px 40px -12px rgba(16, 24, 40, 0.18), 0 6px 16px -8px rgba(16, 24, 40, 0.10)',
  },
  Input: {
    borderRadius: '8px',
    border: '1px solid rgba(17, 24, 39, 0.10)',
    borderHover: '1px solid rgba(17, 24, 39, 0.16)',
    borderFocus: '1px solid #171717',
    boxShadowFocus: '0 0 0 3px rgba(23, 23, 23, 0.12)',
    color: '#ffffff',
    colorFocus: '#ffffff',
    textColor: '#262626',
    placeholderColor: '#8a8a8a',
    heightMedium: '34px',
    heightSmall: '30px',
    fontSizeMedium: '14px',
    fontSizeSmall: '13px',
  },
  InternalSelection: {
    borderRadius: '8px',
    border: '1px solid rgba(17, 24, 39, 0.10)',
    borderHover: '1px solid rgba(17, 24, 39, 0.16)',
    borderActive: '1px solid rgba(17, 24, 39, 0.16)',
    borderFocus: '1px solid #171717',
    boxShadowFocus: '0 0 0 3px rgba(23, 23, 23, 0.12)',
    boxShadowHover: 'none',
    boxShadowActive: 'none',
    color: '#ffffff',
    colorActive: '#ffffff',
    textColor: '#262626',
    placeholderColor: '#8a8a8a',
    arrowColor: '#737373',
    heightMedium: '34px',
    heightSmall: '30px',
    fontSizeMedium: '14px',
    fontSizeSmall: '13px',
  },
  Popover: {
    borderRadius: '10px',
    color: '#ffffff',
    textColor: '#262626',
    padding: '8px',
    boxShadow:
      '0 4px 12px -2px rgba(16, 24, 40, 0.08), 0 2px 4px -2px rgba(16, 24, 40, 0.04)',
  },
  // 下拉菜单统一成 Codex 风格：圆角、浅阴影、32px 行高、hover 灰底、选中黑字。
  Select: {
    menuBoxShadow:
      '0 16px 40px -12px rgba(16, 24, 40, 0.18), 0 6px 16px -8px rgba(16, 24, 40, 0.10)',
  },
  InternalSelectMenu: {
    borderRadius: '10px',
    color: '#ffffff',
    optionHeightMedium: '32px',
    optionHeightSmall: '28px',
    optionFontSizeMedium: '14px',
    optionFontSizeSmall: '13px',
    optionTextColor: '#404040',
    optionTextColorPressed: '#171717',
    optionTextColorActive: '#171717',
    optionCheckColor: '#171717',
    optionColorPending: 'rgba(17, 24, 39, 0.045)',
    optionColorActive: 'rgba(17, 24, 39, 0.075)',
    optionColorActivePending: 'rgba(17, 24, 39, 0.075)',
  },
  Dropdown: {
    borderRadius: '10px',
    color: '#ffffff',
    optionHeightMedium: '32px',
    optionHeightSmall: '28px',
    fontSizeMedium: '14px',
    fontSizeSmall: '13px',
    optionTextColor: '#404040',
    optionTextColorHover: '#171717',
    optionTextColorActive: '#171717',
    optionColorHover: 'rgba(17, 24, 39, 0.045)',
    optionColorActive: 'rgba(17, 24, 39, 0.075)',
    dividerColor: 'rgba(17, 24, 39, 0.08)',
    groupHeaderTextColor: '#737373',
    padding: '4px',
  },
  Tooltip: {
    borderRadius: '6px',
    color: '#262626',
    textColor: '#ffffff',
    padding: '4px 8px',
  },
  Dialog: {
    borderRadius: '12px',
    color: '#ffffff',
    textColor: '#404040',
    titleTextColor: '#171717',
    titleFontSize: '16px',
    titleFontWeight: '600',
    fontSize: '14px',
    boxShadow:
      '0 16px 40px -12px rgba(16, 24, 40, 0.18), 0 6px 16px -8px rgba(16, 24, 40, 0.10)',
    iconColor: '#171717',
    iconColorInfo: '#171717',
    iconColorSuccess: '#171717',
    iconColorWarning: '#171717',
    iconColorError: '#171717',
  },
  Button: {
    borderRadiusTiny: '6px',
    borderRadiusSmall: '6px',
    borderRadiusMedium: '8px',
    borderRadiusLarge: '10px',
    fontWeight: '500',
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
let disposed = false
let stopGuard: (() => void) | undefined
onMounted(async () => {
  if (!appWindow) return
  const workspace = appWindow.label === 'main' ? useWorkspaceStore() : undefined
  stopGuard = await listenForRestart(appWindow.label, () =>
    !workspace?.dirtyFileTabs.length && !workspace?.generatingSessionIds.length && canRestart(),
  ).catch(() => undefined)
  if (disposed) stopGuard?.()
})
onBeforeUnmount(() => {
  disposed = true
  stopGuard?.()
})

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
  <NConfigProvider class="h-full" :theme="isDark ? darkTheme : null" :theme-overrides="isDark ? darkOverrides : themeOverrides">
    <NMessageProvider>
      <NDialogProvider>
        <UpdatePanel v-if="appWindow?.label === 'main'" ref="updatePanel" startup />
        <CloseMainDialog v-if="appWindow?.label === 'main'" />
        <div class="h-screen overflow-hidden bg-surface-app text-neutral-700">
          <RouterView v-slot="{ Component }">
            <KeepAlive include="CodingWorkspace,OfficeWorkspaceView">
              <component :is="Component" />
            </KeepAlive>
          </RouterView>
        </div>
      </NDialogProvider>
    </NMessageProvider>
  </NConfigProvider>
</template>
