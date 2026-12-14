// 本地版式模板：问卷 → DeckSpec → SlidePage 骨架。
// 先用形状/文字/主题色做出接近 GenOffice 的结构，Agent 再基于骨架补全内容；
// 没有图片时不放占位图，只留「配图 / 图表区」卡片。
import { createId } from '../../../utils/id'
import type {
  SlideImageElement,
  SlidePage,
  SlideShapeElement,
  SlideTextElement,
} from '../../../types/office'
import type { SlideTheme } from './slideTheme'

export interface DeckBrief {
  topic: string
  projectType: string
  audience: string
  focus: string[]
  theme: SlideTheme
}

export interface SlideCardSpec {
  value: string
  label: string
  note?: string
}

export type SlideSpecKind =
  | 'cover'
  | 'agenda'
  | 'content'
  | 'kpi'
  | 'comparison'
  | 'timeline'
  | 'quote'
  | 'section'
  | 'closing'

export interface SlideColumnSpec {
  title: string
  points: string[]
}

export interface SlideMilestoneSpec {
  time: string
  title: string
  done?: boolean
}

export interface SlideSpec {
  kind: SlideSpecKind
  title: string
  subtitle?: string
  points?: string[]
  cards?: SlideCardSpec[]
  columns?: SlideColumnSpec[]
  milestones?: SlideMilestoneSpec[]
  quote?: string
  source?: string
  note?: string
  /** 英文配图关键词（仅 cover / content 版式使用） */
  imageQuery?: string
  /** 已解析的配图 dataURL（由 deckImages 填充） */
  imageSrc?: string
  /** 配图署名：作者 / 来源 · 授权 */
  imageCredit?: string
}

export interface DeckSpec extends DeckBrief {
  pages: SlideSpec[]
}

const AGENDA_TITLES = ['项目概况', '目标与进展', '关键里程碑', '数据与增长', '风险与下一步']

/** 把“帮我做一份项目季度汇报”这类指令收成封面标题 */
function coverTitle(topic: string): string {
  let text = topic.trim()
  text = text.replace(/^(帮我|请|给我)/, '')
  text = text.replace(/^(做|制作|生成|写|出)(一份|一个|一页)?/, '')
  text = text.replace(/(演示文稿|幻灯片|PPT|ppt|演示|课件)$/, '')
  text = text.trim()
  if (!text) text = topic.trim()
  return text.length > 18 ? `${text.slice(0, 18)}…` : text
}

export function buildDeckSpec(brief: DeckBrief): DeckSpec {
  const topic = brief.topic.trim() || '未命名演示'
  const audience = brief.audience.split('（')[0]
  const points = brief.focus.length > 0 ? brief.focus.join('、') : '目标完成情况与下一步计划'
  return {
    ...brief,
    topic,
    pages: [
      {
        kind: 'cover',
        title: coverTitle(topic),
        subtitle: `${brief.projectType} · ${audience}`,
      },
      {
        kind: 'agenda',
        title: '目录',
        points: AGENDA_TITLES,
      },
      {
        kind: 'content',
        title: '项目概况',
        points: [
          `项目类型：${brief.projectType}`,
          `汇报对象：${audience}`,
          `本次重点：${points}`,
          '范围：本季度关键工作、结果与下一步',
        ],
        note: '配图 / 图表区',
      },
      {
        kind: 'comparison',
        title: '目标与进展',
        columns: [
          {
            title: '已达成',
            points: ['季度目标完成 80%（示例）', '3 项关键结果已交付', '核心流程已跑通'],
          },
          {
            title: '待补齐',
            points: ['1 项关键结果进行中', '数据口径需与业务对齐', '负责人与验收标准待确认'],
          },
        ],
        note: '示例数据，待替换为真实进展',
      },
      {
        kind: 'timeline',
        title: '关键里程碑',
        milestones: [
          { time: '第 1 月', title: '需求与方案评审', done: true },
          { time: '第 2 月', title: '核心功能开发', done: true },
          { time: '第 3 月', title: '内测与验收' },
          { time: '下季度', title: '全量上线' },
        ],
      },
      {
        kind: 'kpi',
        title: '数据与增长',
        cards: [
          { value: '80%', label: '目标完成率', note: '示例数据' },
          { value: '3 项', label: '关键里程碑', note: '已完成 / 进行中' },
          { value: '2 个', label: '风险项', note: '待确认负责人' },
        ],
        note: '示例数据，待替换为真实数据',
      },
      {
        kind: 'content',
        title: '风险与下一步',
        points: [
          '风险：资源与排期需要重新确认',
          '风险：关键依赖和外部接口存在不确定性',
          '下一步：补充实际项目数据与行动项',
          '下一步：明确负责人、截止时间和验收标准',
        ],
        note: '行动项 / 负责人',
      },
      {
        kind: 'closing',
        title: '谢谢观看',
        subtitle: '下一步：根据讨论补充数据与行动项',
      },
    ],
  }
}

