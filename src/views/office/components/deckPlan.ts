// LLM 驱动的演示结构规划：让一次性补全返回 DeckSpec JSON，本地模板负责版式。
// 模型只决定「讲什么、按什么版式讲」，坐标/配色仍由 deckTemplates + 主题决定；
// 解析或校验失败时回退到本地 8 页骨架，不阻断生成流程。
import { lightrAgentService } from '../../../services/lightrAgentService'
import {
  buildDeckSpec,
  type DeckBrief,
  type DeckSpec,
  type SlideCardSpec,
  type SlideColumnSpec,
  type SlideContentLayout,
  type SlideMilestoneSpec,
  type SlideSmartArtSpec,
  type SlideSpec,
  type SlideSpecKind,
  type SlideTableSpec,
  type SlideChartSpec,
} from './deckTemplates'
import { SLIDE_FONT_STACKS, type SlideTheme } from './slideTheme'

export interface DeckPlan {
  spec: DeckSpec
  source: 'llm' | 'local'
  /** source = local 时，说明为什么没用上 LLM 结构 */
  reason?: string
}

const KINDS: SlideSpecKind[] = [
  'cover',
  'agenda',
  'content',
  'kpi',
  'comparison',
  'timeline',
  'quote',
  'section',
  'table',
  'chart',
  'smartart',
  'closing',
]

/** 模型常见的同义 kind → 本地版式 */
const KIND_ALIASES: Record<string, SlideSpecKind> = {
  cover: 'cover',
  title: 'cover',
  opening: 'cover',
  agenda: 'agenda',
  toc: 'agenda',
  outline: 'agenda',
  contents: 'agenda',
  content: 'content',
  bullet: 'content',
  bullets: 'content',
  points: 'content',
  text: 'content',
  detail: 'content',
  details: 'content',
  paragraph: 'content',
  kpi: 'kpi',
  data: 'kpi',
  metrics: 'kpi',
  numbers: 'kpi',
  stats: 'kpi',
  comparison: 'comparison',
  compare: 'comparison',
  columns: 'comparison',
  proscons: 'comparison',
  'two-column': 'comparison',
  twocolumn: 'comparison',
  versus: 'comparison',
  vs: 'comparison',
  timeline: 'timeline',
  milestones: 'timeline',
  milestone: 'timeline',
  roadmap: 'timeline',
  schedule: 'timeline',
  quote: 'quote',
  quotation: 'quote',
  testimonial: 'quote',
  section: 'section',
  divider: 'section',
  transition: 'section',
  chapter: 'section',
  table: 'table',
  'data-table': 'table',
  datatable: 'table',
  sheet: 'table',
  chart: 'chart',
  graph: 'chart',
  'data-chart': 'chart',
  plot: 'chart',
  smartart: 'smartart',
  diagram: 'smartart',
  flowchart: 'smartart',
  'flow-chart': 'smartart',
  flow: 'smartart',
  process: 'smartart',
  cycle: 'smartart',
  hierarchy: 'smartart',
  org: 'smartart',
  orgchart: 'smartart',
  structure: 'smartart',
  closing: 'closing',
  end: 'closing',
  ending: 'closing',
  thanks: 'closing',
  summary: 'closing',
  next: 'closing',
}

/** 结构规划的系统提示（导出便于本地校验） */
export const DECK_PLAN_SYSTEM = [
  '你是一名资深演示文稿策划与文案。你的任务是根据用户提供的信息，规划一份可直接渲染的中文演示文稿结构。',
  '只输出一个 JSON 对象，不要输出 Markdown 代码块、解释或前后缀文字。',
].join('\n')

