// R5 视觉审查：单页截图与全套缩略图渲染、非破坏性规则检查（遮挡/对比度/构图重复/溢出）、
// 仅作用于目标页的局部修复，以及显式授权且模型支持视觉时的受限视觉复核（最多 1 轮集中修复）。
// 规则检查与修复核心不依赖 DOM / Tauri，可在 Node 测试中直接验证；未使用视觉模型时绝不声称已完成截图审查。
import type {
  SlideChartElement,
  SlideChartSeries,
  SlideImageElement,
  SlidePage,
  SlideShapeElement,
  SlideSmartArtElement,
  SlideTableElement,
  SlideTextElement,
} from '../../../types/office'
import type {
  DeckReviewReport,
  DeckDesignState,
  ReviewIssueKind,
  SlideReviewIssue,
  SlideReviewSnapshot,
} from '../../../types/slideDesign'
import type { DeckSpec, SlideSpec } from './deckTemplates.ts'
import { chartLayout, type ChartText } from './chartModel.ts'
import { smartartLayout } from './smartartModel.ts'
import { orderedAssets } from './slideAssets.ts'
import { compositeOver, contrastRatioHex, ensureContrast, hexAlpha } from './slideColor.ts'
import { compileTemplatePage, LAYOUT_ASSETS } from './pptMaster.ts'
import { measureTextHeight } from './slideQc.ts'
import { planSlideVisuals } from './slideVisualPlan.ts'
import type { MediaOptions } from './slideMedia'
import type { SlideTheme } from './slideTheme.ts'
import type { LightrAgentSettings, LightrCompletion, LightrCompletionRequest } from '../../../types/lightrAgent'

export const REVIEW_RULE_SCOPE = [
  '文字之间重叠与文字遮挡图表/表格/流程',
  '画布越界与文本溢出',
  '合成背景（含半透明蒙版与压图区域）文字对比度',
  '跨页构图重复度与外部图片异常引用',
]

export const RULE_ONLY_NOTE = '仅完成本地规则检查（遮挡、对比度、构图重复、溢出），未进行视觉模型截图审查。'

const MAX_VISION_REPAIR_ROUNDS = 1
const MAX_VISION_IMAGES = 8
const MAX_VISION_CALLS = 2

type MeasureFn = (el: SlideTextElement) => number

interface Rect { x: number; y: number; w: number; h: number }

function rectOf(el: SlideTextElement, measure: MeasureFn): Rect {
  return { x: el.x, y: el.y, w: el.width, h: measure(el) }
}

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

function overlapRatio(a: Rect, b: Rect): number {
  const minArea = Math.min(a.w * a.h, b.w * b.h)
  return minArea > 0 ? overlapArea(a, b) / minArea : 0
}

