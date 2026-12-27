import { lightrAgentService } from '../../../services/lightrAgentService'
import { createId } from '../../../utils/id'
import type { SlidePage } from '../../../types/office'
import type { SlideVisualPlan } from '../../../types/slideDesign'
import { extractJsonObject, normalizeSlideItems } from './deckPlan'
import type { DeckSpec, SlideSpec } from './deckTemplates.ts'
import { LIGHT_EXECUTOR_RULES, styleSpecExcerpt } from './pptMaster.ts'
import { parseConstrainedSvg, type SvgNode } from './slideSvg.ts'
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

/** 将画布上现有 SlidePage 还原为 SlideSpec（用于历史文稿续写上下文与局部重设计/重排版）。 */
export function slideSpecFromCanvasPage(page: SlidePage): SlideSpec {
  const titleEl = page.elements.find(e => e.fontSize >= 24 && e.text.trim()) ?? page.elements[0]
  const title = (titleEl?.text.split('\n')[0].trim() || page.title || '未命名页面').slice(0, 60)
  const otherLines = page.elements
    .filter(e => e.id !== titleEl?.id)
    .flatMap(e => e.text.split('\n'))
    .map(s => s.replace(/^[•·●▪*\-]\s*/, '').trim())
    .filter(Boolean)
  const chart = page.charts?.[0]
  const table = page.tables?.[0]
  const sa = page.smartarts?.[0]
  if (chart) {
    return {
      kind: 'chart', title,
      chart: { type: chart.kind, categories: [...chart.categories], series: chart.series.map(s => ({ name: s.name, values: [...s.values] })) },
      note: otherLines[0], source: extractSourceFromNotes(page.notes),
    }
  }
  if (table && table.cells.length > 1) {
    return { kind: 'table', title, table: { headers: [...table.cells[0]], rows: table.cells.slice(1).map(r => [...r]) }, subtitle: otherLines[0], source: extractSourceFromNotes(page.notes) }
  }
  if (sa) return { kind: 'smartart', title, smartart: { type: sa.kind, nodes: sa.nodes.map(n => ({ ...n })) } }
  return { kind: 'content', title, points: otherLines.slice(0, 6).length ? otherLines.slice(0, 6) : [title], source: extractSourceFromNotes(page.notes) }
}

function extractSourceFromNotes(notes?: string): string | undefined {
  const line = notes?.split('\n').find(l => l.startsWith('来源：') || l.startsWith('图片来源：'))
  if (!line) return undefined
  const value = line.replace(/^来源：|^图片来源：/, '').trim()
  return value && !value.startsWith('本地 SVG') ? value.slice(0, 80) : undefined
}

/**
 * 从模型返回中提炼「只包含新增页」的条目：剔除 reuse 引用，去掉误带在头部的原有大纲标题，截取请求的新增数量。
 * 纯函数，单独导出便于 Node 测试。
 */
export function selectAdditionalRawPages(rawPages: unknown[], existingTitles: string[], count: number): Record<string, unknown>[] {
  const records = rawPages
    .filter((r): r is JsonRecord => Boolean(r && typeof r === 'object' && !Array.isArray(r)))
    .filter(r => r.reuse === undefined)
  const existingSet = new Set(existingTitles.map(t => t.trim()).filter(Boolean))
  let start = 0
  while (start < records.length && records.length - start > count) {
    const title = clean(records[start].title)
    if (title && existingSet.has(title)) start += 1
    else break
  }
  return records.slice(start, start + count)
}

