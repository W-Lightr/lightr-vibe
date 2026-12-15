// 系统字体服务：桌面端由 Rust GDI 枚举，浏览器 dev 返回空数组。
// 只读、无用户授权弹窗；调用方负责与 canvas 探测结果合并。

import { invoke } from '@tauri-apps/api/core'
import { isTauri } from '../utils/isTauri'

/** 读取本机已安装字体族；非 Tauri 或失败时返回空数组 */
export async function listHostFonts(): Promise<string[]> {
  if (!isTauri()) return []
  try {
    const fonts = await invoke<string[]>('system_list_fonts')
    if (!Array.isArray(fonts)) return []
    return fonts.filter(
      (family): family is string => typeof family === 'string' && family.trim().length > 0,
    )
  } catch {
    // 命令缺失 / 平台不支持：交给 canvas 探测兜底
    return []
  }
}