function isDecorativeText(el: SlideTextElement): boolean {
  return el.fontSize >= 80 || /^[“”"'‘’…·—–·.\s]+$/.test(el.text.trim())
}

/** 计算文字框下方背景：纯色与半透明形状按 z 序 alpha 合成；压图区域按亮/暗两端合成做保守最坏对比度。 */
export function effectiveBackdropForText(page: SlidePage, el: SlideTextElement): { solid: string; hasUncoveredPhoto: boolean; lightWorst: string; darkWorst: string } {
  let bg = page.background ?? '#FFFFFF'
  let lightBg = bg
  let darkBg = bg
  let photoUncovered = false
  const rect = { x: el.x, y: el.y, w: el.width, h: Math.max(el.fontSize, el.fontSize * 1.2) }
  const area = Math.max(1, rect.w * rect.h)
  for (const { kind, item } of orderedAssets(page)) {
    const r: Rect = { x: item.x, y: item.y, w: item.width, h: item.height }
    const cover = overlapArea(rect, r) / area
    if (cover < 0.5) continue
    if (kind === 'table' || kind === 'chart' || kind === 'smartart') {
      const fill = kind === 'chart' ? (item as SlideChartElement).background ?? page.background ?? '#FFFFFF' : (item as SlideTableElement).fill ?? '#FFFFFF'
      bg = compositeOver(fill, 1, bg)
      lightBg = compositeOver(fill, 1, '#FFFFFF')
      darkBg = compositeOver(fill, 1, '#FFFFFF')
      photoUncovered = false
      continue
    }
    if ('kind' in item && item.kind === 'line') continue
    if (kind === 'image') {
      const opacity = (item as SlideImageElement).opacity ?? 1
      lightBg = compositeOver('#808080', opacity, lightBg)
      darkBg = compositeOver('#808080', opacity, darkBg)
      // 图片真实像素可能很亮也可能很暗，亮端/暗端分别表示后续叠层在极端照片亮度下的合成结果
      lightBg = '#FFFFFF'
      darkBg = '#1A1A1A'
      photoUncovered = true
      continue
    }
    const shape = item as SlideShapeElement
    if (shape.fill === 'transparent' || shape.fill === 'none') continue
    const alpha = (shape.opacity ?? 1) * hexAlpha(shape.fill)
    bg = compositeOver(shape.fill, alpha, bg)
    lightBg = compositeOver(shape.fill, alpha, lightBg)
    darkBg = compositeOver(shape.fill, alpha, darkBg)
    if (alpha >= 0.98) {
      photoUncovered = false
      bg = shape.fill
      lightBg = shape.fill
      darkBg = shape.fill
    }
  }
  return { solid: bg, hasUncoveredPhoto: photoUncovered, lightWorst: lightBg, darkWorst: darkBg }
}

function textThreshold(el: SlideTextElement): number {
  return el.fontSize >= 24 || (el.bold && el.fontSize >= 19) ? 3 : 4.5
}

/** 版式构图签名：用于跨页构图重复检测（同时支持带模板元数据的页面与外部注入的无元数据页面）。 */
export function compositionSignature(page: SlidePage): string {
  const titleEl = page.elements.find(e => e.fontSize >= 24 && e.text.trim()) ?? page.elements[0]
  let titlePos = 'none'
  if (titleEl) {
    const xRatio = titleEl.x / 960
    const yRatio = titleEl.y / 540
    titlePos = `${yRatio < 0.25 ? 'top' : yRatio > 0.62 ? 'bottom' : 'mid'}-${xRatio < 0.22 ? 'left' : xRatio > 0.5 ? 'right' : 'center'}`
  }
  const images = page.images ?? []
  let mediaPos = 'none'
  if (images.length >= 3) mediaPos = 'multi'
  else if (images.length >= 1) {
    const im = images[0]
    if (im.width >= 900 && im.height >= 500) mediaPos = 'full-bleed'
    else if (im.x < 200) mediaPos = 'left'
    else if (im.x > 420) mediaPos = 'right'
    else mediaPos = 'center'
  }
  const cards = (page.shapes ?? []).filter(s => (s.kind === 'rect' || s.kind === 'roundRect') &&
    s.width >= 140 && s.width <= 480 && s.height >= 90 && s.height <= 520).length
  const data = (page.charts?.length ?? 0) > 0 ? 'chart' : (page.tables?.length ?? 0) > 0 ? 'table' : (page.smartarts?.length ?? 0) > 0 ? 'smartart' : 'none'
  if (page.design?.layoutFamily) {
    return `tpl:${page.design.layoutFamily}|pos:${titlePos}|data:${data}`
  }
  return `pos:${titlePos}|media:${mediaPos}|cards:${Math.min(cards, 4)}|data:${data}`
}

function pushIssue(
  issues: SlideReviewIssue[], page: SlidePage, pageNumber: number,
  kind: ReviewIssueKind, severity: 'error' | 'warning', message: string, targetIds?: string[], source: 'rule' | 'vision' = 'rule',
) {
  issues.push({ pageNumber, pageId: page.id, kind, severity, message, ...(targetIds ? { targetIds } : {}), source })
}

function inspectSinglePage(page: SlidePage, pageNumber: number, measure: MeasureFn, issues: SlideReviewIssue[]): void {
  for (const image of page.images ?? []) {
    if (!/^data:image\/(png|jpe?g|webp|gif|bmp);base64,/i.test(image.src) && !/^data:image\/svg\+xml[;,]/i.test(image.src)) {
      pushIssue(issues, page, pageNumber, 'asset', 'error', `第 ${pageNumber} 页「${page.title}」包含未内嵌或外部图片引用`, [image.id])
    }
  }

  for (const el of page.elements) {
    if (!el.text.trim()) continue
    const rect = rectOf(el, measure)
    if (el.x < -2 || el.y < -2 || rect.x + rect.w > 962 || rect.y + rect.h > 544) {
      pushIssue(issues, page, pageNumber, 'off-canvas', 'error', `第 ${pageNumber} 页「${page.title}」文本超出画布边界「${el.text.slice(0, 10)}」`, [el.id])
    } else if (!isDecorativeText(el) && el.y + measure(el) > 532) {
      pushIssue(issues, page, pageNumber, 'overflow', 'error', `第 ${pageNumber} 页「${page.title}」文本溢出底部「${el.text.slice(0, 10)}」`, [el.id])
    }

    for (const { kind, item } of orderedAssets(page)) {
      if (kind !== 'chart' && kind !== 'table' && kind !== 'smartart') continue
      const r = overlapRatio(rect, { x: item.x, y: item.y, w: item.width, h: item.height })
      if (r > 0.12) {
        const label = kind === 'chart' ? '图表' : kind === 'table' ? '表格' : '流程图'
        pushIssue(issues, page, pageNumber, 'occlusion', r > 0.25 ? 'error' : 'warning', `第 ${pageNumber} 页「${page.title}」文字遮挡${label}「${el.text.slice(0, 10)}」（重叠 ${Math.round(r * 100)}%）`, [el.id, item.id])
      }
    }

    // 规则线穿过正文（ppt-master rule_crosses_text）
    for (const shape of page.shapes ?? []) {
      const isThinLine = shape.kind === 'line' || (shape.kind === 'rect' && shape.height <= 5)
      if (!isThinLine) continue
      const lineY = shape.kind === 'line' ? shape.y + shape.height / 2 : shape.y + shape.height / 2
      const horizOverlap = Math.min(rect.x + rect.w, shape.x + shape.width) - Math.max(rect.x, shape.x)
      if (horizOverlap > rect.w * 0.4 && lineY > rect.y + el.fontSize * 0.25 && lineY < rect.y + rect.h - el.fontSize * 0.3) {
        pushIssue(issues, page, pageNumber, 'occlusion', 'warning', `第 ${pageNumber} 页「${page.title}」分隔线穿过文字「${el.text.slice(0, 10)}」`, [el.id, shape.id])
      }
    }

    if (!isDecorativeText(el)) {
      const backdrop = effectiveBackdropForText(page, el)
      const threshold = textThreshold(el)
      if (backdrop.hasUncoveredPhoto) {
        const rLight = contrastRatioHex(el.fill, backdrop.lightWorst)
        const rDark = contrastRatioHex(el.fill, backdrop.darkWorst)
        const worst = Math.min(rLight, rDark)
        if (worst < threshold) {
          pushIssue(issues, page, pageNumber, 'contrast', 'error', `第 ${pageNumber} 页「${page.title}」压图文字缺少足够蒙版保护，最不利对比度 ${worst.toFixed(1)}:1（低于 ${threshold}:1）「${el.text.slice(0, 10)}」`, [el.id])
        }
      } else {
        const ratio = contrastRatioHex(el.fill, backdrop.solid)
        if (ratio < threshold) {
          pushIssue(issues, page, pageNumber, 'contrast', ratio < 2.4 ? 'error' : 'warning', `第 ${pageNumber} 页「${page.title}」文字对比度偏低（${ratio.toFixed(1)}:1，要求 ≥${threshold}:1）「${el.text.slice(0, 10)}」`, [el.id])
        }
      }
    }
  }

  for (let i = 0; i < page.elements.length; i++) {
    for (let j = i + 1; j < page.elements.length; j++) {
      const a = page.elements[i]
      const b = page.elements[j]
      if (isDecorativeText(a) || isDecorativeText(b) || !a.text.trim() || !b.text.trim()) continue
      const r = overlapRatio(rectOf(a, measure), rectOf(b, measure))
      if (r > 0.12) {
        pushIssue(issues, page, pageNumber, 'occlusion', r > 0.3 ? 'error' : 'warning', `第 ${pageNumber} 页「${page.title}」文字遮挡/重叠「${a.text.slice(0, 8)} / ${b.text.slice(0, 8)}」（${Math.round(r * 100)}%）`, [a.id, b.id])
      }
    }
  }
}

/** 非破坏性整套视觉规则检查：不修改传入 pages，按 1-based 具体页码报告问题。 */
export function reviewDeckVisuals(
  pages: SlidePage[],
  options: { measure?: MeasureFn; checkRepetition?: boolean } = {},
): DeckReviewReport {
  const measure = options.measure ?? measureTextHeight
  const issues: SlideReviewIssue[] = []
  for (const [index, page] of pages.entries()) inspectSinglePage(page, index + 1, measure, issues)

  if (options.checkRepetition !== false && pages.length >= 3) {
    // 1) 连续 >=3 页同构图
    let runStart = 0
    for (let i = 1; i <= pages.length; i++) {
      if (i < pages.length && compositionSignature(pages[i]) === compositionSignature(pages[runStart])) continue
      const runLen = i - runStart
      if (runLen >= 3) {
        const pagesInRun = Array.from({ length: runLen }, (_, k) => runStart + k + 1)
        const label = pagesInRun.map(n => `第 ${n} 页`).join('、')
        for (const pageNo of pagesInRun) {
          pushIssue(issues, pages[pageNo - 1], pageNo, 'repetition', 'warning', `${label}构图过度重复（连续 ${runLen} 页相同构图族 ${pages[runStart].design?.layoutFamily ?? compositionSignature(pages[runStart])}）`)
        }
      }
      runStart = i
    }
    // 2) 非连续但全稿占比过高（>=60% 且 >=4 页同一构图签名）
    const groups = new Map<string, number[]>()
    for (const [i, page] of pages.entries()) {
      const sig = compositionSignature(page)
      groups.set(sig, [...(groups.get(sig) ?? []), i + 1])
    }
    const alreadyFlagged = new Set(issues.filter(i => i.kind === 'repetition').map(i => i.pageNumber))
    for (const groupPages of groups.values()) {
      if (groupPages.length < 4 || groupPages.length < Math.ceil(pages.length * 0.6)) continue
      const unflagged = groupPages.filter(n => !alreadyFlagged.has(n))
      if (!unflagged.length) continue
      const label = unflagged.map(n => `第 ${n} 页`).join('、')
      for (const pageNo of unflagged) {
        pushIssue(issues, pages[pageNo - 1], pageNo, 'repetition', 'warning', `${label}与全套多页版式构图雷同（共 ${groupPages.length} 页）`)
      }
    }
  }

  const pageNumbers = [...new Set(issues.map(i => i.pageNumber))].sort((a, b) => a - b)
  return {
    pagesChecked: pages.length,
    pageNumbers,
    issues,
    ruleScope: [...REVIEW_RULE_SCOPE],
    screenshotCaptured: false,
    visualModelUsed: false,
    visualModelNote: RULE_ONLY_NOTE,
    rounds: 0,
    repairedPages: [],
    unresolvedPages: [...pageNumbers],
  }
}

// ---------- Canvas 2D 本地截图与全套缩略图渲染（不外发） ----------

function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
}