/** 续写或插页大纲：上下文包含已有文稿大纲、主题与指令，但输出 spec.pages 只含新增页（展示“新增大纲”）。 */
export async function planAdditionalPages(
  instruction: string,
  existingSpec: DeckSpec | null,
  existingSlides: SlidePage[],
  kind: 'continue' | 'insert',
  count: number,
  signal: AbortSignal,
): Promise<DeckSpec> {
  const existingTitles = existingSlides.length
    ? existingSlides.map(p => p.title || slideSpecFromCanvasPage(p).title)
    : (existingSpec?.pages.map(p => p.title) ?? [])
  const fallbackTheme = existingSpec?.theme ?? SLIDE_THEMES[0]
  const outlineSystem = [
    kind === 'continue'
      ? '你正在续写一份已经确认过设计的演示文稿。只规划“新增”页面，绝不重复已有页面的标题或论点，不要输出 reuse 字段。'
      : '你正在一份已有演示文稿的指定位置插入新页。只规划“新增插入”的页面，不修改其他页，不输出 reuse 字段。',
    `本次需要新增 ${count} 页（按逻辑顺序）。每页围绕一个具体观点，正文要点精炼（每条 ≤36 字），与已有页前后衔接。`,
    fields,
    '只输出一个 JSON 对象：{"topic":"...","pages":[完整新增页 JSON,...]}，不要输出已有页。',
  ].join('\n')
  const context = {
    instruction,
    targetNewCount: count,
    existingOutline: existingTitles.map((title, i) => ({ index: i + 1, title, kind: existingSlides[i]?.charts?.length ? 'chart' : existingSlides[i]?.tables?.length ? 'table' : undefined })),
    topic: existingSpec?.topic ?? '',
    audience: existingSpec?.audience ?? '',
    projectType: existingSpec?.projectType ?? '',
    themeName: fallbackTheme.name,
    styleId: existingSpec?.styleId ?? fallbackTheme.styleId ?? 'consulting-decision',
  }
  const result = await complete(outlineSystem, context, signal)
  const rawPages = Array.isArray(result.pages) ? result.pages : []
  const selected = selectAdditionalRawPages(rawPages, existingTitles, count)
  if (!selected.length) throw new Error('未收到有效的新增大纲，请重试。')
  const baseSpec: DeckSpec = existingSpec ?? {
    topic: clean(result.topic) || instruction.slice(0, 40),
    audience: '',
    projectType: '',
    focus: [],
    theme: fallbackTheme,
    pages: [],
  }
  const pages = selected.map(raw => {
    const page = readPage({ ...raw }, baseSpec)
    return { ...page, imageQuery: page.imageQuery ?? (clean(raw.imageQuery) || undefined) }
  })
  return {
    ...baseSpec,
    topic: clean(result.topic) || baseSpec.topic,
    styleId: baseSpec.styleId || baseSpec.theme.styleId || 'consulting-decision',
    pages,
  }
}

/** 局部重设计：优先让模型在保留原文案事实的前提下重写 SlideSpec 表达载体；模型失败时回退从画布内容重建，保证可离线重排版。 */
export async function planRedesignPages(
  instruction: string,
  targets: { page: SlidePage; index: number }[],
  baseSpec: DeckSpec | null,
  signal: AbortSignal,
): Promise<DeckSpec> {
  const items = targets.map(t => slideSpecFromCanvasPage(t.page))
  const fallbackTheme = baseSpec?.theme ?? SLIDE_THEMES[0]
  const base: DeckSpec = baseSpec ?? {
    topic: targets[0]?.page.title ?? '演示重设计',
    audience: '', projectType: '', focus: [],
    theme: fallbackTheme, pages: items,
  }
  try {
    const system = [
      '根据用户对指定页面的重设计/重排要求，输出对应数量与顺序的完整 SlideSpec 页面 JSON。',
      '默认必须保留每页原有的核心观点、标题文字与所有数值事实（若用户明确要求改文字才改）；可为更适合视觉呈现选择 kind（content/kpi/comparison/timeline/quote/chart/smartart）并给出 points/columns/cards 等结构化字段。不要输出 imageSrc，不要编造数据。',
      fields,
      '只输出 {"pages":[...]}。',
    ].join('\n')
    const result = await complete(system, {
      instruction,
      theme: base.theme,
      pages: targets.map((t, i) => ({ current: items[i], manualNotes: t.page.notes?.slice(0, 400) })),
    }, signal)
    if (Array.isArray(result.pages) && result.pages.length === targets.length) {
      const parsed = (result.pages as JsonRecord[]).map((raw, i) => {
        const p = readPage({ ...items[i], ...raw, kind: clean(raw.kind) || items[i].kind }, base)
        // 默认保留原标题，除非用户明确要求改文字
        if (!/改标题|标题改|标题换/.test(instruction)) p.title = items[i].title
        p.pageId = items[i].pageId || createId('outline')
        return p
      })
      return { ...base, pages: parsed }
    }
  } catch (cause) {
    if (signal.aborted) throw cause
    // 模型不可用/超时时回退本地已有内容重建，保证重设计流程仍可预览和生成。
  }
  return { ...base, styleId: base.styleId || base.theme.styleId || 'consulting-decision', pages: items }
}

