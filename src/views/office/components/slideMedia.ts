// 演示素材解析。只将本页的图片关键词发往获准的渠道，图库匹配始终在本地完成。
import { imageStudio } from '../../../services/imageStudio'
import { fetchImage, searchImages } from '../../../services/imageService'
import type { Channel, Input, Job } from '../../../types/imageStudio'
import { normalizeImageSize } from '../../../utils/imageSize'
import { imageCreditOf, pickBestImage } from './deckImages'

export interface MediaOptions {
  svg: boolean
  gallery: boolean
  web: boolean
  generate: boolean
  density: 'low' | 'medium' | 'high'
  /** 用户显式允许视觉模型截图复核（外发截图仍需模型 supportsVision=true 并经服务端核验）；默认 false */
  visionReview?: boolean
  /** 用户在独立图片来源步骤明确选择“不配图”（与 svg/gallery/web/generate 互斥，全 false） */
  noImage?: boolean
}

export interface SlideMedia {
  src: string
  credit: string
  id: string
  source: 'generate' | 'gallery' | 'web'
}

export type MediaSource = SlideMedia['source']

/** 面向用户的安全失败原因：不含请求地址、凭据或图片数据，只在明确失败终态且无结果时允许用户主动重试。 */
export interface MediaFailure {
  source: MediaSource
  reason: string
  model?: string
  httpStatus?: number
  advice: string
  retryable: boolean
  jobId?: string
  jobStatus?: Job['status']
}

const SOURCE_LABEL: Record<MediaSource, string> = {
  generate: 'AI 生图',
  gallery: '我的图库',
  web: '联网配图',
}

export function mediaSourceLabel(source: MediaSource): string {
  return SOURCE_LABEL[source]
}

