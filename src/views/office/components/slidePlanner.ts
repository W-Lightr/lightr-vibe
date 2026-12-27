import { lightrAgentService } from '../../../services/lightrAgentService'
import { createId } from '../../../utils/id'
import { extractJsonObject, normalizeSlideItems } from './deckPlan'
import type { DeckSpec, SlideSpec } from './deckTemplates'
import { SLIDE_THEMES } from './slideTheme'

const outlinePrompt = [
  '根据对话中的最新要求和用户资料编排演示，遵循用户语言。只输出一个 JSON 对象。',
  '仅当缺少会实质改变内容的信息时，返回 {"question":"一个具体问题"}。已给的信息不要重复询问。',
  '信息足够时输出 {"topic":"主题","audience":"受众","projectType":"用途","pages":[...]}。',
  'pages 按最终顺序列全，严格服从用户指定页数，短演示无需额外封面结尾。每页围绕一个观点，前后有逻辑关联。',
  '编辑已有大纲时，未改写的页面只写 {"reuse":原页码}，页码从 1 起。移动也要复用，删除则省略。合并、改写或新增时写完整新页。',
  '为便于尽快展示，前两页和所有改写页直接写完整内容。其他新页可先写 {"title":"页标题","intent":"观点、依据与表达方式"}，稍后再展开。',
].join('\n')

const fields = [
  '完整页必须有 title 和 kind。标题简短明确，正文每条不超过 40 字。可用 source 记录来自资料的出处。',
  'cover、section、closing 写 subtitle。content、agenda 写 points 字符串数组。quote 写 quote 和 source。',
  'comparison 写 columns:[{title,points}]，timeline 写 milestones:[{time,title}]，kpi 写 cards:[{value,label}]。',
  'table 写 table:{headers,rows}，chart 写 chart:{type:bar/line/pie,categories,series:[{name,values}]}，values 是与分类等长的数字数组。',
  '流程或层级用 smartart:{type:process/cycle/hierarchy/list,nodes:[{title,desc}]}，kind 为 smartart。封面和正文用 imageQuery 提供 2–5 个可视化主体的英文检索词。避免私人姓名、内部代号或敏感信息。图文页聚焦一个具体场景，与图表和流程页交替。',
  '所有数据、引用及来源必须有资料依据，缺失的数据写“待补充”，改用 content，禁止捏造或用示例填充。不要输出图片链接。',
].join('\n')

type JsonRecord = Record<string, unknown>

function record(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('模型返回的内容格式有误，请重试。')
  }
  return value as JsonRecord
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

async function complete(system: string, context: unknown, signal: AbortSignal): Promise<JsonRecord> {
  signal.throwIfAborted()
  const result = await lightrAgentService.complete({
    system,
    // 草稿可能含已下载的图片，不把图片字节重新发送给模型。
    prompt: JSON.stringify(context, (key, value) => key === 'imageSrc' ? undefined : value),
    maxTokens: 4800,
    temperature: 0.3,
  })
  // 桌面端补全无法中途取消，暂停后丢弃已发出请求的回执。
  signal.throwIfAborted()
  return record(extractJsonObject(result.text))
}

function readPage(raw: JsonRecord, spec: DeckSpec): SlideSpec {
  const title = clean(raw.title)
  const [page] = normalizeSlideItems([raw], spec)
  if (!title || !page) throw new Error('大纲缺少标题或页面内容，请重试。')
  if (page.chart) {
    // 旧的模板容错会给缺失的值补零。对话生成不允许把缺测值当成 0。
    const chart = record(raw.chart)
    const count = page.chart.categories.length
    if (
      !Array.isArray(chart.series) || chart.series.length !== page.chart.series.length ||
      !chart.series.every((series) => {
        const { values } = record(series)
        return Array.isArray(values) && values.length === count && values.every(Number.isFinite)
      })
    ) {
      throw new Error(`「${title}」图表数据不完整，请提供各项数值。`)
    }
  }
  const missing = {
    content: !page.points?.length,
    agenda: !page.points?.length,
    comparison: !page.columns?.length,
    timeline: !page.milestones?.length,
    kpi: !page.cards?.length,
    quote: !page.quote,
  }
  if (Object.entries(missing).some(([kind, absent]) => kind === page.kind && absent)) {
    throw new Error(`「${title}」缺少正文，请重试或补充资料。`)
  }
  return { ...page, title, pageId: createId('outline') }
}