function drawWrappedText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, fontSize: number, align: string): void {
  const tx = align === 'center' ? x + width / 2 : align === 'right' ? x + width : x
  ctx.textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : 'left'
  ctx.textBaseline = 'alphabetic'
  let lineY = y + fontSize
  for (const paragraph of text.split('\n')) {
    let current = ''
    for (const ch of paragraph) {
      const next = current + ch
      if (current && ctx.measureText(next).width > width) {
        ctx.fillText(current, tx, lineY)
        lineY += fontSize * 1.25
        current = ch
      } else {
        current = next
      }
    }
    ctx.fillText(current, tx, lineY)
    lineY += fontSize * 1.25
  }
}

function drawChartPrimitives(ctx: CanvasRenderingContext2D, chart: SlideChartElement): void {
  const layout = chartLayout(chart)
  ctx.save()
  ctx.fillStyle = layout.background.fill || '#FFFFFF'
  ctx.fillRect(0, 0, layout.width, layout.height)
  ctx.strokeStyle = layout.grid[0]?.stroke || '#E5E7EB'
  ctx.lineWidth = 1
  for (const g of layout.grid) {
    if (g.points.length < 4) continue
    ctx.beginPath()
    ctx.moveTo(g.points[0], g.points[1])
    ctx.lineTo(g.points[2], g.points[3])
    ctx.stroke()
  }
  for (const bar of layout.bars) {
    ctx.fillStyle = bar.fill
    ctx.fillRect(bar.x, bar.y, bar.width, bar.height)
  }
  for (const line of layout.seriesLines) {
    if (line.points.length < 4) continue
    ctx.strokeStyle = line.stroke
    ctx.lineWidth = line.strokeWidth
    ctx.beginPath()
    ctx.moveTo(line.points[0], line.points[1])
    for (let i = 2; i + 1 < line.points.length; i += 2) ctx.lineTo(line.points[i], line.points[i + 1])
    ctx.stroke()
  }
  for (const wedge of layout.wedges) {
    const start = (wedge.rotation * Math.PI) / 180
    const end = ((wedge.rotation + wedge.angle) * Math.PI) / 180
    ctx.fillStyle = wedge.fill
    ctx.beginPath()
    ctx.moveTo(wedge.x, wedge.y)
    ctx.arc(wedge.x, wedge.y, wedge.radius, start, end)
    ctx.closePath()
    ctx.fill()
  }
  for (const sw of layout.legendSwatches) {
    ctx.fillStyle = sw.fill
    ctx.fillRect(sw.x, sw.y, sw.width, sw.height)
  }
  for (const t of layout.texts as ChartText[]) {
    ctx.font = `${t.bold ? 'bold ' : ''}${t.fontSize}px Arial, "Microsoft YaHei", sans-serif`
    ctx.fillStyle = t.fill
    ctx.textBaseline = 'top'
    const tx = t.align === 'center' && t.width ? t.x + t.width / 2 : t.align === 'right' && t.width ? t.x + t.width : t.x
    ctx.textAlign = t.align ?? 'left'
    ctx.fillText(t.text, tx, t.y)
  }
  ctx.restore()
}

function drawSmartArtPrimitives(ctx: CanvasRenderingContext2D, element: SlideSmartArtElement): void {
  const layout = smartartLayout(element)
  for (const r of layout.rects) {
    ctx.fillStyle = r.fill
    roundedRectPath(ctx, r.x, r.y, r.width, r.height, r.radius)
    ctx.fill()
    if (r.stroke) {
      ctx.strokeStyle = r.stroke
      ctx.lineWidth = r.strokeWidth ?? 1
      ctx.stroke()
    }
  }
  ctx.strokeStyle = layout.lines[0]?.stroke || '#94A3B8'
  for (const l of layout.lines) {
    if (l.points.length < 4) continue
    ctx.beginPath()
    ctx.moveTo(l.points[0], l.points[1])
    for (let i = 2; i + 1 < l.points.length; i += 2) ctx.lineTo(l.points[i], l.points[i + 1])
    ctx.stroke()
  }
  for (const t of layout.texts) {
    ctx.font = `${t.bold ? 'bold ' : ''}${t.fontSize}px Arial, "Microsoft YaHei", sans-serif`
    ctx.fillStyle = t.fill
    drawWrappedText(ctx, t.text, t.x, t.y, t.width, t.fontSize, t.align ?? 'left')
  }
}

const imageLoadCache = new Map<string, Promise<HTMLImageElement>>()

function loadBitmap(src: string): Promise<HTMLImageElement> {
  const cached = imageLoadCache.get(src)
  if (cached) return cached
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片解码失败'))
    img.src = src
  })
  imageLoadCache.set(src, promise)
  promise.catch(() => imageLoadCache.delete(src))
  return promise
}