function safeText(raw: unknown, fallback: string): string {
  const text = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : ''
  const cleaned = text
    .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, '[图片数据]')
    .replace(/\bhttps?:\/\/[^\s"'）)]+/gi, '[地址]')
    .replace(/\b(?:Bearer\s+)?(?:sk|key|token)-[A-Za-z0-9_-]{8,}\b/gi, '[凭据]')
    .replace(/\s+/g, ' ')
    .trim()
  return (cleaned || fallback).slice(0, 260)
}

function httpStatusOf(message: string): number | undefined {
  const match = /(?:HTTP|状态码)\s*[:：]?\s*([1-5]\d{2})\b/i.exec(message)
  return match ? Number(match[1]) : undefined
}

function adviceFor(status: number | undefined, reason: string): string {
  if (status === 401 || status === 403 || /鉴权|API Key|权限/i.test(reason)) {
    return '请检查 API Key、模型权限和渠道配置'
  }
  if (status === 404 || /接口不存在|渠道地址/.test(reason)) {
    return '请检查渠道地址和模型名称'
  }
  if (status === 429 || /限流|额度/.test(reason)) {
    return '请稍后在图片工作室手动重试，或检查渠道额度'
  }
  if (status === 400 || status === 422 || /参数/.test(reason)) {
    return '请检查模型能力与参数，或在图片工作室更换模型后手动重试'
  }
  if (status && status >= 500) {
    return '模型服务暂时异常，请稍后在图片工作室核实渠道后手动重试'
  }
  return '请先在图片工作室核实渠道状态，确认后再手动重试'
}

export function formatMediaFailure(failure: MediaFailure): string {
  const meta: string[] = []
  if (failure.model) meta.push('模型 ' + failure.model)
  if (failure.httpStatus) meta.push('HTTP ' + failure.httpStatus)
  const head = meta.length
    ? `${SOURCE_LABEL[failure.source]}失败（${meta.join('，')}）`
    : `${SOURCE_LABEL[failure.source]}失败`
  const reason = failure.reason ? `：${failure.reason}` : ''
  const advice = failure.advice ? `。建议：${failure.advice}。` : ''
  return safeText(head + reason + advice, `${SOURCE_LABEL[failure.source]}失败`)
}

export class SlideMediaError extends Error {
  readonly failure: MediaFailure

  constructor(failure: MediaFailure) {
    super(formatMediaFailure(failure))
    this.name = 'SlideMediaError'
    this.failure = failure
  }
}

export function mediaFailureOf(error: unknown): MediaFailure | undefined {
  return error instanceof SlideMediaError ? error.failure : undefined
}

export function primaryMediaFailure(
  failures: MediaFailure[], options?: Pick<MediaOptions, 'generate'>,
): MediaFailure | undefined {
  if (!failures.length) return undefined
  if (options?.generate) {
    const generatedFailure = failures.find(failure => failure.source === 'generate')
    if (generatedFailure) return generatedFailure
  }
  return failures[0]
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
// 记住已提交但未落入历史的任务结果，避免同一任务号在网络/IPC 结果不明时被自动重发计费。
const terminalAttempts = new Map<string, MediaFailure>()

function generationFailure(
  source: MediaFailure, channel: Channel | undefined, id: string, job?: Job,
): MediaFailure {
  return { ...source, model: source.model ?? job?.model ?? channel?.model, jobId: source.jobId ?? id, jobStatus: source.jobStatus ?? job?.status }
}

function failedJobFailure(job: Job, channel: Channel | undefined, id: string): MediaFailure {
  const model = job.model || channel?.model
  const status = job.status
  const raw = job.error
  if (status === 'failed') {
    const reason = safeText(raw, '图片服务生成失败，未返回图片')
    return {
      source: 'generate', model, jobId: id, jobStatus: status, retryable: true,
      reason, httpStatus: httpStatusOf(reason), advice: adviceFor(httpStatusOf(reason), reason),
    }
  }
  if (status === 'cancelled') {
    const reason = safeText(raw, '生图任务已取消，未返回图片')
    return {
      source: 'generate', model, jobId: id, jobStatus: status, retryable: false,
      reason, httpStatus: httpStatusOf(reason),
      advice: '任务已取消，未自动重新提交；如需新图片请在图片工作室或素材卡片中手动发起',
    }
  }
  if (status === 'interrupted') {
    const reason = safeText(raw, '生图任务已中断，未返回图片')
    return {
      source: 'generate', model, jobId: id, jobStatus: status, retryable: false,
      reason, httpStatus: httpStatusOf(reason),
      advice: '任务已中断，已保留原任务且未自动重发；请先在图片工作室核实结果',
    }
  }
  if (status === 'running') {
    return {
      source: 'generate', model, jobId: id, jobStatus: status, retryable: false,
      reason: safeText(raw, '原图任务仍在进行中'),
      advice: '任务仍在运行，已保留原任务且未重复提交；请稍后在图片工作室查看结果或继续等待',
    }
  }
  const reason = safeText(raw, '渠道未返回可用的图片')
  return {
    source: 'generate', model, jobId: id, jobStatus: status, retryable: false,
    reason, httpStatus: httpStatusOf(reason), advice: adviceFor(httpStatusOf(reason), reason),
  }
}

interface GenerationResult {
  media: SlideMedia | null
  failure?: MediaFailure
}

async function generated(
  query: string, key: string, signal: AbortSignal,
): Promise<GenerationResult> {
  let channel: Channel | undefined
  try {
    channel = await generationChannel()
  } catch {
    return {
      media: null,
      failure: {
        source: 'generate', retryable: false, reason: '生图渠道配置无效',
        advice: '请先在图片工作室检查默认渠道地址、模型与凭据',
      },
    }
  }
  if (!channel) {
    return {
      media: null,
      failure: {
        source: 'generate', retryable: false, reason: '没有可用的默认生图渠道',
        advice: '请先在图片工作室启用默认渠道并开启 Agent 工具',
      },
    }
  }
  if (!key) {
    return {
      media: null,
      failure: {
        source: 'generate', model: channel.model, retryable: false, reason: '缺少生图任务标识',
        advice: '请重新发起配图操作',
      },
    }
  }
  const id = 'ppt-' + key
  let previous: Job | undefined
  try {
    previous = (await imageStudio.history()).find(job => job.id === id)
  } catch {
    return {
      media: null,
      failure: {
        source: 'generate', model: channel.model, jobId: id, retryable: false,
        reason: '无法读取本地生图任务记录',
        advice: '已停止自动提交以避免重复计费；请先在图片工作室核实结果',
      },
    }
  }
  signal.throwIfAborted()
  // 重试只读取原任务。含失败、取消、中断、结果不明和已有图读取失败的作业都不自动重新计费。
  if (!previous) {
    const remembered = terminalAttempts.get(id)
    if (remembered) return { media: null, failure: remembered }
  }
  let job: Job | undefined = previous
  if (!job) {
    let request = pending.get(id)
    if (!request) {
      const input: Input = {
        id, channelId: channel.id, model: channel.model, n: 1,
        prompt: '为演示文稿制作一张构图简洁、主体清晰的配图，主体居中，四周留裁切空间，无文字、标志或水印。主题：' + query,
      }
      // 与图片工作室对齐：仅渠道声明 size 能力时传合法横版尺寸，优先 1024x576（后端规范为实际 WxH）。
      if (channel.capabilities?.includes('size')) {
        input.size = normalizeImageSize('1024x576') ?? undefined
      }
      if (channel.capabilities?.includes('quality')) input.quality = 'auto'
      request = imageStudio.generate(input).finally(() => pending.delete(id))
      pending.set(id, request)
    }
    try {
      job = await request
    } catch (cause) {
      signal.throwIfAborted()
      const reason = safeText(cause, '生图请求结果不明确')
      const failure: MediaFailure = generationFailure({
        source: 'generate', retryable: false, reason, httpStatus: httpStatusOf(reason),
        jobId: id,
        advice: '提交结果不明确，已保留原任务且不会自动重发；请先在图片工作室核实是否已生成',
      }, channel, id)
      terminalAttempts.set(id, failure)
      return { media: null, failure }
    }
    signal.throwIfAborted()
  }
  if (!job) {
    const failure: MediaFailure = generationFailure({
      source: 'generate', retryable: false, reason: '渠道未返回生图任务', jobId: id,
      advice: '请先在图片工作室核实结果，确认后再手动重试',
    }, channel, id)
    terminalAttempts.set(id, failure)
    return { media: null, failure }
  }
  const art = job.images[0]
  if (art) {
    try {
      const media = await artwork(art.id, 'AI 生图 · ' + (job.model || channel.model), 'generate')
      signal.throwIfAborted()
      terminalAttempts.delete(id)
      return { media }
    } catch (cause) {
      if (signal.aborted) signal.throwIfAborted()
      const reason = safeText(cause, '读取已生成图片失败')
      const failure = generationFailure({
        source: 'generate', retryable: false, reason, jobId: id, jobStatus: job.status,
        advice: '图片已生成但读取失败；已保留原任务，不会自动重新生图，请稍后查看图片工作室或重试读取',
      }, channel, id, job)
      terminalAttempts.set(id, failure)
      return { media: null, failure }
    }
  }
  const failure = failedJobFailure(job, channel, id)
  terminalAttempts.set(id, failure)
  return { media: null, failure }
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
  localTitle = '', failures: MediaFailure[] = [],
): Promise<SlideMedia | null> {
  signal.throwIfAborted()
  const subject = query.trim().slice(0, 180)
  if (!subject || /data:image|https?:\/\/|file:\/\/|[a-z]:\\/i.test(subject)) return null
  const sources: Array<{ source: MediaSource; load: () => Promise<SlideMedia | null> }> = []
  if (options.generate) {
    sources.push({
      source: 'generate',
      load: async () => {
        const result = await generated(subject, key, signal)
        if (result.failure) failures.push(result.failure)
        return result.media
      },
    })
  }
  if (options.gallery) {
    sources.push({
      source: 'gallery',
      load: async () => {
        try {
          return await fromGallery([subject, localTitle].join(' '), used, signal)
        } catch (cause) {
          signal.throwIfAborted()
          failures.push({
            source: 'gallery', retryable: false,
            reason: safeText(cause, '图库读取失败'),
            advice: '请稍后在图片工作室检查图库后重试',
          })
          return null
        }
      },
    })
  }
  if (options.web) {
    sources.push({
      source: 'web',
      load: async () => {
        try {
          return await fromWeb(subject, used, signal)
        } catch (cause) {
          signal.throwIfAborted()
          failures.push({
            source: 'web', retryable: false,
            reason: safeText(cause, '联网配图检索失败'),
            advice: '请检查网络连接后重试，或改用其他许可素材来源',
          })
          return null
        }
      },
    })
  }
  for (const { source, load } of sources) {
    let result
    try {
      result = await untilPaused(load(), signal)
    } catch (cause) {
      // 可选来源失败只影响该来源，暂停时则必须阻止后续来源继续发请求。
      signal.throwIfAborted()
      if (source !== 'generate') {
        failures.push({
          source, retryable: false,
          reason: safeText(cause, '图片来源处理失败'),
          advice: '请检查该来源配置后重试',
        })
      }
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
