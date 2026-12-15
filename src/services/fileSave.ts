// 文件保存：Tauri 走系统保存对话框 + Rust 原子写；浏览器走 Blob 下载。
// why: WebView2 不会像浏览器一样处理 <a download>，Office 导出必须显式落盘。
import { invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { isTauri } from '../utils/isTauri'

function extensionOf(filename: string): string {
  const index = filename.lastIndexOf('.')
  return index >= 0 ? filename.slice(index + 1).toLowerCase() : ''
}

/**
 * 保存二进制文件。
 * @returns true = 已保存；false = 用户取消
 */
export async function saveBlob(blob: Blob, filename: string): Promise<boolean> {
  if (isTauri()) {
    const ext = extensionOf(filename)
    const path = await save({
      defaultPath: filename,
      filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined,
    })
    if (!path) return false
    const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()))
    await invoke('fs_write_binary', { path, bytes })
    return true
  }

  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return true
}
