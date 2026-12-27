import type { SlidePage, SlideShapeElement } from '../../../types/office'
import { createId } from '../../../utils/id'
import { buildDeckFromSpec, type DeckSpec, type SlideSpec } from './deckTemplates'
import { findSlideTheme, SLIDE_THEMES, type SlideTheme } from './slideTheme'

const styles: [RegExp, string][] = [
  [/极简|简洁|白底|浅色|留白/, 'minimal'],
  [/黑色|石墨|黑底|暗色|深色/, 'graphite'],
  [/科技|数码|赛博/, 'tech'],
  [/商务|深蓝|蓝金/, 'business'],
  [/自然|绿色|森林/, 'forest'],
  [/学术|人文|米色|纸张/, 'cream'],
  [/玫瑰|粉色/, 'rose'],
  [/活力|暖色|橙色/, 'warm'],
  [/蓝色|靛蓝/, 'indigo'],
]

/** 模板阶段支持通过聊天指定已知配色、十六进制主色及字体。 */
export function customTheme(theme: SlideTheme, request: string): SlideTheme {
  const named = SLIDE_THEMES.find((item) => request.includes(item.name))
  const style = styles.find(([pattern]) => pattern.test(request))
  const chosen = named ?? (style ? findSlideTheme(style[1]) : theme)
  const accent = request.match(/#[0-9a-f]{6}\b/i)?.[0]
  const font = /宋体|衬线/.test(request) && !/无衬线/.test(request) ? 'SimSun'
    : /楷体/.test(request) ? 'KaiTi'
    : /黑体|雅黑|无衬线/.test(request) ? 'Microsoft YaHei' : undefined
  if (!font && !accent) return chosen
  return {
    ...chosen,
    name: '自定义风格',
    accent: accent ?? chosen.accent,
    ...(font ? { titleFont: font, bodyFont: font } : {}),
  }
}

export function recommendedDesign(spec: DeckSpec) {
  const brief = [spec.topic, spec.projectType, spec.audience].join(' ')
  if (/课件|课堂|教学|学术|研究|论文/.test(brief)) {
    return { key: 'cream', reason: '米色纸面与居中标题适合课堂讲解和研究分享。' }
  }
  if (/技术|科技|人工智能|产品发布|AI\b/i.test(brief)) {
    return { key: 'tech', reason: '深色背景搭配亮蓝线条，突出技术主题。' }
  }
  if (spec.pages.some(({ kind }) => ['kpi', 'chart', 'table'].includes(kind))) {
    return { key: 'business', reason: '深蓝底搭配金色强调，方便突出关键数据。' }
  }
  return { key: 'minimal', reason: '浅色背景与留白便于阅读大纲中的主要观点。' }
}

/** 卡片与“选第二个”一类文字回复共享排序，批次从 0 开始。 */
export const batchCount = Math.ceil(SLIDE_THEMES.length / 4)

export function templateChoices(spec: DeckSpec, batch: number): SlideTheme[] {
  const recommended = recommendedDesign(spec).key
  return [...SLIDE_THEMES]
    .sort((a, b) => Number(b.key === recommended) - Number(a.key === recommended))
    .slice(batch * 4, batch * 4 + 4)
}

function shape(x: number, y: number, width: number, height: number, fill: string): SlideShapeElement {
  return { id: createId('shape'), kind: 'rect', x, y, width, height, fill }
}

/** 图片与正文分栏。与 slideIllustration.ts 的等比裁切保持一致，完整来源保存在备注。 */
function layoutArtwork(page: SlidePage, item: SlideSpec, theme: SlideTheme) {
  const [title, body] = page.elements
  if (!title || !body || !item.imageSrc) return
  const content = item.kind === 'content'
  const portrait = !content || item.layout === 'image-full'
  const left = item.layout === 'image-left' || item.kind === 'closing'
  const width = portrait ? 432 : 354
  const height = portrait ? 540 : 354
  const inset = portrait ? 0 : 50
  const x = left ? inset : 960 - width - inset
  const y = (540 - height) / 2
  const textX = left ? x + width + 52 : 56
  const textWidth = (left ? 906 : x - 52) - textX
  const size = content ? 34 : title.text.length <= 14 ? 48 : 40
  const lines = Math.ceil(title.text.length / Math.floor(textWidth / size))
  const points = item.points ?? []
  const compact = content && points.length >= 2 && points.length <= 5 &&
    points.every(point => point.length <= 17 && !point.includes('\n')) && lines <= 2
  const titleY = content ? compact ? 154 - (points.length - 2) * 20 - (lines - 1) * 22 : 78
    : Math.max(84, 238 - Math.round(lines * size * .65))
  Object.assign(title, { x: textX, y: titleY, width: textWidth, fontSize: size })
  Object.assign(body, {
    x: textX, y: titleY + Math.ceil(lines * size * 1.25) + (content ? 28 : 20),
    width: textWidth, fontSize: content ? 21 : 18,
  })
  page.elements = [title, body]
  page.shapes = [shape(textX, titleY - 30, 58, 5, theme.accent)]
  if (compact) {
    page.elements = [title]
    points.forEach((point, i) => {
      const y = body.y + 24 + i * 58
      page.shapes!.push(shape(textX, y + 11, 8, 8, theme.accent))
      page.elements.push({
        ...body, id: createId('slide-text'), text: point, x: textX + 24, y,
        width: textWidth - 24, fontSize: 23,
      })
    })
  }
  if (!portrait) page.shapes.push(shape(x + (left ? -12 : 12), y + 12, width, height, theme.surface))
  page.images = [{ id: createId('slide-image'), src: item.imageSrc, credit: item.imageCredit, x, y, width, height }]
  if (item.imageCredit && !page.notes?.includes(item.imageCredit)) {
    page.notes = [page.notes, '图片来源：' + item.imageCredit].filter(Boolean).join('\n')
  }
}

/** 缩略图、样页和成稿共用相同的可编辑图形与文本。带图页保留裁剪和署名。 */
export function buildDesignedDeck(spec: DeckSpec): SlidePage[] {
  const pages = buildDeckFromSpec(spec)
  const theme = spec.theme
  const centered = ['minimal', 'cream', 'office', 'rose'].includes(theme.key)
  pages.forEach((page, index) => {
    page.title = spec.pages[index].title
    const item = spec.pages[index]
    if (item.imageSrc && ['cover', 'content', 'closing'].includes(item.kind)) {
      layoutArtwork(page, item, theme)
      return
    }
    const [title, body] = page.elements
    if (!title || !body) return
    if (item.kind === 'content') {
      // 没有照片的页面把空出的宽度留给正文，避免无意义的配图占位。
      page.shapes = [shape(64, 106, centered ? 832 : 72, centered ? 2 : 5, theme.accent)]
      title.width = 832
      body.width = 812
      body.fontSize = (item.points?.join('').length ?? 0) < 130 ? 24 : 20
      const points = item.points ?? []
      if (points.length >= 2 && points.length <= 5 && points.every((point) => point.length <= 28)) {
        const gap = Math.min(100, 340 / points.length)
        const top = 306 - ((points.length - 1) * gap) / 2
        page.elements = [title]
        points.forEach((point, i) => {
          const y = Math.round(top + i * gap)
          page.elements.push(
            { ...body, id: createId('slide-text'), x: 64, y, width: 60,
              text: String(i + 1).padStart(2, '0'), fill: theme.accent, bold: true },
            { ...body, id: createId('slide-text'), x: 135, y, width: 750, text: point },
          )
        })
      }
      return
    }
    if (item.kind !== 'cover' && item.kind !== 'closing') return
    if (centered) {
      const size = item.title.length > 14 ? 42 : 56
      const lines = Math.ceil(item.title.length / Math.floor(816 / size))
      const top = Math.max(100, 235 - Math.ceil(lines * size * 0.6))
      Object.assign(title, { x: 72, width: 816, align: 'center', y: top, fontSize: size })
      Object.assign(body, { x: 72, width: 816, align: 'center', y: top + Math.ceil(lines * size * 1.25) + 24 })
      page.shapes = [shape(425, top - 44, 110, 6, theme.accent), shape(64, 472, 832, 2, theme.accent)]
    } else if (['tech', 'graphite', 'midnight'].includes(theme.key)) {
      page.shapes = [shape(64, 158, 78, 6, theme.accent)]
      for (const radius of [60, 102, 150]) {
        page.shapes.push({
          ...shape(782 - radius, 270 - radius, radius * 2, radius * 2, 'transparent'),
          kind: 'ellipse', stroke: theme.accent, strokeWidth: 3, opacity: 1 - radius / 230,
        })
      }
      page.shapes.push({ ...shape(826, 212, 22, 22, theme.accent), kind: 'ellipse' })
    }
  })
  return pages
}
