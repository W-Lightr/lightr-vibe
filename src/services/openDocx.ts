// docx 打开：Tauri 走系统对话框 + Rust 读二进制；浏览器用 <input type=file>。
// why: WebView2 里没有 File 对象的文件选择入口，必须显式 invoke 读盘；
// 两条路径最终都交给 importDocx 解析，UI 层只处理「取消 / 失败」。
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import type { JSONContent } from '@tiptap/core'
import type { PageSetup } from '../types/office'
import { isTauri } from '../utils/isTauri'
import { importDocx } from './officeDocxImport'

export interface ImportedDocx {
  title: string
  content: JSONContent
  pageSetup: PageSetup
  skipped: string[]
}

/** @returns 导入结果；null = 用户取消 */
export async function openDocx(): Promise<ImportedDocx | null> {
  let file: Blob
  let title = '导入文档'

  if (isTauri()) {
    const selected = await open({
      multiple: false,
      filters: [{ name: 'Word 文档', extensions: ['docx'] }],
    })
    if (!selected || typeof selected !== 'string') return null
    const bytes = await invoke<number[]>('fs_read_binary', { path: selected })
    file = new Blob([new Uint8Array(bytes)], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
    const name = selected.split(/[\\/]/).pop() ?? ''
    title = name.replace(/\.docx$/i, '') || '导入文档'
  } else {
    const picked = await new Promise<File | null>((resolve) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = '.docx'
      input.style.display = 'none'
      input.onchange = () => resolve(input.files?.[0] ?? null)
      input.oncancel = () => resolve(null)
      document.body.appendChild(input)
      input.click()
      // 浏览器在对话框关闭后才会触发 change/cancel；这里不移除节点，等事件后再清
      input.addEventListener('change', () => input.remove(), { once: true })
      input.addEventListener('cancel', () => input.remove(), { once: true })
    })
    if (!picked) return null
    file = picked
    title = picked.name.replace(/\.docx$/i, '') || '导入文档'
  }

  const parsed = await importDocx(file)
  return { title, ...parsed }
}
