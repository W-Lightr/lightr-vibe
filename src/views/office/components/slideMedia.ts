// 演示素材解析。只将本页的图片关键词发往获准的渠道，图库匹配始终在本地完成。
import { imageStudio } from '../../../services/imageStudio'
import { fetchImage, searchImages } from '../../../services/imageService'
import type { Channel, Job } from '../../../types/imageStudio'
import { imageCreditOf, pickBestImage } from './deckImages'

export interface MediaOptions {
  svg: boolean
  gallery: boolean
  web: boolean
  generate: boolean
  density: 'low' | 'medium' | 'high'
  /** 用户显式允许视觉模型截图复核（外发截图仍需模型 supportsVision=true 并经服务端核验）；默认 false */
  visionReview?: boolean
}

export interface SlideMedia {
  src: string
  credit: string
  id: string
  source: 'generate' | 'gallery' | 'web'
}

async function generationChannel(): Promise<Channel | undefined> {
  if (!(await imageStudio.settings()).agentToolsEnabled) return
  const channel = (await imageStudio.channels()).find(c => c.enabled && c.isDefault)
  if (!channel?.model || !channel.models.includes(channel.model)) return
  // 与 image_studio/channels.rs 的本地免密规则一致，密钥只由主进程读取。
  const url = new URL(channel.baseUrl)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!local && !channel.hasKey) return
  if (url.protocol === 'https:' || (local && url.protocol === 'http:')) return channel
}

export async function mediaAvailability(): Promise<{ gallery: boolean; generate: boolean }> {
  const [gallery, generate] = await Promise.all([
    imageStudio.history().then(jobs => jobs.some(job => job.images.length > 0)).catch(() => false),
    generationChannel().then(Boolean).catch(() => false),
  ])
  return { gallery, generate }
}

// 草稿与导出使用自包含的位图。原始生图可达数 MB，压缩副本以免挤满草稿存储。
async function forSlide(src: string): Promise<string> {
  if (!/^data:image\/(?:png|jpe?g|webp);base64,/i.test(src)) throw new Error('无效的配图')
  if (src.length < 240_000) return src
  const image = new Image()
  image.src = src
  await image.decode()
  const scale = Math.min(1, 1152 / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法缩放配图')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.84)
}

async function artwork(id: string, credit: string, source: 'generate' | 'gallery'): Promise<SlideMedia> {
  const src = await forSlide(await imageStudio.read(id, false))
  return { source, id: 'art:' + id, src, credit: credit + ' · ' + id }
}

const pending = new Map<string, Promise<Job>>()

async function generated(
  query: string, key: string, signal: AbortSignal,
): Promise<SlideMedia | null> {
  const channel = await generationChannel()
  if (!channel || !key) return null
  const id = 'ppt-' + key
  const previous = (await imageStudio.history()).find(job => job.id === id)
  signal.throwIfAborted()
  // 重试只读取原任务。含失败、取消和中断的作业也不自动重新计费。
  let request = pending.get(id)
  if (!request && !previous) {
    request = imageStudio.generate({
      id, channelId: channel.id, model: channel.model, n: 1,
      prompt: '为演示文稿制作一张构图简洁、主体清晰的配图，主体居中，四周留裁切空间，无文字、标志或水印。主题：' + query,
    }).finally(() => pending.delete(id))
    pending.set(id, request)
  }
  const job = request ? await request : previous
  signal.throwIfAborted()
  const art = job?.images[0]
  return job && art ? artwork(art.id, 'AI 生图 · ' + job.model, 'generate') : null
}

function keywords(query: string): string[] {
  const parts = query.toLowerCase().match(/[a-z0-9]{2,}|[\u3400-\u9fff]{2,}/g) ?? []
  // 英文按单词，中文再补充相邻双字以匹配较长的图库提示词。
  return [...new Set(parts.flatMap(part => /^[a-z0-9]/.test(part) ? [part]
    : [part, ...Array.from({ length: part.length - 1 }, (_, i) => part.slice(i, i + 2))]))]
}

async function fromGallery(
  query: string, used: Set<string>, signal: AbortSignal,
): Promise<SlideMedia | null> {
  const terms = keywords(query)
  const candidates = (await imageStudio.history()).flatMap(job => {
    const prompt = job.prompt.toLowerCase()
    const score = terms.filter(word => prompt.includes(word)).length
    if (!score) return []
    return job.images.filter(art => !used.has('art:' + art.id))
      .map(art => ({ art, score: score + (art.favorite ? 0.5 : 0) }))
  }).sort((a, b) => b.score - a.score)
  for (const { art } of candidates.slice(0, 3)) {
    signal.throwIfAborted()
    const result = await artwork(art.id, '我的图库', 'gallery').catch(() => null)
    if (result) return result
  }
  return null
}

async function fromWeb(
  query: string, used: Set<string>, signal: AbortSignal,
): Promise<SlideMedia | null> {
  const hits = await searchImages(query, 10)
  const excluded = new Set<string>()
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted()
    const hit = pickBestImage(hits.filter(item => !used.has('web:' + (item.url || item.thumbUrl))), excluded)
    if (!hit) break
    const url = hit.thumbUrl || hit.url
    excluded.add(url)
    const src = await fetchImage(url).then(image => forSlide(image.dataUrl)).catch(() => null)
    if (src) return { source: 'web', id: 'web:' + (hit.url || url), src, credit: imageCreditOf(hit) }
  }
  return null
}

// Tauri 请求可能耗时数分钟。暂停只停止本轮等待，已提交的生图保留任务号供恢复。
async function untilPaused<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let stop!: () => void
  const paused = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([work, paused])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** 同一页的样页、提交和恢复必须传入同一个 key。未命中时由版式层安排 SVG 或纯文字。 */
export async function resolveMedia(
  query: string, options: MediaOptions, key: string, used: Set<string>, signal: AbortSignal,
  localTitle = '',
): Promise<SlideMedia | null> {
  signal.throwIfAborted()
  const subject = query.trim().slice(0, 180)
  if (!subject || /data:image|https?:\/\/|file:\/\/|[a-z]:\\/i.test(subject)) return null
  const sources: Array<() => Promise<SlideMedia | null>> = []
  if (options.generate) sources.push(() => generated(subject, key, signal))
  if (options.gallery) sources.push(() => fromGallery([subject, localTitle].join(' '), used, signal))
  if (options.web) sources.push(() => fromWeb(subject, used, signal))
  for (const load of sources) {
    let result
    try {
      result = await untilPaused(load(), signal)
    } catch {
      // 可选来源失败只影响该来源，暂停时则必须阻止后续来源继续发请求。
      signal.throwIfAborted()
      continue
    }
    signal.throwIfAborted()
    if (result && !used.has(result.id)) {
      used.add(result.id)
      return result
    }
  }
  return null
}