/** emit 仅更新对话中的临时预览，整份大纲完成后才交给调用方确认。 */
export async function planConversation(
  messages: string[],
  current: DeckSpec | null,
  emit: (spec: DeckSpec) => void,
  signal: AbortSignal,
): Promise<{ question: string } | { spec: DeckSpec }> {
  const context = { messages, current: current?.pages }
  const result = await complete(`${outlinePrompt}\n${fields}`, context, signal)
  const question = clean(result.question)
  if (question) return { question }
  if (!Array.isArray(result.pages) || !result.pages.length) throw new Error('未收到大纲，请重试。')
  const roster = result.pages.map(record)
  const spec: DeckSpec = {
    topic: clean(result.topic) || current?.topic || clean(roster[0].title),
    projectType: clean(result.projectType) || current?.projectType || '',
    audience: clean(result.audience) || current?.audience || '',
    focus: current?.focus ?? [],
    theme: current?.theme ?? SLIDE_THEMES[0],
    pages: [],
  }
  const reused = new Set<number>()
  for (let index = 0; index < roster.length; index++) {
    signal.throwIfAborted()
    const item = roster[index]
    let page: SlideSpec
    if (item.reuse !== undefined) {
      const number = Number(item.reuse)
      const original = current?.pages[number - 1]
      if (!Number.isInteger(number) || !original || reused.has(number)) {
        throw new Error('大纲中引用的原页码重复或不存在，请重试。')
      }
      reused.add(number)
      page = original
    } else if (clean(item.intent) && !item.kind) {
      const detail = await complete(
        '只展开指定页面。返回单个完整页面 JSON 对象，保留标题，不重复其他页的论点。\n' + fields,
        { ...context, roster, target: index + 1 },
        signal,
      )
      page = readPage({ ...detail, title: item.title }, spec)
    } else {
      page = readPage(item, spec)
    }
    spec.pages.push(page)
    emit({ ...spec, pages: [...spec.pages] })
  }
  signal.throwIfAborted()
  return { spec }
}

/** 只选择表达方式。标题、要点、数字及顺序均从已确认的大纲读取。 */
export async function refinePage(spec: DeckSpec, index: number, signal: AbortSignal): Promise<DeckSpec> {
  signal.throwIfAborted()
  const page = spec.pages[index]
  if (!page) throw new Error('找不到要生成的页面。')
  if (page.kind !== 'content' || !page.points?.length) return spec
  const canDiagram = !page.imageSrc && page.points.length >= 2 &&
    page.points.every((point) => point.length <= 20)
  if (!canDiagram && !page.imageSrc && !page.imageQuery) return spec
  const { layout } = await complete(
    '依据 theme.name 中的风格及用户自定义布局要求，并结合前后页节奏，为当前正文选择布局，仅输出 {"layout":"..."}。' +
    '有图可选 image-left、image-right、image-full。无图时明确顺序的步骤选 process，平行短语选 list，其他选 text。',
    {
      theme: spec.theme,
      page,
      hasImage: !!(page.imageSrc || page.imageQuery),
      previous: spec.pages[index - 1]?.kind,
      next: spec.pages[index + 1]?.kind,
    },
    signal,
  )
  const pages = [...spec.pages]
  if (canDiagram && (layout === 'list' || layout === 'process')) {
    pages[index] = { ...page, kind: 'smartart', smartart: { type: layout, nodes: page.points.map(title => ({ title })) } }
  } else if (layout === 'image-left' || layout === 'image-right' || layout === 'image-full') {
    pages[index] = { ...page, layout }
  }
  return { ...spec, pages }
}