function extractSvgMarkup(text: string): string | null {
  if (!text || typeof text !== 'string') return null
  const fenced = text.match(/```(?:xml|svg)?\s*([\s\S]*?)```/i)
  const source = fenced ? fenced[1] : text
  const start = source.indexOf('<svg')
  const end = source.lastIndexOf('</svg>')
  if (start < 0 || end <= start) return null
  return source.slice(start, end + 6).trim()
}

export interface AgentSvgResult {
  svg: string
}

/**
 * 让 Agent 参考真实模板骨架与视觉方案创作整页受限 SVG。
 * 超时、非法 SVG、安全违规、缺标题/正文或过期响应一律返回 null（由调用方使用本地模板构图），绝不向画布写入坏结果。
 */
export async function composeAgentPageSvg(
  input: {
    spec: DeckSpec
    item: SlideSpec
    plan: SlideVisualPlan
    referenceSvg: string
    styleId: string
  },
  signal: AbortSignal,
  options: { timeoutMs?: number; isStale?: () => boolean } = {},
): Promise<AgentSvgResult | null> {
  const timeoutMs = options.timeoutMs ?? 60_000
  const controller = new AbortController()
  const relayAbort = () => controller.abort()
  if (signal.aborted) return null
  signal.addEventListener('abort', relayAbort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error('Agent SVG 生成超时'))
      }, timeoutMs)
    })
    const system = [
      '你是资深演示视觉设计师。参考给定的 ppt-master 布局骨架与逐页视觉方案，输出一张完整页面的受约束 SVG。',
      LIGHT_EXECUTOR_RULES,
      `【当前风格规范摘要】\n${styleSpecExcerpt(input.styleId, 1800)}`,
      '要求：根 <svg viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg">；文字只使用给定大纲中的真实内容（标题、要点、数据、来源），禁止 {{}} 占位符；每个文本块位置互不重叠，正文 ≥18 SVG px；图片只写 <g data-pptx-placeholder="picture" data-pptx-bounds="x y w h" data-asset="main"/> 且不要写 image href（宿主绑定素材）；原生图表/表格写 <g data-native-chart="main" data-pptx-bounds="x y w h"/> 或 <g data-native-table="main" data-pptx-bounds="x y w h"/>。只输出 <svg> 本身。',
    ].join('\n')
    const prompt = JSON.stringify({
      item: input.item,
      visualPlan: input.plan,
      theme: input.spec.theme,
      referenceLayoutSvg: input.referenceSvg,
    }, (k, v) => (k === 'imageSrc' ? undefined : v))
    // 直接调用一次性补全拿原始文本（SVG 原文不是 JSON，不能走 extractJsonObject，也不要二次 stringify prompt）。
    const work = lightrAgentService.complete({
      system,
      prompt,
      maxTokens: 4800,
      temperature: 0.4,
    })
    const result = await Promise.race([work, timeoutPromise])
    signal.removeEventListener('abort', relayAbort)
    signal.throwIfAborted()
    if (options.isStale?.()) return null
    if (!result || typeof result.text !== 'string') return null
    const markup = extractSvgMarkup(result.text)
    if (!markup) return null
    const parsed = parseConstrainedSvg(markup)
    const svgText = collectSvgText(parsed.root)
    const compactText = svgText.replace(/\s+/g, '')
    if (markup.includes('{{') || !compactText) return null
    // 标题核心字符应出现在 SVG 文本中（允许折行/换行）
    const titleProbe = input.item.title.replace(/\s+/g, '').slice(0, 8)
    if (titleProbe && !compactText.includes(titleProbe)) return null
    return { svg: markup }
  } catch {
    return null
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    signal.removeEventListener('abort', relayAbort)
  }
}

function collectSvgText(node: SvgNode): string {
  let out = node.text
  for (const child of node.children) out += collectSvgText(child)
  return out
}
