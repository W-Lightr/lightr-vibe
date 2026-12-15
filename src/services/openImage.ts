// 图片打开：Tauri 用对话框 + fs_read_binary，浏览器用 <input type=file>；
// 统一返回 dataURL（base64），供 Tiptap Image 节点（allowBase64）使用。
// why: localStorage 草稿要存图片，file:// 路径在重开窗口后失效，base64 才稳定。
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { isTauri } from '../utils/isTauri'

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}

function bytesToDataUrl(bytes: number[], mime: string): string {
  const binary = bytes.map((byte) => String.fromCharCode(byte)).join('')
  return `data:${mime};base64,${btoa(binary)}`
}

/** @returns { dataUrl, name }；null = 用户取消 */
export async function openImage(): Promise<{ dataUrl: string; name: string } | null> {
  if (isTauri()) {
    const selected = await open({
      multiple: false,
      filters: [{ name: '图片', extensions: Object.keys(IMAGE_TYPES) }],
    })
    if (!selected || typeof selected !== 'string') return null
    const bytes = await invoke<number[]>('fs_read_binary', { path: selected })
    const ext = selected.split('.').pop()?.toLowerCase() ?? 'png'
    return {
      dataUrl: bytesToDataUrl(bytes, IMAGE_TYPES[ext] ?? 'image/png'),
      name: selected.split(/[\\/]/).pop() ?? 'image',
    }
  }

  const picked = await new Promise<File | null>((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = Object.values(IMAGE_TYPES).join(',')
    input.style.display = 'none'
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.oncancel = () => resolve(null)
    document.body.appendChild(input)
    input.click()
    input.addEventListener('change', () => input.remove(), { once: true })
    input.addEventListener('cancel', () => input.remove(), { once: true })
  })
  if (!picked) return null
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(picked)
  })
  return { dataUrl, name: picked.name }
}