function makeText(
  text: string,
  x: number,
  y: number,
  width: number,
  size: number,
  color: string,
  options: Partial<SlideTextElement> = {},
): SlideTextElement {
  return {
    id: createId('slide-text'),
    x,
    y,
    width,
    text,
    fontSize: size,
    fill: color,
    fontFamily: 'Arial',
    align: 'left',
    ...options,
  }
}

function makeShape(
  kind: SlideShapeElement['kind'],
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  options: Partial<SlideShapeElement> = {},
): SlideShapeElement {
  return {
    id: createId('slide-shape'),
    kind,
    x,
    y,
    width,
    height,
    fill,
    ...options,
  }
}

function makeImage(
  src: string,
  x: number,
  y: number,
  width: number,
  height: number,
): SlideImageElement {
  return {
    id: createId('slide-image'),
    src,
    x,
    y,
    width,
    height,
  }
}

function page(
  title: string,
  background: string,
  shapes: SlideShapeElement[],
  elements: SlideTextElement[],
  notes = '',
  images?: SlideImageElement[],
): SlidePage {
  return {
    id: createId('slide'),
    title,
    elements,
    shapes,
    background,
    notes,
    ...(images && images.length > 0 ? { images } : {}),
  }
}

function coverPage(spec: DeckSpec, item: SlideSpec): SlidePage {
  const t = spec.theme
  const hasImage = !!item.imageSrc
  const shapes = [
    makeShape('rect', 620, 0, 340, 540, t.surface),
    makeShape('rect', 64, 176, 64, 6, t.accent),
  ]
  if (!hasImage) {
    shapes.push(
      makeShape('ellipse', 742, 56, 158, 158, 'transparent', {
        stroke: t.accent,
        strokeWidth: 2,
      }),
      makeShape('rect', 824, 372, 26, 26, t.accent),
    )
  }
  const elements = [
    makeText(item.title, 64, 200, 510, 50, t.text, { bold: true }),
    makeText(item.subtitle ?? '', 64, 304, 500, 18, t.muted),
    makeText('汇报人：待补充 · 2026', 64, 466, 420, 12, t.muted),
  ]
  const images: SlideImageElement[] = []
  if (hasImage) {
    images.push(makeImage(item.imageSrc!, 620, 0, 340, 480))
    elements.push(
      makeText(`图片：${item.imageCredit ?? '来源见备注'}`, 636, 486, 308, 10, t.muted),
    )
  } else {
    elements.push(makeText('配图 / 图表区', 742, 430, 180, 12, t.muted, { align: 'center' }))
  }
  const notes = item.imageCredit
    ? `开场：说明汇报背景与目标；图片来源：${item.imageCredit}`
    : '开场：说明汇报背景与目标'
  return page('封面', t.background, shapes, elements, notes, images)
}

function agendaPage(spec: DeckSpec, item: SlideSpec): SlidePage {
  const t = spec.theme
  const shapes = [makeShape('rect', 64, 104, 56, 4, t.accent)]
  const elements = [makeText(item.title, 64, 44, 400, 32, t.text, { bold: true })]
  const rows = (item.points ?? AGENDA_TITLES).slice(0, 6)
  const gap = rows.length > 5 ? 56 : 64
  rows.forEach((row, index) => {
    const y = 148 + index * gap
    shapes.push(makeShape('ellipse', 64, y, 34, 34, t.accent))
    elements.push(
      makeText(String(index + 1).padStart(2, '0'), 64, y + 8, 34, 13, t.background, {
        bold: true,
        align: 'center',
      }),
      makeText(row, 116, y + 5, 560, 19, t.text),
    )
  })
  return page('目录', t.background, shapes, elements)
}

