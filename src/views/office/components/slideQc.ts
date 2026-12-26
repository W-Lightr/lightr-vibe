// 生成后排版自检：把出界/溢出的文本和素材拉回画布，必要时缩字号。
// 浏览器里用 canvas 实测换行高度；Node/无 DOM 时按字符数粗估。
import type { SlidePage, SlideTextElement } from '../../../types/office'
import { orderedAssets } from './slideAssets.ts'

const CANVAS_WIDTH = 960
const CANVAS_HEIGHT = 540
const PAGE_PAD = 12
const MIN_FONT_SIZE = 11
const MAX_OVERLAP_RATIO = 0.22

export interface SlideQcResult {
  pages: SlidePage[]
  fixes: number
  issues: string[]
}

let measureCanvas: CanvasRenderingContext2D | null | undefined

function context(): CanvasRenderingContext2D | null {
  if (measureCanvas !== undefined) return measureCanvas
  if (typeof document === 'undefined') {
    measureCanvas = null
    return null
  }
  measureCanvas = document.createElement('canvas').getContext('2d')
  return measureCanvas
}

/** 估算文本在给定宽度下换行后的高度 */
export function measureTextHeight(element: SlideTextElement): number {
  const fontSize = element.fontSize || 18
  const canvas = context()
  if (!canvas) {
    const perLine = Math.max(1, Math.floor(element.width / (fontSize * 0.95)))
    let lines = 0
    for (const paragraph of element.text.split('\n')) {
      lines += Math.max(1, Math.ceil(paragraph.length / perLine))
    }
    return lines * fontSize * 1.22
  }

  canvas.font = `${element.italic ? 'italic ' : ''}${element.bold ? 'bold ' : ''}${fontSize}px ${
    element.fontFamily || 'Arial'
  }`
  let lines = 0
  for (const paragraph of element.text.split('\n')) {
    if (!paragraph) {
      lines += 1
      continue
    }
    let current = ''
    for (const char of paragraph) {
      const next = current + char
      if (current && canvas.measureText(next).width > element.width) {
        lines += 1
        current = char
      } else {
        current = next
      }
    }
    lines += 1
  }
  return Math.max(fontSize * 1.2, lines * fontSize * 1.22)
}

function boxRect(element: SlideTextElement, measure: typeof measureTextHeight) {
  return { x: element.x, y: element.y, w: element.width, h: measure(element) }
}

