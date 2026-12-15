// 独立文档创作窗口：全应用唯一入口。
// why: 文档创作需要独立工作区，不抢占主窗口路由；桌面端创建/聚焦单例 office-window，
// 浏览器 dev 返回 false 由调用方回退页内 /office（与 settingsWindow 同一范式）。

import { isTauri } from './isTauri'

export const OFFICE_WINDOW_LABEL = 'office-window'

/** 并发创建去重：双击入口只应产生一个窗口 */
let inFlight: Promise<boolean> | null = null

/**
 * 打开（或聚焦）文档创作窗口。
 * @returns true = 桌面端已创建/聚焦窗口；false = 非 Tauri，调用方回退页内路由
 */
export async function openOfficeWindow(): Promise<boolean> {
  if (!isTauri()) return false
  if (inFlight) return inFlight

  inFlight = (async () => {
    // 动态导入：浏览器 dev 与非 Office 窗口路径不应把窗口 API 拉进首屏依赖
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
    const { invoke } = await import('@tauri-apps/api/core')
    const existing = await WebviewWindow.getByLabel(OFFICE_WINDOW_LABEL)
    if (existing) {
      // 已存在时只聚焦，不重复创建
      await existing.unminimize().catch(() => undefined)
      await existing.show().catch(() => undefined)
      await existing.setFocus().catch(() => undefined)
      return true
    }

    const win = new WebviewWindow(OFFICE_WINDOW_LABEL, {
      url: 'office-window',
      title: '文档创作',
      width: 1280,
      height: 860,
      minWidth: 1000,
      minHeight: 680,
      center: true,
      decorations: false,
      shadow: true,
    })
    await new Promise<void>((resolve, reject) => {
      void win.once('tauri://created', () => resolve())
      void win.once('tauri://error', (e) =>
        reject(new Error(String((e as { payload?: unknown }).payload ?? '窗口创建失败'))),
      )
    })
    // 无边框窗口的系统圆角/轮廓阴影由 Rust 侧 DWM 属性补上（Windows 11）。
    await invoke('window_apply_rounded', { label: OFFICE_WINDOW_LABEL }).catch(() => undefined)
    return true
  })()

  try {
    return await inFlight
  } finally {
    inFlight = null
  }
}
