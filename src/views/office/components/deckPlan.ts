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
  type SlideMilestoneSpec,
  type SlideSpec,
  type SlideSpecKind,
} from './deckTemplates'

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
    '',
    '请规划 8–12 页，输出 JSON：',
    '{"pages":[{"kind":"cover","title":"...","subtitle":"..."},{"kind":"agenda","title":"目录","points":["..."]},{"kind":"content","title":"...","points":["..."],"note":"配图/图表建议"}]}',
    '',
    `kind 只能取：${KINDS.join('、')}。各 kind 的字段：`,
    '- cover：title、subtitle、可选 imageQuery',
    '- agenda：points（4–6 条）',
    '- content：points（3–5 条）、可选 note（配图/图表建议）、可选 imageQuery',
    '- kpi：cards（2–4 个 {value,label,note}）',
    '- comparison：columns（2–3 组 {title,points}）',
    '- timeline：milestones（3–6 个 {time,title,done}，done 为布尔值）',
    '- quote：quote、source',
    '- section：title、subtitle',
    '- closing：title、subtitle',
    '',
    '关于 imageQuery：只给 cover 和确实适合放照片的 content 填写，',
    '用 2–4 个英文关键词描述真实场景（如 "team meeting whiteboard"、"city skyline night"）；',
    '数据、对比、时间线、引用、章节页不要填，纯文字页不要为了配图而配图。',
    '',
    '要求：',
    '1. 第一页必须是 cover，最后一页是 closing；',
    '2. 标题不超过 18 个汉字，每条要点不超过 40 字；',
    '3. 结构要有叙事逻辑（背景 → 进展 → 数据 → 风险 → 下一步），不要连续使用同一种版式；',
    '4. 不确定的数字标注“示例”，不要编造精确数据；',
    '5. 全中文，不要留有英文占位符或 TODO。',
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
    case 'closing':
      return '谢谢观看'
    default:
      return '正文'
  }
}

function inferKind(record: Record<string, unknown>): SlideSpecKind | null {
  if (Array.isArray(record.cards) && asCards(record.cards).length > 0) return 'kpi'
  if (Array.isArray(record.columns) && asColumns(record.columns).length > 0) return 'comparison'
  if (Array.isArray(record.milestones) && asMilestones(record.milestones).length > 0) return 'timeline'
  if (asText(record.quote, 80)) return 'quote'
  if (asText(record.title, 40)) return 'content'
  return null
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

  const pages: SlideSpec[] = []
  // 最多 12 页模型内容，留出自动补的封面/结尾，最终不超过 14 页
  for (const raw of rawPages.slice(0, 12)) {
    if (!raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const kindKey = asText(record.kind ?? record.type ?? record.layout, 24)
      .toLowerCase()
      .replace(/[\s_]+/g, '-')
    const kind = KIND_ALIASES[kindKey] ?? inferKind(record)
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
    pages.push(item)
  }

  if (pages.length < 4) return null
  if (pages[0]?.kind !== 'cover') {
    pages.unshift({ kind: 'cover', title: defaultTitle('cover', brief), subtitle: brief.projectType })
  }
  if (pages[pages.length - 1]?.kind !== 'closing') {
    pages.push({ kind: 'closing', title: '谢谢观看', subtitle: '下一步：根据讨论补充数据与行动项' })
  }
  return {
    ...brief,
    topic: brief.topic.trim() || '未命名演示',
    pages,
  }
}

/** 生成结构：优先 LLM，失败回退 buildDeckSpec；两个分支都返回可渲染的 DeckSpec。 */
export async function planDeckForBrief(brief: DeckBrief): Promise<DeckPlan> {
  try {
    const completion = await lightrAgentService.complete({
      system: DECK_PLAN_SYSTEM,
      prompt: buildDeckPrompt(brief),
      maxTokens: 4000,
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
