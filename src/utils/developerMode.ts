// 隐藏功能：开发者模式开关（关于页版本号连点 5 次解锁）。
//
// 只活在本次运行内：状态保存在 Rust 进程内存（app_debug_mode_get/set），
// 关闭应用即失效，下次需要重新连点解锁。浏览器 dev 用模块变量模拟。
import { invoke } from '@tauri-apps/api/core'
import { isTauri } from './isTauri'

/** 解锁状态变化时广播；设置页监听后立即增删「调试」菜单项。 */
export const DEBUG_UNLOCK_EVENT = 'lightr:debug-unlock'

/** 浏览器 dev 的内存态（每次刷新页面自然重置）。 */
let mockUnlocked = false

/** 读取当前运行期是否已解锁。 */
export async function loadDeveloperMode(): Promise<boolean> {
  if (!isTauri()) return mockUnlocked
  try {
    return await invoke<boolean>('app_debug_mode_get')
  } catch {
    return false
  }
}

/** 设置解锁状态并广播；不落盘，重启后回到未解锁。 */
export async function setDeveloperMode(enabled: boolean): Promise<void> {
  if (isTauri()) {
    try {
      await invoke('app_debug_mode_set', { enabled })
    } catch {
      // 命令失败时保持 UI 可用：仅本次窗口内生效不了，下次解锁会重试。
    }
  } else {
    mockUnlocked = enabled
  }
  window.dispatchEvent(new CustomEvent(DEBUG_UNLOCK_EVENT, { detail: enabled }))
}