function contentPage(spec: DeckSpec, item: SlideSpec): SlidePage {
  const t = spec.theme
  const hasImage = !!item.imageSrc
  const shapes = [
    makeShape('rect', 64, 104, 56, 4, t.accent),
    makeShape('roundRect', 640, 128, 256, 300, t.surface, { radius: 16 }),
  ]
  if (!hasImage) {
    shapes.push(
      makeShape('ellipse', 790, 158, 64, 64, 'transparent', {
        stroke: t.accent,
        strokeWidth: 2,
      }),
    )
  }
  const elements = [
    makeText(item.title, 64, 44, 560, 32, t.text, { bold: true }),
    makeText((item.points ?? []).map((point) => `• ${point}`).join('\n'), 64, 140, 520, 19, t.text),
  ]
  const images: SlideImageElement[] = []
  if (hasImage) {
    images.push(makeImage(item.imageSrc!, 648, 136, 240, 232))
    elements.push(
      makeText(`图片：${item.imageCredit ?? '来源见备注'}`, 650, 376, 232, 10, t.muted),
      makeText(item.note ?? '', 650, 394, 232, 10, t.muted),
    )
  } else {
    elements.push(
      makeText(item.note ?? '配图 / 图表区', 664, 392, 208, 12, t.muted),
      makeText('示例 / 待补充', 664, 180, 208, 11, t.accent),
    )
  }
  const notes = item.imageCredit ? `图片来源：${item.imageCredit}` : ''
  return page(item.title, t.background, shapes, elements, notes, images)
}

function sectionPage(spec: DeckSpec, item: SlideSpec): SlidePage {
  const t = spec.theme
  const shapes = [
    makeShape('rect', 64, 168, 8, 204, t.accent),
    makeShape('ellipse', 780, 96, 120, 120, 'transparent', {
      stroke: t.accent,
      strokeWidth: 2,
      opacity: 0.6,
    }),
  ]
  const elements = [
    makeText(item.title, 96, 186, 660, 46, t.text, { bold: true }),
    makeText(item.subtitle ?? (item.points ?? []).join(' · '), 96, 272, 620, 19, t.muted),
    makeText('章节', 96, 432, 200, 12, t.accent),
  ]
  return page(item.title, t.background, shapes, elements)
}

function comparisonPage(spec: DeckSpec, item: SlideSpec): SlidePage {
  const t = spec.theme
  const columns = (item.columns ?? []).slice(0, 3)
  if (columns.length === 0) return contentPage(spec, item)
  const gap = 24
  const width = Math.floor((832 - gap * (columns.length - 1)) / columns.length)
  const shapes = [makeShape('rect', 64, 104, 56, 4, t.accent)]
  const elements = [makeText(item.title, 64, 44, 640, 32, t.text, { bold: true })]
  columns.forEach((column, index) => {
    const x = 64 + index * (width + gap)
    shapes.push(
      makeShape('roundRect', x, 146, width, 314, t.surface, { radius: 14 }),
      makeShape('rect', x + 20, 168, 28, 4, t.accent),
    )
    elements.push(
      makeText(column.title, x + 20, 184, width - 40, 17, t.text, { bold: true }),
      makeText(column.points.map((point) => `• ${point}`).join('\n'), x + 20, 222, width - 40, 14, t.text),
    )
  })
  if (item.note) elements.push(makeText(item.note, 64, 474, 600, 11, t.muted))
  return page(item.title, t.background, shapes, elements)
}

function timelinePage(spec: DeckSpec, item: SlideSpec): SlidePage {
  const t = spec.theme
  const milestones = (item.milestones ?? []).slice(0, 6)
  if (milestones.length === 0) return contentPage(spec, item)
  const shapes = [makeShape('rect', 64, 104, 56, 4, t.accent)]
  const elements = [makeText(item.title, 64, 44, 640, 32, t.text, { bold: true })]
  const start = 110
  const end = 850
  const step = milestones.length > 1 ? (end - start) / (milestones.length - 1) : 0
  if (milestones.length > 1) {
    shapes.push(
      makeShape('line', start, 300, end - start, 0, t.muted, {
        stroke: t.muted,
        strokeWidth: 2,
      }),
    )
  }
  const boxWidth = milestones.length >= 5 ? 150 : 180
  const titleSize = milestones.length >= 5 ? 12 : 14
  milestones.forEach((milestone, index) => {
    const cx = start + step * index
    const dot = 20
    shapes.push(
      makeShape('ellipse', cx - dot / 2, 300 - dot / 2, dot, dot, milestone.done ? t.accent : t.background, {
        stroke: t.accent,
        strokeWidth: 2,
      }),
    )
    const left = Math.max(44, Math.min(960 - 44 - boxWidth, cx - boxWidth / 2))
    elements.push(
      makeText(milestone.time, left, 244, boxWidth, 13, t.accent, { bold: true, align: 'center' }),
      makeText(milestone.title, left, 328, boxWidth, titleSize, t.text, { align: 'center' }),
    )
  })
  if (item.note) elements.push(makeText(item.note, 64, 474, 600, 11, t.muted))
  return page(item.title, t.background, shapes, elements)
}

