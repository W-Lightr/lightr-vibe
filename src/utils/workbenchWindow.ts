// 工作台导航：只有主窗口能创建其他窗口、切换编码路由；浏览器全部走页内路由。
import { onBeforeUnmount, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { getAppWindow } from './window'
import { OFFICE_OPEN_EVENT, OFFICE_WINDOW_LABEL, openOfficeWindow } from './officeWindow'
import { openImageWindow } from './imageWindow'
import { SECTION_EVENT, SETTINGS_WINDOW_LABEL, openSettingsWindow, type SettingsTarget } from './settingsWindow'
import { satelliteWindow } from './satelliteWindow'

export const KNOWLEDGE_WINDOW_LABEL = 'knowledge-window'
const NAVIGATE_EVENT = 'workbench:navigate'
const openKnowledgeWindow = satelliteWindow({
  label: KNOWLEDGE_WINDOW_LABEL,
  title: '知识库',
  width: 1200,
  height: 800,
  minWidth: 1000,
  minHeight: 620,
})

export type WorkbenchTarget = 'home' | 'coding' | 'office' | 'knowledge' | 'knowledge-window'
  | 'tasks' | 'todo' | 'settings' | 'agent' | 'knowledge-settings' | 'tools' | 'automations'
  | 'image' | 'image-window' | 'image-settings'

interface NavigationRequest {
  target: WorkbenchTarget
  docId?: string
}

/** 各工作区共享入口，独立窗口只发送意图，不在本地挂载编码视图。 */
export function useWorkbenchNavigation() {
  const router = useRouter()
  const current = getAppWindow()

  async function go(target: WorkbenchTarget, docId?: string): Promise<void> {
    if (current && current.label !== 'main') {
      await current.emitTo('main', NAVIGATE_EVENT, { target, docId })
      return
    }
    if (target === 'office') {
      if (await openOfficeWindow(docId)) return
      const route = router.currentRoute.value
      if (docId && route.name === 'office' && route.query.docId === docId) {
        window.dispatchEvent(new CustomEvent(OFFICE_OPEN_EVENT, { detail: docId }))
      } else {
        await router.push({ name: 'office', query: { docId } })
      }
      return
    }
    if (target === 'settings' || target === 'agent' || target === 'knowledge-settings' || target === 'image-settings') {
      const section = target === 'image-settings' ? 'image'
        : target === 'agent' ? 'agent' : target === 'knowledge-settings' ? 'knowledge' : undefined
      if (await openSettingsWindow(section)) return
      await router.push({ name: 'settings', query: { section } })
      return
    }
    if ((target === 'image' || target === 'image-window') && await openImageWindow()) return
    if (target === 'knowledge-window' && await openKnowledgeWindow()) return
    const routeName = target === 'knowledge-window' ? 'knowledge'
      : target === 'image-window' ? 'image'
        : target
    await router.push({ name: routeName })
    if (current) {
      await current.show()
      await current.unminimize()
      await current.setFocus()
    }
  }

  return { go }
}

/** 只在 App 挂一次；子窗口的路由和事件监听都就绪后才允许发送下一次打开请求。 */
export function useWorkbenchWindowEvents(): void {
  const current = getAppWindow()
  if (!current) return
  const { go } = useWorkbenchNavigation()
  let disposed = false
  let unlisten: (() => void) | undefined
  onMounted(async () => {
    const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow')
    const webview = getCurrentWebviewWindow()
    if (current.label === 'main') {
      unlisten = await webview.listen<NavigationRequest>(NAVIGATE_EVENT, ({ payload }) => {
        void go(payload.target, payload.docId)
      })
    } else if (current.label === OFFICE_WINDOW_LABEL) {
      unlisten = await webview.listen<string>(OFFICE_OPEN_EVENT, ({ payload }) => {
        window.dispatchEvent(new CustomEvent(OFFICE_OPEN_EVENT, { detail: payload }))
      })
    } else if (current.label === SETTINGS_WINDOW_LABEL) {
      unlisten = await webview.listen<SettingsTarget>(SECTION_EVENT, ({ payload }) => {
        window.dispatchEvent(new CustomEvent(SECTION_EVENT, { detail: payload }))
      })
    }
    if (disposed) unlisten?.()
    else if (current.label !== 'main') await webview.emit(`workbench:ready:${current.label}`)
  })
  onBeforeUnmount(() => {
    disposed = true
    unlisten?.()
  })
}
