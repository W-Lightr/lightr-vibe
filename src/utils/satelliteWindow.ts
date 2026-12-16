// 由主窗口统一创建无边框单例。创建完成不等于页面已挂载，后续请求须等监听器就绪。
import { isTauri } from './isTauri'

interface SatelliteOptions {
  label: string
  title: string
  width: number
  height: number
  minWidth: number
  minHeight: number
}

/** 独立窗口共用创建/聚焦逻辑；首个目标随 URL 传递，后续目标逐个送达。 */
export function satelliteWindow(options: SatelliteOptions) {
  let creating: Promise<void> | null = null
  const { label, ...size } = options

  async function open(query?: string, event?: string, payload?: string) {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
    const existing = await WebviewWindow.getByLabel(label)
    if (existing) {
      if (event) await existing.emitTo(label, event, payload)
      await existing.unminimize()
      await existing.show()
      await existing.setFocus()
      return
    }

    const { listen } = await import('@tauri-apps/api/event')
    let ready = () => {}
    const mounted = new Promise<void>((resolve) => { ready = resolve })
    const unlisten = await listen(`workbench:ready:${label}`, ready)
    const timeout = window.setTimeout(ready, 10000)
    try {
      const win = new WebviewWindow(label, {
        ...size,
        url: query ? `${label}?${query}` : label,
        center: true,
        decorations: false,
        shadow: true,
      })
      await new Promise<void>((resolve, reject) => {
        void win.once('tauri://created', () => resolve())
        void win.once('tauri://error', (e) => reject(new Error(String(e.payload))))
      })
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('window_apply_rounded', { label }).catch(() => undefined)
      await mounted
    } finally {
      window.clearTimeout(timeout)
      unlisten()
    }
  }

  return async (query?: string, event?: string, payload?: string): Promise<boolean> => {
    if (!isTauri()) return false
    if (creating && !event) {
      await creating
      return true
    }
    const request = (creating ?? Promise.resolve()).then(() => open(query, event, payload))
    creating = request
    try {
      await request
      return true
    } finally {
      if (creating === request) creating = null
    }
  }
}