/** 将单页渲染到给定 Canvas（960×540 逻辑比例），用于本地截图、视觉复核输入与降级前留档。 */
export async function renderSlideToCanvas(page: SlidePage, canvas: HTMLCanvasElement): Promise<void> {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持 Canvas 2D 截图渲染')
  const scale = canvas.width / 960
  ctx.save()
  ctx.scale(scale, scale)
  ctx.fillStyle = page.background || '#FFFFFF'
  ctx.fillRect(0, 0, 960, 540)

  for (const asset of orderedAssets(page)) {
    if (asset.kind === 'shape') {
      const shape = asset.item as SlideShapeElement
      ctx.save()
      ctx.globalAlpha = shape.opacity ?? 1
      if (shape.kind === 'line') {
        ctx.strokeStyle = shape.stroke || shape.fill
        ctx.lineWidth = shape.strokeWidth ?? 2
        ctx.beginPath()
        ctx.moveTo(shape.x, shape.y + shape.height / 2)
        ctx.lineTo(shape.x + shape.width, shape.y + shape.height / 2)
        ctx.stroke()
      } else {
        if (shape.kind === 'ellipse') {
          ctx.beginPath()
          ctx.ellipse(shape.x + shape.width / 2, shape.y + shape.height / 2, Math.max(0.5, shape.width / 2), Math.max(0.5, shape.height / 2), 0, 0, Math.PI * 2)
        } else {
          roundedRectPath(ctx, shape.x, shape.y, shape.width, shape.height, shape.kind === 'roundRect' ? shape.radius ?? 12 : 0)
        }
        if (shape.fill && shape.fill !== 'transparent') {
          ctx.fillStyle = shape.fill
          ctx.fill()
        }
        if (shape.stroke) {
          ctx.strokeStyle = shape.stroke
          ctx.lineWidth = shape.strokeWidth ?? 1
          ctx.stroke()
        }
      }
      ctx.restore()
    } else if (asset.kind === 'image') {
      const image = asset.item as SlideImageElement
      try {
        const bitmap = await loadBitmap(image.src)
        ctx.save()
        ctx.globalAlpha = image.opacity ?? 1
        if (image.fit === 'contain') {
          const s = Math.min(image.width / bitmap.naturalWidth, image.height / bitmap.naturalHeight)
          const dw = bitmap.naturalWidth * s
          const dh = bitmap.naturalHeight * s
          ctx.drawImage(bitmap, image.x + (image.width - dw) / 2, image.y + (image.height - dh) / 2, dw, dh)
        } else {
          const s = Math.max(image.width / bitmap.naturalWidth, image.height / bitmap.naturalHeight)
          const sw = image.width / s
          const sh = image.height / s
          ctx.drawImage(bitmap, (bitmap.naturalWidth - sw) / 2, (bitmap.naturalHeight - sh) / 2, sw, sh, image.x, image.y, image.width, image.height)
        }
        ctx.restore()
      } catch {
        // 单图加载失败不阻断整套截图，规则检查已报告资源异常。
      }
    } else if (asset.kind === 'table') {
      const table = asset.item as SlideTableElement
      ctx.save()
      const colW = table.width / Math.max(1, table.cols)
      const rowH = table.height / Math.max(1, table.rows)
      for (let r = 0; r < table.rows; r++) {
        const isHeader = Boolean(table.header) && r === 0
        for (let c = 0; c < table.cols; c++) {
          ctx.fillStyle = isHeader ? table.headerFill ?? '#E2E8F0' : table.fill ?? '#FFFFFF'
          ctx.fillRect(table.x + c * colW, table.y + r * rowH, colW, rowH)
          ctx.strokeStyle = table.borderColor ?? '#D5DAE1'
          ctx.lineWidth = 1
          ctx.strokeRect(table.x + c * colW, table.y + r * rowH, colW, rowH)
          ctx.fillStyle = isHeader ? table.headerTextColor ?? table.textColor ?? '#1F2328' : table.textColor ?? '#1F2328'
          ctx.font = `${isHeader ? 'bold ' : ''}${table.fontSize ?? 14}px Arial, "Microsoft YaHei", sans-serif`
          const text = table.cells[r]?.[c] ?? ''
          ctx.fillText(text.slice(0, 24), table.x + c * colW + 6, table.y + r * rowH + rowH / 2 + (table.fontSize ?? 14) * 0.35, colW - 10)
        }
      }
      ctx.restore()
    } else if (asset.kind === 'chart') {
      const chart = asset.item as SlideChartElement
      ctx.save()
      ctx.translate(chart.x, chart.y)
      drawChartPrimitives(ctx, chart)
      ctx.restore()
    } else if (asset.kind === 'smartart') {
      const sa = asset.item as SlideSmartArtElement
      ctx.save()
      ctx.translate(sa.x, sa.y)
      drawSmartArtPrimitives(ctx, sa)
      ctx.restore()
    }
  }

  for (const el of page.elements) {
    ctx.save()
    ctx.font = `${el.italic ? 'italic ' : ''}${el.bold ? 'bold ' : ''}${el.fontSize}px ${el.fontFamily || '"Microsoft YaHei", Arial, sans-serif'}`
    ctx.fillStyle = el.fill
    drawWrappedText(ctx, el.text, el.x, el.y, el.width, el.fontSize, el.align ?? 'left')
    ctx.restore()
  }
  ctx.restore()
}

/** 生成单页小缩略图与带页码标注的全套缩略图拼版；无 DOM 时返回 captured:false，绝不伪造截图状态。 */
export async function captureDeckScreenshots(
  pages: SlidePage[],
  options: { fullPageNumbers?: number[] } = {},
): Promise<{ snapshot: SlideReviewSnapshot; fullPngs: Map<string, string>; blankSuspectPages: number[] }> {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return { snapshot: { captured: false, thumbnails: [] }, fullPngs: new Map(), blankSuspectPages: [] }
  }
  const thumbnails: SlideReviewSnapshot['thumbnails'] = []
  const fullPngs = new Map<string, string>()
  const fullSet = new Set(options.fullPageNumbers ?? [])
  const fullCanvases: HTMLCanvasElement[] = []
  const blankSuspectPages: number[] = []

  try {
    for (const [index, page] of pages.entries()) {
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 270
      await renderSlideToCanvas(page, canvas)
      // 简单像素采样：检测整页纯色疑似空白渲染（本地规则信号）
      try {
        const ctx = canvas.getContext('2d')
        if (ctx) {
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
          const first = [data[0], data[1], data[2]]
          let diff = 0
          for (let p = 4; p < data.length; p += 64) {
            if (Math.abs(data[p] - first[0]) + Math.abs(data[p + 1] - first[1]) + Math.abs(data[p + 2] - first[2]) > 18) diff++
          }
          if (diff === 0 && (page.elements.some(e => e.text.trim()) || (page.images?.length ?? 0) > 0)) blankSuspectPages.push(index + 1)
        }
      } catch {
        // getImageData 受限时跳过像素启发式，不影响几何规则检查
      }
      thumbnails.push({ pageId: page.id, pageNumber: index + 1, dataUrl: canvas.toDataURL('image/jpeg', 0.72) })
      fullCanvases.push(canvas)

      if (fullSet.has(index + 1)) {
        const full = document.createElement('canvas')
        full.width = 960
        full.height = 540
        await renderSlideToCanvas(page, full)
        fullPngs.set(page.id, full.toDataURL('image/png'))
      }
    }

    // 全套缩略图拼版（3 列网格 + 页码标签），供视觉模型一次看全稿节奏
    const cols = 3
    const cellW = 320
    const cellH = 180
    const labelH = 24
    const rows = Math.max(1, Math.ceil(fullCanvases.length / cols))
    const sheet = document.createElement('canvas')
    sheet.width = cols * (cellW + 12) + 12
    sheet.height = rows * (cellH + labelH + 12) + 12
    const sctx = sheet.getContext('2d')
    let contactSheet: string | undefined
    if (sctx && fullCanvases.length) {
      sctx.fillStyle = '#E5E7EB'
      sctx.fillRect(0, 0, sheet.width, sheet.height)
      for (const [index, thumb] of fullCanvases.entries()) {
        const col = index % cols
        const row = Math.floor(index / cols)
        const x = 12 + col * (cellW + 12)
        const y = 12 + row * (cellH + labelH + 12)
        sctx.fillStyle = '#111827'
        sctx.font = 'bold 14px sans-serif'
        sctx.textAlign = 'left'
        sctx.textBaseline = 'top'
        sctx.fillText(`第 ${index + 1} 页`, x + 4, y + 4)
        sctx.drawImage(thumb, x, y + labelH, cellW, cellH)
      }
      contactSheet = sheet.toDataURL('image/jpeg', 0.8)
    }
    return { snapshot: { captured: true, thumbnails, contactSheet }, fullPngs, blankSuspectPages }
  } catch {
    return { snapshot: { captured: false, thumbnails }, fullPngs, blankSuspectPages }
  }
}

