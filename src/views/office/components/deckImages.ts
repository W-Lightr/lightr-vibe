// 给 LLM 规划的 DeckSpec 自动配图：按 imageQuery 检索 → 选图 → 下载 → 写回。
// 只处理 cover / content（模板里有固定图位），最多 4 张，避免草稿体积失控；
// 任何一步失败都只计入 failed，不阻断整份演示的生成。
import { fetchImage, searchImages, type ImageHit } from '../../../services/imageService'
import { lightrAgentService } from '../../../services/lightrAgentService'
import type { DeckSpec, SlideContentLayout, SlideSpec } from './deckTemplates'

const IMAGE_KINDS = new Set<SlideSpec['kind']>(['cover', 'content'])
const MAX_IMAGES = 4
const SEARCH_COUNT = 10

export interface DeckImageProgress {
  index: number
  total: number
  title: string
}

export interface DeckImageResult {
  spec: DeckSpec
  attached: number
  failed: number
}

function scoreHit(hit: ImageHit, layout?: SlideContentLayout): number {
  const width = hit.width || 0
  const height = hit.height || 0
  const ratio = height > 0 ? width / height : 1
  let score = Math.min(width || 640, 1600)

  if (layout === 'image-full') {
    // 右侧整栏：偏竖图
    if (ratio >= 0.55 && ratio <= 0.85) score += 600
    else if (ratio >= 0.9 && ratio <= 1.4) score += 200
    if (ratio > 1.8) score -= 600
  } else if (layout === 'image-left' || layout === 'image-right') {
    // 侧边卡片：方图/略竖最好
    if (ratio >= 0.7 && ratio <= 1.4) score += 500
    if (ratio < 0.5 || ratio > 2.2) score -= 500
  } else {
    if (ratio >= 1.2 && ratio <= 2.1) score += 500
    if (ratio < 0.6 || ratio > 2.8) score -= 800
  }
  return score
}

function creditOf(hit: ImageHit): string {
  const owner = [hit.author, hit.source || hit.provider].filter(Boolean).join(' / ')
  if (!owner) return hit.license || '来源见备注'
  return hit.license ? `${owner} · ${hit.license}` : owner
}

/** 从结果里挑一张最合适的：横图、宽度大、同一批未用过。 */
export function pickBestImage(
  hits: ImageHit[],
  exclude?: Set<string>,
  layout?: SlideContentLayout,
): ImageHit | null {
  const best = hits
    .filter((hit) => hit.thumbUrl || hit.url)
    .filter((hit) => !exclude?.has(hit.thumbUrl || hit.url))
    .sort((a, b) => scoreHit(b, layout) - scoreHit(a, layout))[0]
  return best ?? null
}

/** 署名文本：作者 / 来源 · 授权。 */
export function imageCreditOf(hit: ImageHit): string {
  return creditOf(hit)
}

/**
 * 把当前页标题/要点交给一次性补全，得到 2–5 个英文检索词。
 * 返回空串表示模型没给出可用关键词（调用方回退到标题或放弃）。
 */
export async function suggestImageQuery(text: string): Promise<string> {
  const completion = await lightrAgentService.complete({
    system: '你只输出 2–5 个英文单词的图片检索关键词，不要引号、编号、标点或解释。',
    prompt: `根据下面的幻灯片内容，给出最适合配一张真实照片的英文检索词：\n${text.slice(0, 500)}`,
    maxTokens: 700,
    temperature: 0.2,
  })
  const firstLine =
    completion.text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  const cleaned = firstLine
    .replace(/^["'`“”]+|["'`“”]+$/g, '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length < 3 || !/[a-zA-Z]/.test(cleaned)) return ''
  return cleaned.slice(0, 60)
}

/**
 * 为封面/正文页补齐配图。检索结果按同一 query 复用，图片按 URL 去重；
 * 找不到或下载失败时不写 imageSrc，渲染层会保留原来的占位排版。
 */
export async function attachDeckImages(
  spec: DeckSpec,
  onProgress?: (progress: DeckImageProgress) => void,
): Promise<DeckImageResult> {
  const targets = spec.pages
    .filter((page) => IMAGE_KINDS.has(page.kind) && !!page.imageQuery?.trim() && !page.imageSrc)
    .slice(0, MAX_IMAGES)
  const searchCache = new Map<string, ImageHit[]>()
  const usedUrls = new Set<string>()
  let attached = 0
  let failed = 0

  for (const [index, page] of targets.entries()) {
    onProgress?.({ index, total: targets.length, title: page.title })
    const query = page.imageQuery!.trim()
    try {
      let hits = searchCache.get(query)
      if (!hits) {
        hits = await searchImages(query, SEARCH_COUNT)
        searchCache.set(query, hits)
      }
      const best = pickBestImage(hits, usedUrls, page.layout)
      if (!best) {
        failed += 1
        continue
      }
      const image = await fetchImage(best.thumbUrl || best.url)
      page.imageSrc = image.dataUrl
      page.imageCredit = imageCreditOf(best)
      usedUrls.add(best.thumbUrl || best.url)
      attached += 1
    } catch {
      failed += 1
    }
  }

  return { spec, attached, failed }
}