/** 结构规划的 user prompt（导出便于本地校验） */
export function buildDeckPrompt(brief: DeckBrief): string {
  return [
    `主题：${brief.topic}`,
    `项目类型：${brief.projectType}`,
    `汇报对象：${brief.audience}`,
    `重点内容：${brief.focus.join('、')}`,
    `风格偏好：${brief.theme.name}（背景 ${brief.theme.background}，主色 ${brief.theme.accent}，文字 ${brief.theme.text}）`,
    ...(brief.clarifications && brief.clarifications.length > 0
      ? [
          '',
          '需求确认（用户已选）：',
          ...brief.clarifications.map((item) => `- ${item.question}：${item.answer.join('、')}`),
        ]
      : []),
    '',
    '请规划 8–12 页，并给出整套 deck 的视觉风格，输出 JSON：',
    '{"style":{"colors":{"background":"#FFFFFF","text":"#111111","accent":"#C43E1C","surface":"#F7EBE6","muted":"#7A6A5A"},"fonts":{"title":"Trebuchet MS","body":"Calibri"}},"pages":[{"kind":"cover","title":"...","subtitle":"..."},{"kind":"agenda","title":"目录","points":["..."]},{"kind":"content","title":"...","points":["..."],"note":"配图/图表建议"}]}',
    '',
    'style 规则：',
    '- colors 必须给 background / text / accent / surface / muted 五个 #RRGGBB；',
    '- text 必须在 background 上清晰可读，surface 要能当卡片、和背景有层次；',
    '- 配色贴合主题的行业、材料和受众；除非用户明确偏好，避免三种烂大街风格：暖米色+衬线+陶土色、近黑底+荧光单色、白底+企业蓝+圆角卡片；',
    `- fonts 可选，title/body 只能从：${Object.keys(SLIDE_FONT_STACKS).join('、')} 里选；`,
    '- 用户已经选了风格偏好时，尽量沿用它的明暗方向和主色，只做协调微调。',
    '',
    `kind 只能取：${KINDS.join('、')}。各 kind 的字段：`,
    '- cover：title、subtitle、可选 imageQuery',
    '- agenda：points（4–6 条）',
    '- content：points（3–5 条）、可选 note（配图/图表建议）、可选 imageQuery、可选 layout（text / image-right / image-left / image-full）',
    '- kpi：cards（2–4 个 {value,label,note}）',
    '- comparison：columns（2–3 组 {title,points}）',
    '- timeline：milestones（3–6 个 {time,title,done}，done 为布尔值）',
    '- table：table（{headers: 2–6 列, rows: 2–6 行，单元格是字符串}）、可选 note',
    '- chart：chart（{type:"bar"/"line"/"pie", title?, categories: 3–6 项, series: 1–3 组 {name,values}, 可选 stacked/showValues}）、可选 note',
    '- smartart：smartart（{type:"process"/"cycle"/"hierarchy"/"list", nodes: 2–6 个 {title,desc?}}）、可选 note',
    '- quote：quote、source',
    '- section：title、subtitle',
    '- closing：title、subtitle',
    '',
    '关于 imageQuery：只给 cover 和确实适合放照片的 content 填写，',
    '用 2–4 个英文关键词描述真实场景（如 "team meeting whiteboard"、"city skyline night"）；',
    '数据、对比、时间线、引用、章节页不要填，纯文字页不要为了配图而配图。',
    'layout 只给有配图的 content 用：image-right（默认，图在右卡）、image-left（图在左卡）、image-full（右侧整栏大图，适合氛围/场景页）；没有配图就写 text。',
    '',
    '要求：',
    '1. 第一页必须是 cover，最后一页是 closing；',
    '2. 标题不超过 18 个汉字，每条要点不超过 40 字；',
    '3. 结构要有叙事逻辑（背景 → 进展 → 数据 → 风险 → 下一步），不要连续使用同一种版式；',
    '4. 不确定的数字标注“示例”，不要编造精确数据；',
    '5. 有真实或示例数据时，可用 1–2 页 table/chart 代替纯文字；数据不确定时 note 写“示例数据”。',
    '6. 页面文案只写观众要看的内容：不要出现「本页建议…」「用三栏卡片」「此处放图」这类版式/装饰/占位说明；note 只是给系统的配图/图表建议，不会显示在页面上。',
    '7. 步骤、流程、循环、组织层级、清单适合用 smartart（最多 2 页），不要把流程拆成很长的 bullet。',
    '8. 全中文，不要留有英文占位符或 TODO。',
  ].join('\n')
}