// ---------- 仅作用于目标页的修复（保留非目标页引用与手工文本） ----------

function cleanLineKey(text: string): string {
  return text.replace(/^[•·●▪*\-–—\s]+/u, '').replace(/\s+/g, '')
}

function manualExtraTexts(original: SlidePage, rebuilt: SlidePage): SlideTextElement[] {
  const rebuiltCorpus = rebuilt.elements.map(e => cleanLineKey(e.text)).join('|')
  const kept: SlideTextElement[] = []
  for (const el of original.elements) {
    const remaining = el.text.split('\n')
      .map(line => line.trim())
      .filter(line => {
        const key = cleanLineKey(line)
        if (!key) return false
        return !rebuiltCorpus.includes(key)
      })
    if (remaining.length) {
      kept.push({ ...el, id: `${el.id}-manual`, text: remaining.join('\n') })
    }
  }
  return kept
}

function avoidOverlapInColumn(page: SlidePage, targetId: string, measure: MeasureFn): SlidePage {
  const next: SlidePage = { ...page, elements: page.elements.map(e => ({ ...e })) }
  const idx = next.elements.findIndex(e => e.id === targetId)
  if (idx < 0) return next
  const el = next.elements[idx]
  // 在与同列其他文本/图表冲突时，尝试向右/下方安全区平移或微调字号，不改动文本内容
  const candidates: { dx: number; dy: number }[] = [
    { dx: 0, dy: 0 }, { dx: 0, dy: 24 }, { dx: 0, dy: -24 }, { dx: 0, dy: 48 }, { dx: 0, dy: -48 },
    { dx: 0, dy: 80 }, { dx: 0, dy: -80 }, { dx: 0, dy: 120 }, { dx: 0, dy: -120 },
    { dx: 120, dy: 0 }, { dx: -120, dy: 0 },
  ]
  let best = { x: el.x, y: el.y, score: Number.POSITIVE_INFINITY, fontSize: el.fontSize }
  const obstacles: { r: Rect; weight: number }[] = []
  for (const other of next.elements) {
    if (other.id === el.id) continue
    obstacles.push({ r: rectOf(other, measure), weight: 1 })
  }
  for (const { kind, item } of orderedAssets(next)) {
    if (kind === 'chart' || kind === 'table' || kind === 'smartart') {
      obstacles.push({ r: { x: item.x, y: item.y, w: item.width, h: item.height }, weight: 1.4 })
    }
  }
  for (const c of candidates) {
    for (const fs of [el.fontSize, Math.max(12, el.fontSize - 2)]) {
      const moved: SlideTextElement = { ...el, x: el.x + c.dx, y: el.y + c.dy, fontSize: fs }
      const rect = rectOf(moved, measure)
      let score = Math.abs(c.dx) * 0.4 + Math.abs(c.dy) + Math.abs(fs - el.fontSize) * 4
      for (const ob of obstacles) score += overlapArea(rect, ob.r) * 2 * ob.weight
      if (rect.x < 12 || rect.y < 12 || rect.x + rect.w > 948 || rect.y + rect.h > 530) score += 50_000
      if (score < best.score) best = { x: moved.x, y: moved.y, score, fontSize: fs }
    }
  }
  if (best.score < 200) {
    next.elements[idx] = { ...el, x: Math.round(best.x), y: Math.round(best.y), fontSize: Math.round(best.fontSize * 10) / 10 }
  }
  return next
}

/** 导出单元素避让定位，供局部重设计保留手工添加文本时避免压住新版式。 */
export function avoidOverlapForText(page: SlidePage, targetId: string, measure: MeasureFn = measureTextHeight): SlidePage {
  return avoidOverlapInColumn(page, targetId, measure)
}

export interface TargetRepairOptions {
  measure?: MeasureFn
  theme: SlideTheme
  spec?: DeckSpec | null
  design?: DeckDesignState | null
  media?: MediaOptions
  /** 视觉模型给出的目标页修复建议（仅辅助选择版式，不改变真实数据） */
  visionHints?: Record<number, string>
  avoidLayoutRefs?: string[]
}

function slideSpecFromPage(page: SlidePage, fallbackTitle: string): SlideSpec {
  const sorted = [...page.elements].sort((a, b) => a.y - b.y)
  const title = page.title || sorted[0]?.text.split('\n')[0] || fallbackTitle
  const bodyTexts = sorted.slice(1).map(e => e.text.replace(/^•\s*/gm, '').split('\n')).flat().map(s => s.trim()).filter(Boolean)
  return {
    kind: 'content',
    title: title.length > 60 ? title.slice(0, 60) : title,
    points: bodyTexts.length ? bodyTexts.slice(0, 8) : [title],
    subtitle: bodyTexts.slice(0, 2).join(' · ') || undefined,
    chart: page.charts?.[0] ? { type: page.charts[0].kind, categories: [...page.charts[0].categories], series: page.charts[0].series.map((s: SlideChartSeries) => ({ name: s.name, values: [...s.values] })) } : undefined,
    table: page.tables?.[0] ? { headers: [...(page.tables[0].cells[0] ?? [])], rows: page.tables[0].cells.slice(1).map(r => [...r]) } : undefined,
    smartart: page.smartarts?.[0] ? { type: page.smartarts[0].kind, nodes: page.smartarts[0].nodes.map(n => ({ ...n })) } : undefined,
  }
}

/**
 * 仅对 report.pageNumbers（1-based 目标页）做修复，非目标页保持原对象引用不变；
 * 每个目标页保持 page.id 稳定，冲突与手工保护由上层提交契约（expectedPage）再次校验。
 */
