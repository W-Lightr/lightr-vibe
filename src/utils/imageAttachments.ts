// 图片附件：剪贴板粘贴 / 文件选择 → 消息里的 MessageImage。
//
// 设计要点：
// - 直接转成 data URL 内联（消息 JSON 落盘即带图，重开标签不用再读文件）；
// - 太大的图先按长边缩到 1600px 再压，避免一条消息把会话文件撑到几十 MB；
// - 只处理图片（`image/*`），其他文件类型忽略——本期不支持文件附件。

import { createId } from './id'
import type { AcpPromptImage } from '../types/acp'
import type { MessageImage } from '../types/session'

/** 超过这个体积才重编码（小图原样保留，避免无谓的画质损失） */
const MAX_RAW_BYTES = 1.2 * 1024 * 1024
/** 重编码后的长边上限 */
const MAX_EDGE = 1600
/** JPEG 质量（只有照片类才会走 JPEG） */
const JPEG_QUALITY = 0.9

/** 从剪贴板事件里挑出图片文件（items 与 files 两条路都试，平台差异较大） */
export function imageFilesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return []
  const files: File[] = []
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
    const file = item.getAsFile()
    if (file) files.push(file)
  }
  if (!files.length) {
    for (const file of Array.from(data.files ?? [])) {
      if (file.type.startsWith('image/')) files.push(file)
    }
  }
  return files
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('read-failed'))
    reader.readAsDataURL(file)
  })
}

/** 大图缩边重编码；返回 dataUrl + 实际 mime */
async function shrink(file: File): Promise<{ dataUrl: string; mime: string }> {
  const dataUrl = await readAsDataUrl(file)
  if (file.size <= MAX_RAW_BYTES) return { dataUrl, mime: file.type || 'image/png' }

  // webview 不支持 createImageBitmap 时退回原图（宁可消息大一点，也不丢图）
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return { dataUrl, mime: file.type || 'image/png' }
  }
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return { dataUrl, mime: file.type || 'image/png' }
    ctx.drawImage(bitmap, 0, 0, width, height)
    // 截图/带透明通道的图保持 PNG；照片转 JPEG 体积小得多
    const mime = file.type === 'image/png' || file.type === 'image/webp' ? 'image/png' : 'image/jpeg'
    return { dataUrl: canvas.toDataURL(mime, JPEG_QUALITY), mime }
  } finally {
    bitmap.close?.()
  }
}

/** 文件 → MessageImage；失败抛错，由调用方 toast */
export async function fileToMessageImage(file: File, fallbackName?: string): Promise<MessageImage> {
  const { dataUrl, mime } = await shrink(file)
  return {
    id: createId('img'),
    name: file.name?.trim() || fallbackName || `粘贴图片-${Date.now().toString(36)}.${mime.split('/')[1] ?? 'png'}`,
    mime,
    dataUrl,
  }
}

/** 批量转换：跳过非图片，单个失败不影响其余 */
export async function filesToMessageImages(files: File[]): Promise<MessageImage[]> {
  const out: MessageImage[] = []
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue
    try {
      out.push(await fileToMessageImage(file))
    } catch {
      // 读图失败（文件被占用/格式不支持）：忽略该张，其余照常
    }
  }
  return out
}

/** MessageImage → ACP ContentBlock 图片载荷（去掉 data: 前缀） */
export function toPromptImages(images: MessageImage[] | undefined): AcpPromptImage[] {
  if (!images?.length) return []
  return images
    .map((img) => {
      const comma = img.dataUrl.indexOf(',')
      if (comma < 0) return null
      return { mimeType: img.mime || 'image/png', data: img.dataUrl.slice(comma + 1) }
    })
    .filter((v): v is AcpPromptImage => v !== null)
}
