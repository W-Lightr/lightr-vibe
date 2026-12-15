// 演示配图：公共图库检索 + 图片下载（Rust 侧发请求、缓存、压缩）。
// 浏览器预览没有可用的 Rust 通道，直接报错，由调用方回退为不配图。
import { invoke } from '@tauri-apps/api/core'
import { isTauri } from '../utils/isTauri'

/** 统一后的图库结果（camelCase 与 Rust `ImageHit` 一致）。 */
export interface ImageHit {
  id: string
  /** openverse / wikimedia */
  provider: string
  thumbUrl: string
  url: string
  width: number
  height: number
  title: string
  author: string
  license: string
  source: string
}

export interface ImageData {
  dataUrl: string
  mime: string
  bytes: number
  cached: boolean
}

/** 检索公共图库；Openverse 不可达时 Rust 会自动回退 Wikimedia。 */
export async function searchImages(query: string, count = 8): Promise<ImageHit[]> {
  if (!isTauri()) throw new Error('图片搜索需要在桌面端使用')
  return invoke<ImageHit[]>('image_search', { query, count })
}

/** 下载图片并转成 data URL（同地址命中磁盘缓存）。 */
export async function fetchImage(url: string): Promise<ImageData> {
  if (!isTauri()) throw new Error('图片下载需要在桌面端使用')
  return invoke<ImageData>('image_fetch', { url })
}