export async function repairReviewTargetPages(
  pages: SlidePage[],
  report: DeckReviewReport,
  options: TargetRepairOptions,
): Promise<SlidePage[]> {
  const measure = options.measure ?? measureTextHeight
  const targets = new Set(report.pageNumbers.filter(n => n >= 1 && n <= pages.length))
  if (!targets.size) return pages.slice()

  const nonTargetRefs = pages
    .map((p, i) => (targets.has(i + 1) ? null : p.design?.layoutRef ?? null))
    .filter((id): id is string => Boolean(id))
  const nonTargetFamilies = new Set(pages.filter((_, i) => !targets.has(i + 1)).map(p => p.design?.layoutFamily ?? compositionSignature(p)))
  const assignedRefs: string[] = [...(options.avoidLayoutRefs ?? []), ...nonTargetRefs]

  // 预规划目标页视觉方案，避免重复构图只换左右镜像。
  const targetItems = pages.map((p, i) => ({ p, spec: slideSpecFromPage(p, `第 ${i + 1} 页`) }))
  const baseDeckSpec: DeckSpec = options.spec
    ? { ...options.spec, theme: options.theme, pages: targetItems.filter(t => targets.has(targetItems.indexOf(t) + 1)).map(t => t.spec) }
    : {
        topic: options.design?.provenance.styleId || '演示', projectType: '', audience: '', focus: [],
        theme: options.theme, styleId: options.design?.style.styleId,
        pages: targetItems.filter((_, idx) => targets.has(idx + 1)).map(t => t.spec),
      }
  const basePlans = planSlideVisuals(baseDeckSpec, options.media ?? { svg: false, gallery: false, web: false, generate: false, density: 'medium' })

  const next = pages.slice()
  let targetOrdinal = 0
  for (let index = 0; index < pages.length; index++) {
    if (!targets.has(index + 1)) continue
    const original = pages[index]
    const pageReportIssues = report.issues.filter(i => i.pageNumber === index + 1)
    const hasRepetition = pageReportIssues.some(i => i.kind === 'repetition')

    let working = original
    if (hasRepetition || pageReportIssues.some(i => i.kind === 'asset')) {
      const item = slideSpecFromPage(original, original.title)
      // 选择不在 avoid/非目标页同族中的候选布局
      const avoidSet = new Set(assignedRefs.slice(-12))
      const candidate = LAYOUT_ASSETS.find(a =>
        item.chart ? a.chartSlots > 0 && !nonTargetFamilies.has(a.family) && !avoidSet.has(a.id)
          : item.table ? a.tableSlots > 0 && !nonTargetFamilies.has(a.family) && !avoidSet.has(a.id)
            : item.kind === 'comparison' ? (a.layoutKey === 'comparison' || a.layoutKey === 'two_content') && !avoidSet.has(a.id)
              : a.tags.includes('content') && a.pictureSlots === 0 && !nonTargetFamilies.has(a.family) && !avoidSet.has(a.id),
      ) ?? LAYOUT_ASSETS.find(a => a.layoutKey === 'two_content') ?? LAYOUT_ASSETS[0]
      if (candidate) {
        const basePlan = basePlans[targetOrdinal]
        const mergedPlan = basePlan
          ? { ...basePlan, layoutRef: candidate.id, layoutFamily: candidate.family, needsImage: false }
          : undefined
        try {
          const compiled = await compileTemplatePage({
            item,
            spec: baseDeckSpec,
            pageId: original.id,
            idPrefix: original.id,
            theme: options.theme,
            layoutRef: candidate.id,
            ...(mergedPlan ? { plan: mergedPlan } : {}),
            svgSource: original.design?.svgSource === 'agent-svg' ? 'composed-svg' : 'composed-svg',
          })
          const extras = manualExtraTexts(original, compiled.page)
          // 保留原有图片 credit 与用户备注（仅剔除旧版本机器写入的 ppt-master 横幅行，绝不删除用户自己写的“模板来源：”文字）
          compiled.page.notes = [compiled.page.notes, original.notes?.split('\n').filter(line => !/^\s*模板来源：\s*ppt-master\b/i.test(line)).join('\n')]
            .filter(Boolean).join('\n')
          // 追加在底部留白带的候选位置，随后由统一避让循环放到不重叠位置
          compiled.page.elements.push(...extras.map((e, k) => ({
            ...e, id: `${original.id}-keep-${k}`, y: Math.min(500 - k * 30, 480), x: 60, width: Math.min(840, e.width), fontSize: Math.min(16, e.fontSize),
          })))
          working = compiled.page
          assignedRefs.push(candidate.id)
          nonTargetFamilies.add(candidate.family) // 后续目标页也不再重复同一族
        } catch {
          working = original
        }
      }
    }

    // 对比度修复：对具体对比度问题元素（或全部低对比文字）调颜色至合成背景可读。
    const contrastIds = new Set(pageReportIssues.filter(i => i.kind === 'contrast').flatMap(i => i.targetIds ?? []))
    working = { ...working, elements: working.elements.map(el => ({ ...el })) }
    for (const el of working.elements) {
      if (contrastIds.size && !contrastIds.has(el.id)) continue
      if (!contrastIds.size && !pageReportIssues.some(i => i.kind === 'contrast')) continue
      const backdrop = effectiveBackdropForText(working, el)
      if (backdrop.hasUncoveredPhoto) {
        el.fill = '#FFFFFF'
      } else {
        el.fill = ensureContrast(el.fill, backdrop.solid, textThreshold(el) + 0.4)
      }
    }

    // 遮挡/溢出修复：只对问题文本做位置避让（不删改文字内容）。
    const occIds = new Set(pageReportIssues.filter(i => i.kind === 'occlusion' || i.kind === 'overflow' || i.kind === 'off-canvas').flatMap(i => i.targetIds ?? []))
    if (occIds.size) {
      let guard = 0
      let remainingOcc = true
      while (remainingOcc && guard < 8) {
        remainingOcc = false
        for (const id of occIds) {
          working = avoidOverlapInColumn(working, id, measure)
        }
        const check = reviewDeckVisuals([working], { measure, checkRepetition: false })
        remainingOcc = check.issues.some(i => i.kind === 'occlusion' || i.kind === 'overflow')
        if (remainingOcc) {
          // 仍未解时缩文字宽度或下移一行，最多 8 轮，不无限循环
          for (const el of working.elements) {
            if (!occIds.has(el.id)) continue
            el.fontSize = Math.max(12, el.fontSize - 1)
          }
        }
        guard += 1
      }
    }
    // 收尾复查（仅针对当前目标页）：若仍有遮挡/溢出则继续对涉及文本避让，不改非目标页。
    for (let pass = 0; pass < 4; pass++) {
      const check = reviewDeckVisuals([working], { measure, checkRepetition: false })
      const occTargets = check.issues.filter(i => i.kind === 'occlusion' || i.kind === 'overflow' || i.kind === 'off-canvas').flatMap(i => i.targetIds ?? [])
      const contrastTargets = check.issues.filter(i => i.kind === 'contrast').flatMap(i => i.targetIds ?? [])
      if (!occTargets.length && !contrastTargets.length) break
      for (const id of occTargets) working = avoidOverlapInColumn(working, id, measure)
      if (contrastTargets.length) {
        const ids = new Set(contrastTargets)
        working = { ...working, elements: working.elements.map(el => {
          if (!ids.has(el.id)) return el
          const bd = effectiveBackdropForText(working, el)
          return { ...el, fill: bd.hasUncoveredPhoto ? '#FFFFFF' : ensureContrast(el.fill, bd.solid, textThreshold(el) + 0.4) }
        }) }
      }
    }
    next[index] = working
    targetOrdinal += 1
  }
  return next
}