function quotePage(spec: DeckSpec, item: SlideSpec): SlidePage {
  const t = spec.theme
  const shapes = [
    makeShape('rect', 64, 150, 56, 4, t.accent),
    makeShape('roundRect', 700, 96, 196, 348, t.surface, { radius: 18 }),
    makeShape('ellipse', 780, 360, 56, 56, 'transparent', {
      stroke: t.accent,
      strokeWidth: 2,
    }),
  ]
  const elements = [
    makeText('“', 58, 112, 130, 120, t.accent, { bold: true }),
    makeText(item.quote ?? item.title, 64, 232, 600, 28, t.text, { italic: true }),
    makeText(item.source ? `— ${item.source}` : '', 64, 422, 560, 15, t.muted),
  ]
  return page('引用', t.background, shapes, elements)
}

function kpiPage(spec: DeckSpec, item: SlideSpec): SlidePage {
  const t = spec.theme
  const shapes = [makeShape('rect', 64, 104, 56, 4, t.accent)]
  const elements = [makeText(item.title, 64, 44, 560, 32, t.text, { bold: true })]
  const cards = (item.cards ?? []).slice(0, 4)
  const gap = 24
  const width = cards.length > 0 ? Math.floor((832 - gap * (cards.length - 1)) / cards.length) : 0
  cards.forEach((card, index) => {
    const x = 64 + index * (width + gap)
    const textWidth = width - 40
    const valueSize = card.value.length > 5 ? 32 : 44
    const labelSize = cards.length >= 4 ? 14 : 16
    const noteY = cards.length >= 4 ? 352 : 338
    shapes.push(
      makeShape('roundRect', x, 170, width, 248, t.surface, { radius: 16 }),
      makeShape('rect', x + 24, 194, 32, 4, t.accent),
    )
    elements.push(
      makeText(card.value, x + 24, 224, textWidth, valueSize, t.accent, { bold: true }),
      makeText(card.label, x + 24, 306, textWidth, labelSize, t.text, { bold: true }),
      makeText(card.note ?? '', x + 24, noteY, textWidth, 11, t.muted),
    )
  })
  if (item.note) elements.push(makeText(item.note, 64, 456, 600, 11, t.muted))
  return page(item.title, t.background, shapes, elements)
}

function closingPage(spec: DeckSpec, item: SlideSpec): SlidePage {
  const t = spec.theme
  const shapes = [
    makeShape('rect', 64, 170, 64, 6, t.accent),
    makeShape('ellipse', 742, 126, 150, 150, 'transparent', {
      stroke: t.accent,
      strokeWidth: 2,
    }),
  ]
  const elements = [
    makeText(item.title, 64, 200, 560, 52, t.text, { bold: true }),
    makeText(item.subtitle ?? '', 64, 300, 520, 18, t.muted),
  ]
  return page('结尾', t.background, shapes, elements)
}

export function buildDeckFromSpec(spec: DeckSpec): SlidePage[] {
  return spec.pages.map((item) => {
    if (item.kind === 'cover') return coverPage(spec, item)
    if (item.kind === 'agenda') return agendaPage(spec, item)
    if (item.kind === 'kpi') return kpiPage(spec, item)
    if (item.kind === 'comparison') return comparisonPage(spec, item)
    if (item.kind === 'timeline') return timelinePage(spec, item)
    if (item.kind === 'quote') return quotePage(spec, item)
    if (item.kind === 'section') return sectionPage(spec, item)
    if (item.kind === 'closing') return closingPage(spec, item)
    return contentPage(spec, item)
  })
}

export function buildDeckFromBrief(brief: DeckBrief): SlidePage[] {
  return buildDeckFromSpec(buildDeckSpec(brief))
}