function asText(value: unknown, max = 120): string {
  if (typeof value === 'number') return String(value).slice(0, max)
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, max)
}

function asList(value: unknown, maxItems: number, maxLen = 80): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => asText(item, maxLen))
    .filter((item) => item.length > 0)
    .slice(0, maxItems)
}

function asCards(value: unknown): SlideCardSpec[] {
  if (!Array.isArray(value)) return []
  const cards: SlideCardSpec[] = []
  for (const raw of value.slice(0, 4)) {
    if (!raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const cardValue = asText(record.value ?? record.number ?? record.metric, 24)
    const label = asText(record.label ?? record.name ?? record.title, 40)
    if (!cardValue || !label) continue
    const note = asText(record.note ?? record.desc ?? record.description, 40)
    cards.push(note ? { value: cardValue, label, note } : { value: cardValue, label })
  }
  return cards
}

function asColumns(value: unknown): SlideColumnSpec[] {
  if (!Array.isArray(value)) return []
  const columns: SlideColumnSpec[] = []
  for (const raw of value.slice(0, 3)) {
    if (!raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const title = asText(record.title ?? record.name ?? record.header, 30)
    const points = asList(record.points ?? record.items, 5)
    if (!title || points.length === 0) continue
    columns.push({ title, points })
  }
  return columns
}

function asDone(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return /^(true|yes|done|已完成|完成)$/i.test(value.trim())
  return false
}

function asMilestones(value: unknown): SlideMilestoneSpec[] {
  if (!Array.isArray(value)) return []
  const milestones: SlideMilestoneSpec[] = []
  for (const raw of value.slice(0, 6)) {
    if (!raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const time = asText(record.time ?? record.period ?? record.date ?? record.when, 20)
    const title = asText(record.title ?? record.name ?? record.label, 40)
    if (!time || !title) continue
    milestones.push({ time, title, done: asDone(record.done ?? record.completed ?? record.status) })
  }
  return milestones
}

/** 从模型返回里找出第一个平衡的 JSON 对象（容忍代码块包裹和前后寒暄）。 */
export function extractJsonObject(text: string): unknown | null {
  let raw = text.trim()
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) raw = fence[1].trim()
  const start = raw.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < raw.length; index += 1) {
    const char = raw[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(raw.slice(start, index + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

function defaultTitle(kind: SlideSpecKind, brief: DeckBrief): string {
  const topic = brief.topic.trim() || '未命名演示'
  switch (kind) {
    case 'cover':
      return topic.length > 18 ? `${topic.slice(0, 18)}…` : topic
    case 'agenda':
      return '目录'
    case 'kpi':
      return '关键数据'
    case 'comparison':
      return '对比分析'
    case 'timeline':
      return '关键里程碑'
    case 'quote':
      return '观点摘录'
    case 'section':
      return '章节'
    case 'table':
      return '数据表'
    case 'chart':
      return '数据图表'
    case 'smartart':
      return '结构图'
    case 'closing':
      return '谢谢观看'
    default:
      return '正文'
  }
}

function asTableSpec(value: unknown, record: Record<string, unknown>): SlideTableSpec | null {
  const raw =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : record
  const headers = asList(raw.headers ?? raw.columns, 6, 20)
  if (headers.length < 2) return null
  const rawRows = Array.isArray(raw.rows) ? raw.rows : []
  const rows: string[][] = []
  for (const row of rawRows.slice(0, 6)) {
    if (!Array.isArray(row)) continue
    const cells = row.map((cell) => asText(cell, 40)).slice(0, headers.length)
    while (cells.length < headers.length) cells.push('')
    rows.push(cells)
  }
  if (rows.length === 0) return null
  return { headers, rows }
}

function asChartSpec(value: unknown, record: Record<string, unknown>): SlideChartSpec | null {
  const raw =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : record
  const typeRaw = asText(raw.type ?? raw.chartType, 12).toLowerCase()
  const type: SlideChartSpec['type'] =
    typeRaw === 'line' ? 'line' : typeRaw === 'pie' ? 'pie' : 'bar'
  const categories = asList(raw.categories ?? raw.labels, 8, 20)
  if (categories.length < 2) return null
  const rawSeries = Array.isArray(raw.series) ? raw.series : []
  const series: SlideChartSpec['series'] = []
  for (const item of rawSeries.slice(0, 3)) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const name = asText(entry.name ?? entry.label, 30) || `系列 ${series.length + 1}`
    const valuesRaw = Array.isArray(entry.values)
      ? entry.values
      : Array.isArray(entry.data)
        ? entry.data
        : []
    const values = categories.map((_, index) => {
      const value = Number(valuesRaw[index])
      return Number.isFinite(value) ? value : 0
    })
    series.push({ name, values })
  }
  if (series.length === 0) return null
  return {
    type,
    title: asText(raw.title, 40),
    categories,
    series,
    ...(raw.stacked === true ? { stacked: true } : {}),
    ...(raw.showValues === true || raw.show_values === true ? { showValues: true } : {}),
  }
}

function asSmartArtSpec(
  value: unknown,
  record: Record<string, unknown>,
): SlideSmartArtSpec | null {
  const raw =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : record
  const typeRaw = asText(raw.type ?? raw.kind, 16).toLowerCase()
  const type: SlideSmartArtSpec['type'] =
    typeRaw === 'cycle'
      ? 'cycle'
      : typeRaw === 'hierarchy' || typeRaw === 'org' || typeRaw === 'orgchart'
        ? 'hierarchy'
        : typeRaw === 'list'
          ? 'list'
          : 'process'
  const rawNodes = Array.isArray(raw.nodes)
    ? raw.nodes
    : Array.isArray(raw.items)
      ? raw.items
      : Array.isArray(raw.steps)
        ? raw.steps
        : []
  const nodes: SlideSmartArtSpec['nodes'] = []
  for (const item of rawNodes.slice(0, 6)) {
    if (typeof item === 'string') {
      const title = asText(item, 30)
      if (title) nodes.push({ title })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const title = asText(entry.title ?? entry.label ?? entry.name, 30)
    if (!title) continue
    const desc = asText(entry.desc ?? entry.description ?? entry.note, 60)
    nodes.push(desc ? { title, desc } : { title })
  }
  if (nodes.length < 2) return null
  return { type, nodes }
}

function inferKind(record: Record<string, unknown>): SlideSpecKind | null {
  if (record.table && typeof record.table === 'object') return 'table'
  if (Array.isArray(record.headers) && Array.isArray(record.rows)) return 'table'
  if (record.chart && typeof record.chart === 'object') return 'chart'
  if (Array.isArray(record.categories) && Array.isArray(record.series)) return 'chart'
  if (record.smartart && typeof record.smartart === 'object') return 'smartart'
  if (Array.isArray(record.nodes) && (record.type || record.kind)) return 'smartart'
  if (Array.isArray(record.cards) && asCards(record.cards).length > 0) return 'kpi'
  if (Array.isArray(record.columns) && asColumns(record.columns).length > 0) return 'comparison'
  if (Array.isArray(record.milestones) && asMilestones(record.milestones).length > 0) return 'timeline'
  if (asText(record.quote, 80)) return 'quote'
  if (asText(record.title, 40)) return 'content'
  return null
}

// ---------- AI Style JSON：调色板 + 字体 ----------

const HEX_COLOR = /^#[0-9a-f]{6}$/i
const FONT_BY_LOWER = new Map(
  Object.keys(SLIDE_FONT_STACKS).map((name) => [name.toLowerCase(), name]),
)

interface PlannedStyle {
  colors: Partial<Record<'background' | 'text' | 'accent' | 'surface' | 'muted', string>>
  fonts: { title?: string; body?: string }
}

function asHex(value: unknown): string {
  const text = asText(value, 9)
  return HEX_COLOR.test(text) ? text.toLowerCase() : ''
}

function rgbOf(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ]
}

/** 相对亮度（0–1），用于对比度兜底 */
function luminanceOf(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((channel) => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastOf(a: string, b: string): number {
  const l1 = luminanceOf(a)
  const l2 = luminanceOf(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function shiftHex(hex: string, amount: number): string {
  const channels = rgbOf(hex).map((channel) =>
    Math.max(0, Math.min(255, channel + amount)),
  )
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
}

function normalizeStyle(value: unknown): PlannedStyle | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const rawColors =
    record.colors && typeof record.colors === 'object'
      ? (record.colors as Record<string, unknown>)
      : {}
  const colors: PlannedStyle['colors'] = {}
  for (const key of ['background', 'text', 'accent', 'surface', 'muted'] as const) {
    const hex = asHex(rawColors[key])
    if (hex) colors[key] = hex
  }
  if (!colors.background) return null

  const rawFonts =
    record.fonts && typeof record.fonts === 'object'
      ? (record.fonts as Record<string, unknown>)
      : {}
  const fonts: PlannedStyle['fonts'] = {}
  for (const key of ['title', 'body'] as const) {
    const name = asText(rawFonts[key], 40)
    const canonical = FONT_BY_LOWER.get(name.toLowerCase())
    if (canonical) fonts[key] = canonical
  }
  return { colors, fonts }
}

/** 把 AI 调色板合并到用户选的主题上，并做可读性兜底 */
function mergeTheme(base: SlideTheme, style: PlannedStyle): SlideTheme {
  const theme: SlideTheme = { ...base }
  if (style.colors.background) theme.background = style.colors.background
  if (style.colors.accent) theme.accent = style.colors.accent
  if (style.colors.surface) theme.surface = style.colors.surface
  if (style.colors.muted) theme.muted = style.colors.muted
  if (style.colors.text) theme.text = style.colors.text

  if (contrastOf(theme.text, theme.background) < 3.2) {
    theme.text = luminanceOf(theme.background) > 0.45 ? '#111111' : '#ffffff'
  }
  if (contrastOf(theme.muted, theme.background) < 2) {
    theme.muted = luminanceOf(theme.background) > 0.45 ? '#5f6368' : '#c9d1d9'
  }
  if (contrastOf(theme.surface, theme.background) < 1.08) {
    theme.surface = shiftHex(theme.background, luminanceOf(theme.background) > 0.45 ? -12 : 16)
  }
  if (style.fonts.title) theme.titleFont = style.fonts.title
  if (style.fonts.body) theme.bodyFont = style.fonts.body
  theme.name = `${base.name} · AI`
  return theme
}

/**
 * 把模型 JSON 规整成 DeckSpec：限制页数/条目数、补封面和结尾、丢弃空页。
 * 结构不可用时返回 null，由调用方回退本地模板。
 */
export function normalizeDeckPlan(parsed: unknown, brief: DeckBrief): DeckSpec | null {
  const object = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  if (!object) return null
  const rawPages = Array.isArray(object.pages)
    ? object.pages
    : Array.isArray(object.slides)
      ? object.slides
      : Array.isArray(parsed)
        ? (parsed as unknown[])
        : null
  if (!rawPages) return null

  // 最多 12 页模型内容，留出自动补的封面/结尾，最终不超过 14 页
  const pages = normalizeSlideItems(rawPages.slice(0, 12), brief)
  if (pages.length < 4) return null
  if (pages[0]?.kind !== 'cover') {
    pages.unshift({ kind: 'cover', title: defaultTitle('cover', brief), subtitle: brief.projectType })
  }
  if (pages[pages.length - 1]?.kind !== 'closing') {
    pages.push({ kind: 'closing', title: '谢谢观看', subtitle: '下一步：根据讨论补充数据与行动项' })
  }
  const style = normalizeStyle(object.style)
  const theme = style ? mergeTheme(brief.theme, style) : brief.theme
  return {
    ...brief,
    topic: brief.topic.trim() || '未命名演示',
    pages,
    theme,
  }
}

/** 对话规划也复用字段检查，但不强制页数或自动增补封面、结尾。 */
export function normalizeSlideItems(rawPages: unknown[], brief: DeckBrief): SlideSpec[] {
  const pages: SlideSpec[] = []
  for (const raw of rawPages) {
    if (!raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const kindKey = asText(record.kind ?? record.type ?? record.layout, 24)
      .toLowerCase()
      .replace(/[\s_]+/g, '-')
    const kind = Object.prototype.hasOwnProperty.call(KIND_ALIASES, kindKey)
      ? KIND_ALIASES[kindKey]
      : inferKind(record)
    if (!kind) continue

    const item: SlideSpec = { kind, title: asText(record.title ?? record.heading, 36) || defaultTitle(kind, brief) }
    const subtitle = asText(record.subtitle ?? record.subhead, 90)
    if (subtitle) item.subtitle = subtitle
    const points = asList(record.points ?? record.bullets ?? record.items, 6)
    if (points.length > 0) item.points = points
    const cards = asCards(record.cards)
    if (cards.length > 0) item.cards = cards
    const columns = asColumns(record.columns)
    if (columns.length > 0) item.columns = columns
    const milestones = asMilestones(record.milestones)
    if (milestones.length > 0) item.milestones = milestones
    if (kind === 'table') {
      const table = asTableSpec(record.table, record)
      if (!table) continue
      item.table = table
      if (!asText(record.title, 36)) {
        const nestedTitle = asText(
          (record.table as Record<string, unknown> | undefined)?.title,
          40,
        )
        if (nestedTitle) item.title = nestedTitle
      }
    }
    if (kind === 'chart') {
      const chart = asChartSpec(record.chart, record)
      if (!chart) continue
      item.chart = chart
      if (!asText(record.title, 36) && chart.title) item.title = chart.title
    }
    if (kind === 'smartart') {
      const smartart = asSmartArtSpec(record.smartart, record)
      if (!smartart) continue
      item.smartart = smartart
    }
    const quote = asText(record.quote ?? record.quotation, 160)
    if (quote) item.quote = quote
    const source = asText(record.source ?? record.author, 60)
    if (source) item.source = source
    const note = asText(record.note ?? record.imageHint ?? record.chart, 60)
    if (note) item.note = note
    if (kind === 'cover' || kind === 'content') {
      const imageQuery = asText(record.imageQuery ?? record.image_query ?? record.image, 60)
      if (imageQuery) item.imageQuery = imageQuery
    }
    if (kind === 'content') {
      const rawLayout = asText(record.layout, 24).toLowerCase().replace(/[\s_]+/g, '-')
      const layoutMap: Record<string, SlideContentLayout> = {
        text: 'text',
        none: 'text',
        right: 'image-right',
        'image-right': 'image-right',
        left: 'image-left',
        'image-left': 'image-left',
        full: 'image-full',
        'image-full': 'image-full',
      }
      const layout = layoutMap[rawLayout]
      if (layout) item.layout = layout
    }
    pages.push(item)
  }

  return pages
}

/** 生成结构：优先 LLM，失败回退 buildDeckSpec；两个分支都返回可渲染的 DeckSpec。 */
export async function planDeckForBrief(brief: DeckBrief): Promise<DeckPlan> {
  try {
    const completion = await lightrAgentService.complete({
      system: DECK_PLAN_SYSTEM,
      prompt: buildDeckPrompt(brief),
      maxTokens: 6000,
      temperature: 0.5,
    })
    const parsed = extractJsonObject(completion.text)
    const spec = parsed ? normalizeDeckPlan(parsed, brief) : null
    if (!spec) return { spec: buildDeckSpec(brief), source: 'local', reason: 'AI 返回的结构不完整' }
    return { spec, source: 'llm' }
  } catch (error) {
    return {
      spec: buildDeckSpec(brief),
      source: 'local',
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}