// ---------- 视觉模型门控与完整审查流程 ----------

export function modelSupportsVision(settings: LightrAgentSettings | null | undefined): boolean {
  if (!settings) return false
  const model = settings.model.trim()
  if (!model) return false
  const entry = settings.models.find(m => m.id.trim().toLowerCase() === model.toLowerCase())
  return entry?.supportsVision === true
}

export interface VisionReviewOptions {
  /** 显式用户授权（media.visionReview 或用户指令“用视觉模型审查”），默认 false */
  visionReview?: boolean
  theme: SlideTheme
  spec?: DeckSpec | null
  design?: DeckDesignState | null
  media?: MediaOptions
  signal?: AbortSignal
  /** 注入补全与设置通道以便测试；默认惰性加载 lightrAgentService */
  complete?: (req: LightrCompletionRequest) => Promise<LightrCompletion>
  loadSettings?: () => Promise<LightrAgentSettings>
  /** 捕获开关（默认 true；无 DOM 时自动降级为规则检查） */
  captureScreenshots?: boolean
  /** 将修复后的目标页原子写回文稿（带 expectedPage 冲突保护）。返回实际被接受写入的页码。 */
  commitRepaired?: (updates: { index: number; pageNumber: number; page: SlidePage; expectedPage: SlidePage }[]) => Promise<number[]>
}

export interface VisualReviewResult {
  pages: SlidePage[]
  report: DeckReviewReport
}

function extractJsonRecord(text: string): Record<string, unknown> | null {
  if (!text) return null
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    return null
  } catch {
    return null
  }
}

function withDeadline<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('视觉模型审查超时')), ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('已取消'))
    }
    if (signal?.aborted) {
      clearTimeout(timer)
      reject(new Error('已取消'))
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    work.then(v => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(v)
    }, err => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(err)
    })
  })
}

const VISION_REVIEW_SYSTEM = [
  '你是演示文稿视觉审查员。输入包含全套带页码缩略图拼版、部分问题页单页截图以及本地几何规则检查结果。',
  '只检查视觉问题：文字被遮挡或重叠、文字压在图表/表格上、对比度不足导致看不清、连续多页版式机械重复、明显留白失衡或图表难读。',
  '不要编造图片中看不到的事实，不要要求修改未提供的页。只输出 JSON：{"issues":[{"pageNumber":数字,"kind":"occlusion|contrast|repetition|overflow|other","severity":"error|warning","message":"简短具体问题","fixHint":"可选布局建议"}]}，没有问题输出 {"issues":[]}。',
].join('\n')

/**
 * 完整审查编排：本地规则检查 + 本地截图留档（有 DOM 时）→ 可选视觉模型复核 → 仅对问题目标页做一次集中修复 → 复查。
 * 截图永不默认外发：只有 options.visionReview === true 且服务端可核验模型 supportsVision === true 且截图实际生成时才外发。
 */