/** 只检查确定的纯色底。图片和半透明叠层交给视觉审查，避免错误换色。 */
function luminance(hex: string): number | undefined {
  if (!/^#[\da-f]{6}$/i.test(hex)) return undefined
  const channels = [1, 3, 5].map(index => {
    const c = parseInt(hex.slice(index, index + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

function inspectReadability(page: SlidePage, measure: typeof measureTextHeight, issues: string[]): number {
  const layers = orderedAssets(page)
  let fixed = 0
  for (const element of page.elements) {
    if (!element.text.trim() || isDecorativeText(element)) continue
    const rect = boxRect(element, measure)
    const label = `${page.title}：「${element.text.slice(0, 12)}」`
    let background: string | undefined = page.background ?? '#ffffff'
    for (const { kind, item } of layers) {
      const overlap = overlapRatio(rect, { x: item.x, y: item.y, w: item.width, h: item.height })
      if (overlap <= MAX_OVERLAP_RATIO) continue
      if (kind === 'table' || kind === 'chart' || kind === 'smartart') {
        issues.push(`${label}可能遮挡图表或表格`)
      }
      if ('kind' in item && item.kind === 'line') continue
      const covers = item.x <= rect.x && item.y <= rect.y &&
        item.x + item.width >= rect.x + rect.w && item.y + item.height >= rect.y + rect.h
      background = covers && 'kind' in item && (item.kind === 'rect' || item.kind === 'roundRect') &&
        (item.opacity ?? 1) === 1 ? item.fill : undefined
    }
    const bg = background && luminance(background)
    const fg = luminance(element.fill)
    if (typeof bg !== 'number' || fg === undefined) continue
    const ratio = (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05)
    if (ratio < 2) {
      element.fill = bg > 0.179 ? '#000000' : '#ffffff'
      fixed++
    } else if (ratio < (element.fontSize >= 24 ? 3 : 4.5)) {
      issues.push(`${label}文字对比度偏低`)
    }
  }
  return fixed
}

function overlapRatio(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): number {
  const width = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  if (width <= 0 || height <= 0) return 0
  const minArea = Math.min(a.w * a.h, b.w * b.h)
  return minArea > 0 ? (width * height) / minArea : 0
}

/** 文本可用的最大高度：同列下一个元素之前，或页面底部 */
function availableHeight(page: SlidePage, element: SlideTextElement): number {
  let limit = CANVAS_HEIGHT - PAGE_PAD - element.y
  for (const other of page.elements) {
    if (other.id === element.id) continue
    if (other.y <= element.y + 4) continue
    const horizontalOverlap =
      Math.min(element.x + element.width, other.x + other.width) - Math.max(element.x, other.x)
    if (horizontalOverlap <= 8) continue
    limit = Math.min(limit, other.y - element.y - 6)
  }
  return Math.max(24, limit)
}

function isDecorativeText(element: SlideTextElement): boolean {
  return element.fontSize >= 80 || /^[“”"'‘’…·—–-]+$/.test(element.text.trim())
}

function clampBox(box: { x: number; y: number; width: number; height: number }, allowZeroHeight: boolean): number {
  let fixes = 0
  if (box.width > CANVAS_WIDTH) {
    box.width = CANVAS_WIDTH
    fixes += 1
  }
  if (box.x < 0) {
    box.x = 0
    fixes += 1
  }
  if (box.x + box.width > CANVAS_WIDTH) {
    const room = CANVAS_WIDTH - box.x
    if (room >= 20) {
      box.width = room
    } else {
      box.x = CANVAS_WIDTH - 20
      box.width = 20
    }
    fixes += 1
  }
  if (box.y < 0) {
    box.y = 0
    fixes += 1
  }
  if (box.y + box.height > CANVAS_HEIGHT) {
    const room = CANVAS_HEIGHT - box.y
    if (allowZeroHeight) {
      box.y = Math.min(box.y, CANVAS_HEIGHT)
      box.height = Math.max(0, room)
    } else if (room >= 20) {
      box.height = room
    } else {
      box.y = CANVAS_HEIGHT - 20
      box.height = 20
    }
    fixes += 1
  }
  return fixes
}

/**
 * 对一整套页面做几何自检并就地修正：
 * - 形状/图片拉回画布
 * - 文本宽度不超出右边界
 * - 按可用高度缩字号，避免压住下方元素
 * - 文本之间重叠超过阈值时继续缩下方文本
 */
export function qcSlidePages(
  pages: SlidePage[],
  measure: (element: SlideTextElement) => number = measureTextHeight,
): SlideQcResult {
  let fixes = 0
  const issues: string[] = []

  for (const page of pages) {
    for (const shape of page.shapes ?? []) {
      fixes += clampBox(shape, shape.kind === 'line')
    }
    for (const image of page.images ?? []) {
      fixes += clampBox(image, false)
    }
    for (const table of page.tables ?? []) {
      fixes += clampBox(table, false)
    }
    for (const chart of page.charts ?? []) {
      fixes += clampBox(chart, false)
    }
    for (const smartart of page.smartarts ?? []) {
      fixes += clampBox(smartart, false)
    }

    for (const element of page.elements) {
      if (element.x < PAGE_PAD) {
        element.x = PAGE_PAD
        fixes += 1
      }
      if (element.x > CANVAS_WIDTH - PAGE_PAD - 40) {
        element.x = CANVAS_WIDTH - PAGE_PAD - 40
        fixes += 1
      }
      const maxWidth = CANVAS_WIDTH - PAGE_PAD - element.x
      if (element.width > maxWidth) {
        element.width = Math.max(40, maxWidth)
        fixes += 1
      }
      if (element.y < PAGE_PAD) {
        element.y = PAGE_PAD
        fixes += 1
      }
      const maxY = CANVAS_HEIGHT - PAGE_PAD - Math.min(24, measure(element))
      if (element.y > maxY) {
        element.y = maxY
        fixes += 1
      }
    }

    // 逐段缩字号，避免正文/标题压住后面的元素或页面底部
    for (const element of page.elements) {
      if (isDecorativeText(element)) continue
      const limit = availableHeight(page, element)
      let guard = 0
      while (measure(element) > limit + 1 && element.fontSize > MIN_FONT_SIZE && guard < 40) {
        element.fontSize = Math.max(MIN_FONT_SIZE, element.fontSize - 2)
        fixes += 1
        guard += 1
      }
      if (measure(element) > limit + 2) {
        issues.push(`${page.title}：文本可能溢出「${element.text.slice(0, 14)}」`)
      }
    }

    // 文本互相重叠：缩小靠下的那条，直到不再压住或在阈值内
    for (let i = 0; i < page.elements.length; i += 1) {
      for (let j = i + 1; j < page.elements.length; j += 1) {
        const upper = page.elements[i]
        const lower = page.elements[j]
        if (isDecorativeText(upper) || isDecorativeText(lower)) continue
        let guard = 0
        while (
          overlapRatio(boxRect(upper, measure), boxRect(lower, measure)) > MAX_OVERLAP_RATIO &&
          lower.fontSize > MIN_FONT_SIZE &&
          guard < 40
        ) {
          lower.fontSize = Math.max(MIN_FONT_SIZE, lower.fontSize - 2)
          fixes += 1
          guard += 1
        }
        if (overlapRatio(boxRect(upper, measure), boxRect(lower, measure)) > MAX_OVERLAP_RATIO) {
          issues.push(`${page.title}：文本重叠「${upper.text.slice(0, 10)} / ${lower.text.slice(0, 10)}」`)
        }
      }
    }
    fixes += inspectReadability(page, measure, issues)
  }

  return { pages, fixes, issues }
}