export async function runVisualReview(inputPages: SlidePage[], options: VisionReviewOptions): Promise<VisualReviewResult> {
  // 浅拷贝数组即可：repairReviewTargetPages 只会替换被修复的目标页槽位，不原地修改任何页面元素，非目标页保持原对象引用。
  let currentPages = inputPages.slice()
  const beforeCapture = options.captureScreenshots !== false
    ? await captureDeckScreenshots(currentPages, { fullPageNumbers: [] })
    : { snapshot: { captured: false, thumbnails: [] } as SlideReviewSnapshot, fullPngs: new Map<string, string>(), blankSuspectPages: [] }

  let report = reviewDeckVisuals(currentPages)
  for (const bn of beforeCapture.blankSuspectPages) {
    const page = currentPages[bn - 1]
    if (page) report.issues.push({ pageNumber: bn, pageId: page.id, kind: 'occlusion', severity: 'warning', message: `第 ${bn} 页渲染后疑似纯色空白，建议检查图层`, source: 'rule' })
  }

  const visionRequested = Boolean(options.visionReview)
  let visionUsed = false
  let visionCalls = 0
  let visionNote = RULE_ONLY_NOTE
  const visionHints: Record<number, string> = {}

  if (visionRequested) {
    if (options.signal?.aborted) throw new Error('已取消')
    const loadSettings = options.loadSettings ?? (async () => {
      const { lightrAgentService } = await import('../../../services/lightrAgentService.ts')
      return lightrAgentService.get()
    })
    let settings: LightrAgentSettings | null = null
    try {
      settings = await loadSettings()
    } catch {
      settings = null
    }
    if (!modelSupportsVision(settings)) {
      visionNote = '已请求视觉模型复核，但当前模型未在设置中勾选「支持图片」；未发送任何截图，' + RULE_ONLY_NOTE
    } else if (!beforeCapture.snapshot.captured || !beforeCapture.snapshot.contactSheet) {
      visionNote = '已请求视觉模型复核，但本地截图渲染不可用（未伪造截图）；' + RULE_ONLY_NOTE
    } else {
      const complete = options.complete ?? (async (req: LightrCompletionRequest) => {
        const { lightrAgentService } = await import('../../../services/lightrAgentService.ts')
        return lightrAgentService.complete(req)
      })
      const candidatePages = report.pageNumbers.length ? report.pageNumbers : currentPages.map((_, i) => i + 1).slice(0, 4)
      const shots = await captureDeckScreenshots(currentPages, { fullPageNumbers: candidatePages.slice(0, 5) })
      const images = [shots.snapshot.contactSheet ?? '', ...candidatePages.map(n => shots.fullPngs.get(currentPages[n - 1]?.id ?? '') ?? '')].filter((s): s is string => Boolean(s)).slice(0, MAX_VISION_IMAGES)
      try {
        visionCalls += 1
        const result = await withDeadline(complete({
          system: VISION_REVIEW_SYSTEM,
          prompt: JSON.stringify({
            pageCount: currentPages.length,
            note: 'images[0] 为带页码的全套缩略图拼版，其余为单页大图（页码顺序见 targetPageNumbers）。',
            targetPageNumbers: candidatePages.slice(0, MAX_VISION_IMAGES - 1),
            ruleFindings: report.issues.map(i => ({ pageNumber: i.pageNumber, kind: i.kind, message: i.message })),
          }),
          images,
          allowImages: true,
          maxTokens: 2400,
          temperature: 0.2,
        }), 90_000, options.signal)
        const parsed = extractJsonRecord(result.text)
        if (parsed && Array.isArray(parsed.issues)) {
          visionUsed = true
          for (const raw of parsed.issues) {
            if (!raw || typeof raw !== 'object') continue
            const r = raw as Record<string, unknown>
            const pn = Number(r.pageNumber)
            if (!Number.isInteger(pn) || pn < 1 || pn > currentPages.length) continue
            const kindMap: Record<string, ReviewIssueKind> = {
              occlusion: 'occlusion', contrast: 'contrast', repetition: 'repetition', overflow: 'overflow',
            }
            const kind = kindMap[String(r.kind)] ?? 'vision'
            const page = currentPages[pn - 1]
            const msg = typeof r.message === 'string' && r.message.trim() ? r.message.trim() : '视觉模型提示版式问题'
            pushIssue(report.issues, page, pn, kind, r.severity === 'error' ? 'error' : 'warning', `第 ${pn} 页（视觉模型）：${msg}`, undefined, 'vision')
            if (typeof r.fixHint === 'string') visionHints[pn] = r.fixHint
          }
          report.pageNumbers = [...new Set(report.issues.map(i => i.pageNumber))].sort((a, b) => a - b)
          report.unresolvedPages = [...report.pageNumbers]
          visionNote = `已使用视觉模型审查单页截图与全套缩略图（模型 ${result.model || settings?.model || ''}，用户已授权截图外发）。`
        } else {
          visionNote = `视觉模型返回格式无效，未采纳其结论；${RULE_ONLY_NOTE}`
        }
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause)
        visionNote = `视觉模型截图审查未完成（${reason.slice(0, 60)}）；${RULE_ONLY_NOTE}`
      }
    }
  }

  const targetNumbers = [...new Set(report.issues
    .filter(i => visionUsed || i.severity === 'error' || i.kind === 'repetition' || i.kind === 'contrast' || i.kind === 'occlusion')
    .map(i => i.pageNumber))]
    .filter(n => n >= 1 && n <= currentPages.length)
    .sort((a, b) => a - b)

  let repairedPages: number[] = []
  if (targetNumbers.length > 0) {
    const scopedReport: DeckReviewReport = { ...report, pageNumbers: targetNumbers, issues: report.issues.filter(i => targetNumbers.includes(i.pageNumber)) }
    const candidatePages = await repairReviewTargetPages(currentPages, scopedReport, {
      theme: options.theme,
      spec: options.spec,
      design: options.design,
      media: options.media,
      visionHints,
    })

    // 仅对目标页调用 commitRepaired；未接受写入的目标页回退为原页（保护手工编辑）
    const updates = targetNumbers.map(n => ({ index: n - 1, pageNumber: n, page: candidatePages[n - 1], expectedPage: inputPages[n - 1] }))
    let accepted: number[]
    if (options.commitRepaired) {
      accepted = await options.commitRepaired(updates)
    } else {
      accepted = targetNumbers
    }
    const acceptedSet = new Set(accepted)
    const merged = currentPages.slice()
    for (const u of updates) {
      if (acceptedSet.has(u.pageNumber)) merged[u.index] = u.page
    }
    currentPages = merged
    repairedPages = accepted.slice()
  }

  // 复查（本地规则必跑；视觉模型已启用且成功时，在最多 2 次调用预算内复查一次问题页）
  let afterReport = reviewDeckVisuals(currentPages)
  if (visionUsed && visionCalls < MAX_VISION_CALLS && repairedPages.length > 0) {
    const shots = await captureDeckScreenshots(currentPages, { fullPageNumbers: repairedPages.slice(0, 4) })
    const images = [shots.snapshot.contactSheet, ...repairedPages.map(n => shots.fullPngs.get(currentPages[n - 1]?.id ?? '')).filter((s): s is string => Boolean(s))].filter((s): s is string => Boolean(s)).slice(0, MAX_VISION_IMAGES)
    if (images.length > 1 && options.complete) {
      // 仅在使用注入 complete（测试通道）或桌面通道时做轻量复查；失败不影响本地复查结论
      try {
        const complete = options.complete ?? (async (req: LightrCompletionRequest) => {
          const { lightrAgentService } = await import('../../../services/lightrAgentService.ts')
          return lightrAgentService.complete(req)
        })
        visionCalls += 1
        const verify = await withDeadline(complete({
          system: VISION_REVIEW_SYSTEM,
          prompt: JSON.stringify({ recheckPages: repairedPages, note: '复查刚修复的目标页截图是否仍有遮挡/对比度问题，仅输出 JSON issues。' }),
          images,
          allowImages: true,
          maxTokens: 1600,
          temperature: 0.1,
        }), 60_000, options.signal)
        const parsed = extractJsonRecord(verify.text)
        if (parsed && Array.isArray(parsed.issues)) {
          // 保留本地复查问题，加上视觉复查仍确认存在的问题（避免覆盖规则发现）
          for (const raw of parsed.issues) {
            if (!raw || typeof raw !== 'object') continue
            const r = raw as Record<string, unknown>
            const pn = Number(r.pageNumber)
            if (!Number.isInteger(pn) || !repairedPages.includes(pn)) continue
            const page = currentPages[pn - 1]
            const msg = typeof r.message === 'string' ? r.message : '视觉复查仍有版式问题'
            pushIssue(afterReport.issues, page, pn, 'vision', 'warning', `第 ${pn} 页（视觉复查）：${msg}`, undefined, 'vision')
          }
          afterReport.visualModelNote = visionNote + ' 已完成修复后视觉复查。'
        }
      } catch {
        afterReport.visualModelNote = visionNote + '（视觉复查超时/失败，以上为本地规则复查结果）'
      }
    }
  }

  const afterCapture = options.captureScreenshots !== false
    ? await captureDeckScreenshots(currentPages, {})
    : { snapshot: { captured: false, thumbnails: [] } as SlideReviewSnapshot, fullPngs: new Map<string, string>(), blankSuspectPages: [] }

  afterReport.screenshotCaptured = beforeCapture.snapshot.captured
  afterReport.visualModelUsed = visionUsed
  afterReport.visualModelNote = afterReport.visualModelNote !== RULE_ONLY_NOTE && afterReport.visualModelNote.startsWith('已使用视觉模型') ? afterReport.visualModelNote : (visionNote.startsWith('已使用视觉模型') ? visionNote + (repairedPages.length ? ' 已按目标页修复并复查。' : '') : visionNote)
  afterReport.rounds = repairedPages.length ? MAX_VISION_REPAIR_ROUNDS : 0
  afterReport.repairedPages = repairedPages
  afterReport.before = beforeCapture.snapshot
  afterReport.after = afterCapture.snapshot
  afterReport.pageNumbers = [...new Set(afterReport.issues.map(i => i.pageNumber))].sort((a, b) => a - b)
  afterReport.unresolvedPages = [...afterReport.pageNumbers]
  if (!visionUsed) {
    afterReport.visualModelNote = visionNote // 明确未做视觉模型审查，绝不声称完成截图审查
  }
  return { pages: currentPages, report: afterReport }
}
