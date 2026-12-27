// ppt-master 资源目录、风格规范访问、溯源标注与真实 SVG 模板 → 受限 SVG → 原生 SlidePage 编译器。
// 纯 TypeScript（仅依赖无运行时外部库的内部模块），在浏览器、Tauri 与 Node 测试中行为完全一致。
import type { SlideChartElement, SlidePage, SlidePageDesignMeta, SlideTableElement, TemplateProvenance } from '../../../types/office'
import type { SlideVisualPlan } from '../../../types/slideDesign'
import type { DeckSpec, SlideSpec } from './deckTemplates.ts'
import { PPT_MASTER_FILES, PPT_MASTER_LICENSE, PPT_MASTER_MANIFEST } from './pptMasterBundle.ts'
import { blendHex, compositeOver, contrastRatioHex, ensureContrast, isDarkColor, relativeLuminance } from './slideColor.ts'
import { convertSvgToSlide, convertSvgToSlideSync, escapeXmlText, parseConstrainedSvg, type SvgNode, type SvgConvertOptions, type SvgConvertResult, type ChartBindingInput, type TableBindingInput, type SmartArtBindingInput, type SvgAssetBinding } from './slideSvg.ts'
import { slideFontFace, themeDesignProfile, type SlideTheme, type ThemeDesignProfile } from './slideTheme.ts'

export const PPT_MASTER_INFO = {
  name: PPT_MASTER_MANIFEST.upstream.name,
  version: PPT_MASTER_MANIFEST.upstream.version,
  tag: PPT_MASTER_MANIFEST.upstream.tag ?? '',
  commit: PPT_MASTER_MANIFEST.upstream.commit,
  shortCommit: PPT_MASTER_MANIFEST.upstream.shortCommit,
  repository: PPT_MASTER_MANIFEST.upstream.repository,
  license: PPT_MASTER_MANIFEST.upstream.license,
  copyright: PPT_MASTER_MANIFEST.upstream.copyright,
  bundledLicensePath: PPT_MASTER_MANIFEST.upstream.bundledLicensePath,
  licenseText: PPT_MASTER_LICENSE,
} as const

/** 生成溯源信息（嵌入文稿设计状态、页面元数据与模型输出标注）。 */
export function pptMasterProvenance(styleId = 'consulting-decision'): TemplateProvenance {
  return {
    source: 'ppt-master',
    styleId,
    repository: PPT_MASTER_INFO.repository,
    version: PPT_MASTER_INFO.version,
    commit: PPT_MASTER_INFO.commit,
    shortCommit: PPT_MASTER_INFO.shortCommit,
    license: PPT_MASTER_INFO.license,
    licensePath: PPT_MASTER_INFO.bundledLicensePath,
  }
}

export interface LayoutAssetInfo {
  id: string
  pack: string
  layoutKey: string
  layoutName: string
  localPath: string
  sourcePath: string
  sha256: string
  family: string
  polarity: 'dark' | 'light'
  pictureSlots: number
  chartSlots: number
  tableSlots: number
  maxBodyChars: number
  tags: string[]
}

const LAYOUT_META: Record<string, { family: string; polarity: 'dark' | 'light'; maxBodyChars: number; tags: string[] }> = {
  'editorial_bleed:hero_full': { family: 'full-bleed-bottom', polarity: 'dark', maxBodyChars: 70, tags: ['cover', 'hero', 'full-bleed'] },
  'editorial_bleed:hero_side_scrim': { family: 'full-bleed-side-scrim', polarity: 'dark', maxBodyChars: 120, tags: ['cover', 'content', 'hero', 'full-bleed'] },
  'editorial_bleed:split_bleed': { family: 'bleed-left-split', polarity: 'dark', maxBodyChars: 110, tags: ['content', 'image-left', 'split'] },
  'editorial_bleed:split_bleed_reverse': { family: 'bleed-right-split', polarity: 'dark', maxBodyChars: 110, tags: ['content', 'image-right', 'split'] },
  'editorial_bleed:chapter_full': { family: 'chapter-bleed', polarity: 'dark', maxBodyChars: 60, tags: ['section'] },
  'editorial_bleed:quote_over_image': { family: 'quote-bleed', polarity: 'dark', maxBodyChars: 90, tags: ['quote'] },
  'editorial_bleed:triptych': { family: 'triptych', polarity: 'dark', maxBodyChars: 90, tags: ['content', 'multi-image', 'triptych'] },
  'editorial_bleed:image_grid_four': { family: 'image-grid-four', polarity: 'dark', maxBodyChars: 80, tags: ['content', 'multi-image', 'grid'] },
  'editorial_bleed:full_statement': { family: 'dark-statement', polarity: 'dark', maxBodyChars: 70, tags: ['closing', 'statement', 'hero'] },
  'editorial_bleed:closing_full': { family: 'closing-bleed', polarity: 'dark', maxBodyChars: 60, tags: ['closing', 'full-bleed'] },
  'presentation_core:title_slide': { family: 'title-core', polarity: 'light', maxBodyChars: 60, tags: ['cover'] },
  'presentation_core:title_content': { family: 'title-content', polarity: 'light', maxBodyChars: 420, tags: ['content', 'agenda', 'text'] },
  'presentation_core:section_header': { family: 'section-core', polarity: 'light', maxBodyChars: 90, tags: ['section'] },
  'presentation_core:two_content': { family: 'two-column', polarity: 'light', maxBodyChars: 360, tags: ['content', 'two-column'] },
  'presentation_core:comparison': { family: 'comparison', polarity: 'light', maxBodyChars: 360, tags: ['comparison', 'data'] },
  'presentation_core:title_only': { family: 'whitespace-title', polarity: 'light', maxBodyChars: 20, tags: ['whitespace'] },
  'presentation_core:blank': { family: 'blank', polarity: 'light', maxBodyChars: 0, tags: ['blank'] },
  'presentation_core:content_caption': { family: 'caption-asymmetric', polarity: 'light', maxBodyChars: 360, tags: ['content', 'asymmetric', 'text'] },
  'presentation_core:picture_caption': { family: 'picture-caption-left', polarity: 'light', maxBodyChars: 110, tags: ['content', 'image-left', 'picture'] },
  'presentation_core:hero_statement': { family: 'hero-statement', polarity: 'light', maxBodyChars: 90, tags: ['content', 'quote', 'closing', 'whitespace', 'statement'] },
  'presentation_core:editorial_split': { family: 'editorial-split-right', polarity: 'light', maxBodyChars: 150, tags: ['content', 'image-right', 'asymmetric'] },
  'presentation_core:three_card': { family: 'three-card', polarity: 'light', maxBodyChars: 260, tags: ['content', 'cards', 'kpi'] },
  'presentation_core:kpi_dashboard': { family: 'kpi-grid', polarity: 'light', maxBodyChars: 160, tags: ['kpi', 'data'] },
  'presentation_core:process_timeline': { family: 'timeline', polarity: 'light', maxBodyChars: 160, tags: ['timeline', 'smartart', 'process'] },
  'presentation_core:data_story': { family: 'data-story', polarity: 'light', maxBodyChars: 120, tags: ['chart', 'table', 'data'] },
  'presentation_core:title_picture': { family: 'banner-picture', polarity: 'light', maxBodyChars: 30, tags: ['content', 'banner', 'image-full'] },
  'presentation_core:two_picture_caption': { family: 'two-picture', polarity: 'light', maxBodyChars: 100, tags: ['content', 'multi-image'] },
  'presentation_core:screenshot_focus': { family: 'screenshot-focus', polarity: 'light', maxBodyChars: 130, tags: ['content', 'image', 'evidence'] },
  'presentation_core:chart_insight': { family: 'chart-insight', polarity: 'light', maxBodyChars: 120, tags: ['chart', 'data'] },
  'presentation_core:table_summary': { family: 'table-summary', polarity: 'light', maxBodyChars: 110, tags: ['table', 'data'] },
}

export const LAYOUT_ASSETS: LayoutAssetInfo[] = PPT_MASTER_MANIFEST.assets
  .filter(asset => asset.kind === 'layout-svg')
  .map(asset => {
    const layoutKey = asset.layoutKey ?? asset.id
    const meta = LAYOUT_META[asset.id] ?? { family: layoutKey, polarity: 'light', maxBodyChars: 120, tags: ['content'] }
    return {
      id: asset.id,
      pack: asset.pack ?? '',
      layoutKey,
      layoutName: asset.layoutName ?? layoutKey,
      localPath: asset.localPath,
      sourcePath: asset.sourcePath,
      sha256: asset.sha256,
      family: meta.family,
      polarity: meta.polarity,
      pictureSlots: asset.pictureSlots ?? 0,
      chartSlots: asset.chartSlots ?? 0,
      tableSlots: asset.tableSlots ?? 0,
      maxBodyChars: meta.maxBodyChars,
      tags: meta.tags,
    }
  })

export const LAYOUT_ASSET_MAP: Record<string, LayoutAssetInfo> = Object.fromEntries(
  LAYOUT_ASSETS.map(info => [info.id, info]),
)

export function getLayoutAsset(id: string): LayoutAssetInfo | null {
  return LAYOUT_ASSET_MAP[id] ?? null
}

/** 读取 vendored 的真实模板 SVG 文本（永不读取开发机目录）。 */
export function getLayoutSvg(assetId: string): string {
  const info = LAYOUT_ASSET_MAP[assetId]
  if (!info) throw new Error('未知的 ppt-master 布局资源：' + assetId)
  const text = PPT_MASTER_FILES[info.localPath]
  if (!text) throw new Error('vendored ppt-master 资源缺失：' + info.localPath)
  return text
}

export interface StyleSpecInfo {
  id: string
  summary: string
  keywords: string[]
  sourcePath: string
  sha256: string
  markdown: string
}

export const STYLE_SPECS: StyleSpecInfo[] = PPT_MASTER_MANIFEST.stylePacks.map(style => {
  const asset = PPT_MASTER_MANIFEST.assets.find(item => item.kind === 'style-spec' && item.styleId === style.id)
  return {
    id: style.id,
    summary: style.summary,
    keywords: [...style.keywords],
    sourcePath: asset?.sourcePath ?? '',
    sha256: asset?.sha256 ?? '',
    markdown: asset ? PPT_MASTER_FILES[asset.localPath] ?? '' : '',
  }
})

export function getStyleSpec(styleId: string): StyleSpecInfo {
  return STYLE_SPECS.find(s => s.id === styleId) ?? STYLE_SPECS.find(s => s.id === 'consulting-decision') ?? STYLE_SPECS[0]
}

export function styleSpecExcerpt(styleId: string, maxChars = 2600): string {
  const spec = getStyleSpec(styleId)
  return spec.markdown.slice(0, maxChars)
}

export function getGuideMarkdown(sourcePath: string): string {
  return PPT_MASTER_FILES[sourcePath] ?? ''
}

/** 根据文稿用途推荐 ppt-master 风格方法规范（风格是方法默认，不覆盖用户选择的配色皮肤）。 */
export function recommendedStyleId(spec: Pick<DeckSpec, 'topic' | 'projectType' | 'audience' | 'pages'>): string {
  const brief = `${spec.topic} ${spec.projectType} ${spec.audience}`
  if (/学术|研究|论文|实验|课题|科研|学术答辩/.test(brief)) return 'academic-research'
  if (/发布|新品|产品推介|上市|launch/i.test(brief)) return 'product-launch'
  if (/技术|架构|工程|算法|研发|机制|代码|系统/.test(brief)) return 'technical-deepdive'
  if (/品牌|创意|营销|故事|路演|pitch/i.test(brief)) return 'creative-pitch'
  if (/演讲| keynote|主题分享|叙事|晚会/.test(brief)) return 'narrative-keynote'
  return 'consulting-decision'
}

/**
 * Lightr 派生的模型提示规则卡（本地维护，非上游原文整篇拼接）。
 * 每条规则注明派生自 vendored commit 中的具体文件与章节，完整原文在 PPT_MASTER_FILES 中可追溯。
 */
export const LIGHT_EXECUTOR_RULES = [
  '【规则来源】派生自 ppt-master v8.0.2 (55c6df11) 的 references/shared-standards-core.md §1–§6、executor-base.md §1–§3、executor-image.md §1、plan-core.md §3–§5 与 workflows/generate-pptx.md Step 6–7（MIT，Hugo He）。',
  '【画布】viewBox="0 0 1280 720"（16:9），坐标与字号为无单位十进制数，映射到 960×540 时统一乘 0.75（16px SVG 正文下限 = 12pt）。',
  '【安全硬约束】禁止 script、事件属性(on*)、外部 href/src/url(http)、DOCTYPE/ENTITY/HTML命名实体(&nbsp;等)、foreignObject、style 标签、class、mask、use、filter、clip-path、animate/set；XML 保留字符只用 &amp; &lt; &gt; &quot; &apos;。',
  '【原生对象优先级】每个段落用一个 <text>（换行用直接子级 <tspan x="父x" dy="正行距">，标题行距1.2–1.3倍、正文1.4–1.6倍，text-anchor 只写在 svg/g/text 上）。优先 <rect>/<circle>/<ellipse>/<line> 与 <text>；数据图表/表格不要手绘柱子或伪造示例数据，原生图表/表格由宿主按 data-native-chart / data-native-table 槽位绑定真实数据。',
  '【图片槽位】只允许 <g data-pptx-placeholder="picture" data-pptx-bounds="x y w h" data-asset="main"/>，href 一律不写外部地址；宿主绑定已授权内部素材。禁止 1×1 占位黑图，缺图时改为无图版式而不是留黑框或空壳卡片。',
  '【对比与字色】正文与实际背景对比度 ≥4.5:1，大字 ≥3:1；原型灰（#94A3B8 等）只代表层级，上屏必须换成高对比主题色。普通正文页保持统一背景极性（浅底文稿不随机插深底正文页），深底/全幅照片+蒙版留给封面、章节、结尾与有意的视觉主图页。',
  '【全幅与蒙版】文字压在照片上仅用于 hero/章节/结尾/重点视觉页；配宽蒙版覆盖文字所在区域（约 60–75% 画布，最大不透明度 0.78），照片保持可替换、文字为原生文本框在上层。普通分析页默认照片与文字分栏干净分离。',
  '【节奏与留白】一页一个核心主张（断言式标题），证据紧邻观点；交替非对称分栏、横幅、双/三栏对比、数据页与留白呼吸页，禁止连续多页复制同一种卡片网格或只左右镜像。避免 1–2 字中文孤行。',
  '【内容真实】数据、事实、引用只能来自已确认大纲与用户资料，禁止编造基准/数值；没有的数据写“待补充”。完整来源写进 SOURCE 槽位或备注。',
].join('\n')

// ---------- 颜色与文字排版小工具 ----------

function charUnits(ch: string): number {
  const code = ch.codePointAt(0) ?? 0
  if (code > 0x2e7f) return 1
  if (/[A-Z0-9]/.test(ch)) return 0.62
  if (ch === ' ') return 0.32
  return 0.52
}

export function measureTextWidthUnits(text: string): number {
  let sum = 0
  for (const ch of text) sum += charUnits(ch)
  return sum
}

/** 按像素宽度保守折行，并消除 ≤2 个汉字的尾行孤字（executor-base cjk_orphan_wrap）。 */
export function wrapTextLines(text: string, fontSize: number, maxWidth: number): string[] {
  const width = Math.max(fontSize, maxWidth)
  const out: string[] = []
  for (const paragraph of text.split('\n')) {
    const p = paragraph.trim()
    if (!p) {
      out.push('')
      continue
    }
    let current = ''
    let units = 0
    const maxUnits = width / fontSize
    for (const ch of p) {
      const u = charUnits(ch)
      if (current && units + u > maxUnits) {
        out.push(current)
        current = ch
        units = u
      } else {
        current += ch
        units += u
      }
    }
    if (current) out.push(current)
  }
  if (out.length >= 2) {
    const last = out[out.length - 1]
    const cjkCount = (last.match(/[㐀-鿿]/g) ?? []).length
    if (cjkCount <= 2 && last.length <= 4) {
      const prev = out[out.length - 2]
      if (prev.length > 6 && measureTextWidthUnits(prev.slice(0, -2)) * fontSize <= width) {
        out[out.length - 2] = prev.slice(0, -2)
        out[out.length - 1] = prev.slice(-2) + last
      }
    }
  }
  return out.length ? out : ['']
}

function node(tag: string, attrs: Record<string, string | number | undefined> = {}, children: SvgNode[] = [], text = ''): SvgNode {
  const cleanAttrs: Record<string, string> = {}
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined) cleanAttrs[k] = String(v)
  }
  return { tag, attrs: cleanAttrs, children, text, raw: '' }
}

function serializeNode(n: SvgNode): string {
  const attrs = Object.entries(n.attrs)
    .map(([k, v]) => `${k}="${escapeXmlText(v)}"`)
    .join(' ')
  const open = attrs ? `<${n.tag} ${attrs}` : `<${n.tag}`
  const inner = (n.text ? escapeXmlText(n.text) : '') + n.children.map(serializeNode).join('')
  if (!inner && n.children.length === 0) return `${open}/>`
  return `${open}>${inner}</${n.tag}>`
}

export function serializeSvg(root: SvgNode): string {
  return serializeNode(root)
}

function cloneSvg(n: SvgNode): SvgNode {
  return { tag: n.tag, attrs: { ...n.attrs }, children: n.children.map(cloneSvg), text: n.text, raw: n.raw }
}

const templateCache = new Map<string, SvgNode>()
function templateRoot(assetId: string): SvgNode {
  // 以 SVG 文本本身作缓存键：替换资源内容后立即重新解析，不会复用旧 AST。
  const raw = getLayoutSvg(assetId)
  let cached = templateCache.get(raw)
  if (!cached) {
    cached = parseConstrainedSvg(raw).root
    if (templateCache.size >= 96) {
      const oldest = templateCache.keys().next().value
      if (oldest !== undefined) templateCache.delete(oldest)
    }
    templateCache.set(raw, cached)
  }
  return cloneSvg(cached)
}

function parseBounds(raw: string | undefined): [number, number, number, number] | null {
  if (!raw) return null
  const parts = raw.trim().split(/[\s,]+/).map(Number)
  if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return null
  return [parts[0], parts[1], parts[2], parts[3]]
}

function formatBounds(b: [number, number, number, number]): string {
  return b.map(n => Math.round(n * 100) / 100).join(' ')
}

function pointsOf(item: SlideSpec): string[] {
  if (item.points?.length) return item.points.filter(Boolean)
  if (item.columns?.length) return item.columns.flatMap(c => c.points)
  if (item.cards?.length) return item.cards.map(c => `${c.label}：${c.value}${c.note ? '（' + c.note + '）' : ''}`)
  if (item.milestones?.length) return item.milestones.map(m => `${m.time} · ${m.title}`)
  if (item.subtitle) return [item.subtitle]
  return []
}

function bulletLines(points: string[], bulleted: boolean): string {
  return points.map(p => (bulleted ? `• ${p}` : p)).join('\n')
}

function insightText(item: SlideSpec): string {
  if (item.note?.trim()) return item.note.trim()
  if (item.subtitle?.trim()) return item.subtitle.trim()
  const pts = pointsOf(item)
  if (pts.length > 1) return pts[0]
  if (pts.length === 1) return pts[0]
  return ''
}

export interface SlotContentPlan {
  kind: 'title' | 'subtitle' | 'body' | 'kpi' | 'step' | 'cards' | 'source' | 'number'
  text?: string
  items?: string[]
  fontSize?: number
  colorRole?: 'primary' | 'secondary' | 'accent' | 'inverse' | 'inverse-secondary'
  anchor?: 'start' | 'middle' | 'end'
  bold?: boolean
}

interface LayoutFillContext {
  item: SlideSpec
  chapterNumber?: number
}

/** 将模板中的 {{TOKEN}} / 槽位角色映射到真实大纲内容；返回 null 表示该槽位无真实内容应省略。 */
export function slotContentFor(assetId: string, group: SvgNode, ctx: LayoutFillContext): SlotContentPlan | null {
  const { item } = ctx
  const layoutKey = assetId.split(':')[1]
  const placeholder = group.attrs['data-pptx-placeholder'] ?? 'body'
  const token = group.children.find(c => c.tag === 'text')?.text.match(/\{\{([A-Z0-9_]+)\}\}/)?.[1] ?? ''
  const points = pointsOf(item)

  if (placeholder === 'title') {
    if (token === 'QUOTE_TEXT') return item.quote || item.title ? { kind: 'title', text: item.quote || item.title, fontSize: 40, colorRole: 'primary', anchor: 'middle' } : null
    if (token === 'KEY_MESSAGE' && layoutKey === 'hero_statement') {
      return { kind: 'title', text: item.title, fontSize: 54, colorRole: 'primary' }
    }
    if (token === 'KEY_MESSAGE' && layoutKey === 'full_statement') {
      return { kind: 'title', text: item.title, fontSize: 50, colorRole: 'primary' }
    }
    if (token === 'CLOSING_MESSAGE') {
      return { kind: 'title', text: item.title, fontSize: 42, colorRole: 'primary' }
    }
    if (token === 'CHAPTER_TITLE') return { kind: 'title', text: item.title, fontSize: layoutKey === 'section_header' ? 46 : 48, colorRole: 'primary' }
    return { kind: 'title', text: item.title, fontSize: undefined, colorRole: 'primary' }
  }

  if (token === 'SUBTITLE' || placeholder === 'subtitle') {
    const sub = item.subtitle || (layoutKey === 'hero_statement' ? bulletLines(points.slice(0, 2), false) : points.slice(0, 3).join(' · '))
    if (!sub.trim()) return null
    return { kind: 'subtitle', text: sub, colorRole: 'secondary' }
  }
  if (token === 'CHAPTER_NUM') {
    const num = String(ctx.chapterNumber ?? 1).padStart(2, '0')
    return { kind: 'number', text: num, fontSize: 46, colorRole: 'secondary' }
  }
  if (token === 'CHAPTER_DESC') {
    const sub = item.subtitle || points.slice(0, 2).join(' · ')
    return sub.trim() ? { kind: 'body', text: sub, colorRole: 'secondary' } : null
  }
  if (token === 'ATTRIBUTION') {
    const attr = item.source ? `— ${item.source}` : item.subtitle || ''
    return attr.trim() ? { kind: 'source', text: attr, fontSize: 20, colorRole: 'secondary', anchor: 'middle' } : null
  }
  if (token === 'CONTACT_LINE') {
    const sub = item.subtitle || points[0] || ''
    return sub.trim() ? { kind: 'body', text: sub, colorRole: 'secondary' } : null
  }
  if (token === 'SOURCE' || placeholder === 'footer') {
    return item.source?.trim() ? { kind: 'source', text: `来源：${item.source.trim()}`, fontSize: 15, colorRole: 'secondary' } : null
  }

  if (layoutKey === 'comparison') {
    if (token === 'LEFT_TITLE') return item.columns?.[0]?.title ? { kind: 'subtitle', text: item.columns[0].title, fontSize: 24, colorRole: 'primary', bold: true } : null
    if (token === 'RIGHT_TITLE') return item.columns?.[1]?.title ? { kind: 'subtitle', text: item.columns[1].title, fontSize: 24, colorRole: 'primary', bold: true } : null
    if (token === 'LEFT_CONTENT') return { kind: 'body', text: bulletLines(item.columns?.[0]?.points ?? [], true), fontSize: 21, colorRole: 'secondary' }
    if (token === 'RIGHT_CONTENT') return { kind: 'body', text: bulletLines(item.columns?.[1]?.points ?? [], true), fontSize: 21, colorRole: 'secondary' }
  }

  if (layoutKey === 'two_content') {
    if (token === 'LEFT_CONTENT') {
      const left = item.columns?.[0]?.points ?? points.slice(0, Math.ceil(points.length / 2))
      return { kind: 'body', text: bulletLines(left, true), colorRole: 'secondary' }
    }
    if (token === 'RIGHT_CONTENT') {
      const right = item.columns?.[1]?.points ?? points.slice(Math.ceil(points.length / 2))
      return { kind: 'body', text: bulletLines(right, true), colorRole: 'secondary' }
    }
  }

  if (token.startsWith('CARD_')) {
    const idx = Number(token.slice(5)) - 1
    const card = item.cards?.[idx]
    if (card) return { kind: 'cards', items: [`${card.value}`, card.label, ...(card.note ? [card.note] : [])], colorRole: 'primary' }
    const pt = points[idx]
    if (!pt) return null
    const sep = pt.indexOf('：')
    if (sep > 0 && sep < 12) return { kind: 'cards', items: [pt.slice(0, sep), pt.slice(sep + 1)], colorRole: 'primary' }
    return { kind: 'cards', items: [pt], colorRole: 'secondary' }
  }

  if (token.startsWith('KPI_')) {
    const idx = Number(token.slice(4)) - 1
    const card = item.cards?.[idx]
    if (card) return { kind: 'kpi', items: [card.value, card.label], colorRole: 'primary' }
    const pt = points[idx]
    return pt ? { kind: 'kpi', items: [pt, ''], colorRole: 'primary' } : null
  }

  if (token.startsWith('STEP_')) {
    const idx = Number(token.slice(5)) - 1
    const ms = item.milestones?.[idx]
    const nodeText = item.smartart?.nodes[idx]?.title ?? (ms ? ms.title : points[idx])
    if (!nodeText) return null
    const timeText = ms?.time ?? item.smartart?.nodes[idx]?.desc ?? ''
    return { kind: 'step', items: timeText ? [timeText, nodeText] : [nodeText], colorRole: 'primary' }
  }

  if (token === 'KEY_MESSAGE') {
    if (layoutKey === 'process_timeline') {
      const takeaway = item.subtitle || item.note || ''
      return takeaway.trim() ? { kind: 'body', text: takeaway, fontSize: 18, colorRole: 'secondary', bold: false } : null
    }
    const insight = insightText(item)
    return insight.trim() ? { kind: 'body', text: insight, fontSize: 23, colorRole: 'primary', bold: true } : null
  }

  if (token === 'CAPTION' || token.startsWith('CAPTION_') || token === 'LEFT_CAPTION' || token === 'RIGHT_CAPTION' || token === 'ANNOTATION') {
    let text = item.subtitle || item.note || ''
    if (token.startsWith('CAPTION_')) {
      const idx = Number(token.slice(8)) - 1
      text = points[idx] || item.subtitle || ''
    } else if (token === 'LEFT_CAPTION') text = points[0] || item.subtitle || ''
    else if (token === 'RIGHT_CAPTION') text = points[1] || points[0] || item.subtitle || ''
    else if (token === 'ANNOTATION') text = bulletLines(points.slice(0, 5), true) || item.subtitle || ''
    else if (layoutKey === 'picture_caption') text = bulletLines(points.slice(0, 4), item.kind !== 'cover' && item.kind !== 'closing' && item.kind !== 'section') || item.subtitle || ''
    if (!text.trim()) return null
    const inverse = assetId.startsWith('editorial_bleed')
    return { kind: 'body', text, fontSize: inverse ? 20 : 21, colorRole: 'secondary' }
  }

  // KPI 仪表盘底部证据区：若卡片已展示所有数值，没有额外洞察则省略，避免复述卡片内容。
  if (layoutKey === 'kpi_dashboard' && item.kind === 'kpi') {
    const extra = item.subtitle || item.note || ''
    return extra.trim() ? { kind: 'body', text: extra, fontSize: 22, colorRole: 'secondary' } : null
  }

  // CONTENT_AREA / BODY_TEXT / object / body 通用正文
  const body = item.kind === 'quote' && item.quote ? item.quote : bulletLines(points, !['quote', 'cover', 'closing', 'section'].includes(item.kind))
  if (!body.trim()) return null
  return { kind: 'body', text: body, colorRole: 'secondary' }
}

interface TextBoxSpec {
  x: number
  /** 期望的逻辑文本框顶边（960×540 坐标），与转换器 element.y 精确对齐 */
  topLogical: number
  widthSvg: number
  fontSizeSvg: number
  color: string
  bold: boolean
  align: 'start' | 'middle' | 'end'
  lineHeight: number
  lines: string[]
}

function makeTextNode(box: TextBoxSpec): SvgNode {
  const anchorX = box.align === 'middle' ? box.x + box.widthSvg / 2 : box.align === 'end' ? box.x + box.widthSvg : box.x
  const fsLogical = Math.round(box.fontSizeSvg * 0.75 * 10) / 10
  const baselineSvg = (box.topLogical + fsLogical * 1.05) / 0.75
  const attrs: Record<string, string> = {
    x: String(Math.round(anchorX * 10) / 10),
    y: String(Math.round(baselineSvg * 100) / 100),
    fill: box.color,
    'font-family': 'Microsoft YaHei, Arial',
    'font-size': String(Math.round(box.fontSizeSvg * 10) / 10),
    'font-weight': box.bold ? '700' : '400',
    'text-anchor': box.align,
  }
  const children: SvgNode[] = []
  box.lines.forEach((line, i) => {
    if (i === 0) children.push(node('tspan', { x: attrs.x, dy: '0' }, [], line))
    else children.push(node('tspan', { x: attrs.x, dy: String(Math.round(box.fontSizeSvg * box.lineHeight * 10) / 10) }, [], line))
  })
  return node('text', attrs, children)
}

function logicalBlockHeight(fontSizeSvg: number, lineCount: number): number {
  const fsLogical = Math.round(fontSizeSvg * 0.75 * 10) / 10
  return Math.max(fsLogical * 1.2, lineCount * fsLogical * 1.22)
}

/** 在固定槽位内按可读字号下限排版多行文本；优先保证不越界、不压邻近模块。 */
function fitSingleBlock(text: string, baseFont: number, minFont: number, width: number, height: number, lineHeight: number): { fontSize: number; lines: string[] } {
  for (let size = Math.round(baseFont); size >= minFont; size -= 1) {
    const lines = wrapTextLines(text, size, width)
    void lineHeight
    if (logicalBlockHeight(size, lines.length) + 6 <= height * 0.75) return { fontSize: size, lines }
  }
  return { fontSize: minFont, lines: wrapTextLines(text, minFont, width) }
}

function findCarrierFont(group: SvgNode, fallback: number): number {
  const t = group.children.find(c => c.tag === 'text')
  const n = Number(t?.attrs['font-size'])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** 返回纯逻辑坐标（960×540）的文本框顶边，直接传给 makeTextNode.topLogical。 */
function centeredTopLogical(bySvg: number, bhSvg: number, fontSizeSvg: number, lines: number): number {
  const blockH = logicalBlockHeight(fontSizeSvg, lines)
  const minTop = bySvg * 0.75 + 2
  const maxTop = (bySvg + bhSvg) * 0.75 - blockH - 2
  return Math.max(minTop, Math.min(minTop + Math.max(0, (bhSvg * 0.75 - blockH) / 2 - 2), Math.max(minTop, maxTop)))
}

function makeSlotTextNodes(group: SvgNode, plan: SlotContentPlan, theme: SlideTheme, panelBg: string, inverseBackdrop: string, onDarkField: boolean): SvgNode[] {
  const profile = themeDesignProfile(theme)
  const scale = (value: number, factor: number) => Math.max(12, Math.round(value * factor * 10) / 10)
  const bodyScale = (value: number) => scale(value, profile.bodyScale)
  const subtitleScale = (value: number) => scale(value, profile.subtitleScale)
  const titleScale = (value: number) => scale(value, profile.titleScale)
  const bounds = parseBounds(group.attrs['data-pptx-bounds']) ?? [64, 160, 1152, 400]
  const [bx, by, bw, bh] = bounds
  const carrier = group.children.find(c => c.tag === 'text')
  const carrierAnchor = carrier?.attrs['text-anchor']
  const align: 'start' | 'middle' | 'end' = plan.anchor ?? (carrierAnchor === 'middle' ? 'middle' : carrierAnchor === 'end' ? 'end' : 'start')

  const inverseTitle = '#FFFFFF'
  const inverseBody = '#E2E8F0'
  const color = (() => {
    switch (plan.colorRole) {
      case 'inverse': return ensureContrast(inverseTitle, inverseBackdrop, 4.6)
      case 'inverse-secondary': return ensureContrast(inverseBody, inverseBackdrop, 4.6)
      case 'accent': return ensureContrast(theme.accent, panelBg, 4.5)
      case 'primary':
        return onDarkField ? ensureContrast(inverseTitle, inverseBackdrop, 4.6) : ensureContrast(theme.text, panelBg, 4.6)
      case 'secondary':
      default:
        return onDarkField ? ensureContrast(inverseBody, inverseBackdrop, 4.6) : ensureContrast(theme.muted, panelBg, 4.6)
    }
  })()

  if (plan.kind === 'kpi' && plan.items) {
    const [value, label] = plan.items
    const valueColor = ensureContrast(theme.accent, panelBg, 4.5)
    const nodes: SvgNode[] = []
    const vFit = fitSingleBlock(value, titleScale(28), Math.max(16, Math.round(18 * profile.bodyScale)), bw, bh * 0.52, 1.2)
    const vLines = vFit.lines.slice(0, 2)
    const vTopLogical = centeredTopLogical(by, bh * 0.52, vFit.fontSize, vLines.length)
    nodes.push(makeTextNode({ x: bx, topLogical: vTopLogical, widthSvg: bw, fontSizeSvg: vFit.fontSize, color: valueColor, bold: true, align: 'middle', lineHeight: 1.2, lines: vLines }))
    if (label) {
      const lFit = fitSingleBlock(label, bodyScale(16), Math.max(12, Math.round(13 * profile.bodyScale)), bw, bh * 0.4, 1.3)
      const lLines = lFit.lines.slice(0, 2)
      const vBottomLogical = vTopLogical + logicalBlockHeight(vFit.fontSize, vLines.length)
      const minLTopLogical = vBottomLogical + 8
      const maxLTopLogical = (by + bh) * 0.75 - logicalBlockHeight(lFit.fontSize, lLines.length) - 4
      const preferred = (by + bh * 0.58) * 0.75
      const lTopLogical = Math.max(minLTopLogical, Math.min(preferred, Math.max(minLTopLogical, maxLTopLogical)))
      nodes.push(makeTextNode({ x: bx, topLogical: lTopLogical, widthSvg: bw, fontSizeSvg: lFit.fontSize, color, bold: false, align: 'middle', lineHeight: 1.3, lines: lLines }))
    }
    return nodes
  }

  if (plan.kind === 'step' && plan.items) {
    // 避开时间轴（y=256）与圆点（r=12）：时间在上方，步骤说明在下方节点区之外。
    const [topText, bottomText] = plan.items.length > 1 ? plan.items : ['', plan.items[0]]
    const nodes: SvgNode[] = []
    if (topText) {
      const t = fitSingleBlock(topText, subtitleScale(18), Math.max(12, Math.round(14 * profile.bodyScale)), bw, 36, 1.2)
      const tLines = t.lines.slice(0, 2)
      nodes.push(makeTextNode({ x: bx, topLogical: centeredTopLogical(182, 44, t.fontSize, tLines.length), widthSvg: bw, fontSizeSvg: t.fontSize, color: ensureContrast(theme.accent, panelBg, 4.5), bold: true, align: 'middle', lineHeight: 1.2, lines: tLines }))
    }
    const b = fitSingleBlock(bottomText, bodyScale(20), Math.max(12, Math.round(14 * profile.bodyScale)), bw - 8, 180, 1.35)
    nodes.push(makeTextNode({ x: bx + 4, topLogical: 292 * 0.75, widthSvg: bw - 8, fontSizeSvg: b.fontSize, color, bold: true, align: 'middle', lineHeight: 1.35, lines: b.lines }))
    return nodes
  }

  if (plan.kind === 'cards' && plan.items) {
    const [head, ...rest] = plan.items
    const nodes: SvgNode[] = []
    let cursorLogical = (by + 14) * 0.75
    const bottomLogical = (by + bh - 12) * 0.75
    if (head) {
      const h = fitSingleBlock(head, titleScale(rest.length ? 24 : 21), Math.max(15, Math.round(17 * profile.bodyScale)), bw, bh * 0.3, 1.25)
      nodes.push(makeTextNode({ x: bx, topLogical: cursorLogical, widthSvg: bw, fontSizeSvg: h.fontSize, color: onDarkField ? ensureContrast(inverseTitle, inverseBackdrop, 4.6) : ensureContrast(theme.text, panelBg, 4.6), bold: true, align: align === 'middle' ? 'middle' : 'start', lineHeight: 1.25, lines: h.lines }))
      cursorLogical += logicalBlockHeight(h.fontSize, h.lines.length) + 12
    }
    if (rest.length && cursorLogical < bottomLogical - 16) {
      const remainSvg = (bottomLogical - cursorLogical) / 0.75
      const b = fitSingleBlock(rest.join('\n'), bodyScale(19), Math.max(13, Math.round(15 * profile.bodyScale)), bw, remainSvg, 1.4)
      nodes.push(makeTextNode({ x: bx, topLogical: cursorLogical, widthSvg: bw, fontSizeSvg: b.fontSize, color, bold: false, align: align === 'middle' ? 'middle' : 'start', lineHeight: 1.4, lines: b.lines }))
    }
    return nodes
  }

  const defaultFloor = plan.kind === 'title' ? 26 : plan.kind === 'source' ? 12 : 16
  const rawBaseFont = plan.fontSize ?? findCarrierFont(group, plan.kind === 'title' ? 36 : 21)
  const baseFont = plan.kind === 'title' || plan.kind === 'number'
    ? titleScale(rawBaseFont)
    : plan.kind === 'subtitle'
      ? subtitleScale(rawBaseFont)
      : bodyScale(rawBaseFont)
  const fitted = fitSingleBlock(plan.text ?? '', baseFont, defaultFloor, bw, bh, plan.kind === 'title' ? 1.24 : 1.4)
  const topLogical = centeredTopLogical(by, bh, fitted.fontSize, fitted.lines.length)
  return [makeTextNode({
    x: bx, topLogical, widthSvg: bw, fontSizeSvg: fitted.fontSize,
    color, bold: plan.bold ?? (plan.kind === 'title' || plan.kind === 'number'),
    align, lineHeight: plan.kind === 'title' ? 1.24 : 1.4, lines: fitted.lines,
  })]
}

function isScrimRect(n: SvgNode): boolean {
  return (n.attrs.fill ?? '').startsWith('url(#')
}

function isAccentSmallRect(n: SvgNode): boolean {
  const id = n.attrs.id ?? ''
  const w = Number(n.attrs.width ?? 0)
  const h = Number(n.attrs.height ?? 0)
  return id.includes('accent') && Math.max(w, h) <= 220 && Math.min(w, h) <= 12
}

function panelFillForSlot(group: SvgNode, layoutPanels: { box: [number, number, number, number]; fill: string }[], _theme: SlideTheme, masterBg: string, _onDarkField: boolean): string {
  const b = parseBounds(group.attrs['data-pptx-bounds'])
  if (!b) return masterBg
  const cx = b[0] + b[2] / 2
  const cy = b[1] + b[3] / 2
  for (const p of layoutPanels) {
    const [px, py, pw, ph] = p.box
    if (cx >= px && cx <= px + pw && cy >= py && cy <= py + ph) return p.fill
  }
  return masterBg
}

export interface ComposeTemplateOptions {
  assetId: string
  item: SlideSpec
  plan?: SlideVisualPlan
  theme: SlideTheme
  /** 可用图片 asset key（与 assets map 对应），如 ['main'] 或 ['image-1','image-2'] */
  pictureAssetKeys: string[]
  chapterNumber?: number
  /** 固定图片框宽高比（SVG w/h），用于保证图片裁剪框与画框精确一致 */
  pictureAspect?: number
  /** 方形或指定比例图片框时重排文本框位置的模式 */
  pictureLayoutHint?: 'image-left' | 'image-right' | 'image-full' | 'text'
}

function rationalPair(aspect: number): [number, number] {
  let bestNum = 1
  let bestDen = 1
  let bestErr = Infinity
  for (let den = 1; den <= 32; den++) {
    const num = Math.round(aspect * den)
    if (num <= 0 || num > 64) continue
    const err = Math.abs(num / den - aspect)
    if (err < bestErr - 1e-9) {
      bestErr = err
      bestNum = num
      bestDen = den
    }
  }
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
  const g = gcd(bestNum, bestDen)
  return [bestNum / g, bestDen / g]
}

/**
 * 单一事实源：模板图片槽位按目标宽高比调整后的 **SVG viewBox(1280×720)** 画框坐标。
 * 输入 svgBox 与返回值同为 SVG 坐标；转换为 960×540 逻辑坐标（×0.75）只由下游 slideSvg / plannedPictureSize 做一次，
 * 绝不在这里预先乘 0.75（否则下游二次缩放会把右栏图 x=444 再缩成 333，越过中分线并压住左栏标题）。
 * 约束：swNew<=w、shNew<=h 且返回矩形严格包含在原槽位 [x,x+w]×[y,y+h] 内，保证分栏图不越界到相邻文字栏；
 * 全幅背景槽位（w>=1280）保持原样，不影响全幅背景与文字蒙版。
 */
export function computePictureBoundsSvg(svgBox: [number, number, number, number], pictureAspect?: number): [number, number, number, number] {
  const [x, y, w, h] = svgBox
  if (pictureAspect && Number.isFinite(pictureAspect) && pictureAspect > 0 && w < 1280) {
    const [num, den] = rationalPair(pictureAspect)
    const maxLW = w * 0.75
    const maxLH = h * 0.75
    const maxT = Math.min(Math.floor(maxLW / num), Math.floor(maxLH / den))
    let swNew: number
    let shNew: number
    if (maxT >= 3) {
      // 逻辑宽高取 (num*t, den*t) 且 t 为 3 的倍数 → SVG 宽高分母为 3 消去后为精确整数
      const t = Math.floor(maxT / 3) * 3
      swNew = num * t * (4 / 3)
      shNew = den * t * (4 / 3)
    } else {
      // 极小槽位不强行放大，按原槽比例内切
      const k = Math.min(w / num, h / den)
      swNew = num * k
      shNew = den * k
    }
    // 始终在 SVG 坐标系内居中，再对齐到 4 的倍数（使逻辑 x/y 为整数）
    let sx = Math.round((x + w / 2 - swNew / 2) / 4) * 4
    let sy = Math.round((y + h / 2 - shNew / 2) / 4) * 4
    // 严格钳制在原槽位与画布内（max 端向下取整保证不超出右/下边界）
    const minSx = Math.max(0, Math.ceil(x / 4) * 4)
    const maxSx = Math.min(1280 - swNew, Math.floor((x + w - swNew) / 4 + 1e-9) * 4)
    const minSy = Math.max(0, Math.ceil(y / 4) * 4)
    const maxSy = Math.min(720 - shNew, Math.floor((y + h - shNew) / 4 + 1e-9) * 4)
    sx = minSx <= maxSx ? Math.max(minSx, Math.min(sx, maxSx)) : Math.max(x, Math.min(x + w - swNew, x))
    sy = minSy <= maxSy ? Math.max(minSy, Math.min(sy, maxSy)) : Math.max(y, Math.min(y + h - shNew, y))
    return [sx, sy, swNew, shNew]
  }
  return [x, y, w, h]
}

/** 规划阶段即可知道图片画框的逻辑像素宽高（供 fitSlideImage 精确裁到同一比例）。 */
export function plannedPictureSize(assetId: string, pictureAspect?: number): { width: number; height: number } | null {
  const info = LAYOUT_ASSET_MAP[assetId]
  if (!info || info.pictureSlots === 0) return null
  const raw = getLayoutSvg(info.id)
  const m = raw.match(/data-pptx-placeholder="picture"[^>]*data-pptx-bounds="([^"]+)"/) ?? raw.match(/data-pptx-bounds="([^"]+)"[^>]*data-pptx-placeholder="picture"/)
  const box = parseBounds(m?.[1]) ?? [0, 0, 1280, 720]
  const [sx, sy, sw, sh] = computePictureBoundsSvg(box, pictureAspect)
  void sx; void sy
  return { width: sw * 0.75, height: sh * 0.75 }
}

/** 主题原生可编辑装饰符号：全部位于安全页边/上边留白，不侵入标题、正文或图片槽位。 */
function themeDecorationNodes(profile: ThemeDesignProfile, theme: SlideTheme, masterBg: string): SvgNode[] {
  const accent = theme.accent
  const soft = blendHex(masterBg, accent, 0.58)
  const faint = blendHex(masterBg, accent, 0.3)
  const rect = (id: string, x: number, y: number, w: number, h: number, fill: string, rx = 2, opacity = 1) => node('rect', {
    id: `theme-decostyle-${id}`, x, y, width: w, height: h, rx, fill, opacity,
  })
  const dot = (id: string, cx: number, cy: number, r: number, fill: string, opacity = 1) => node('circle', {
    id: `theme-decostyle-${id}`, cx, cy, r, fill, opacity,
  })
  switch (profile.decoration) {
    case 'bar-rule':
      return [rect('bar', 24, 48, 6, 84, accent, 3), rect('rule', 44, 24, 88, 4, soft, 2), rect('rule2', 44, 33, 38, 2, faint, 1, 0.8)]
    case 'double-bar':
      return [rect('bar-a', 24, 44, 5, 40, accent, 2), rect('bar-b', 24, 92, 5, 58, soft, 2), rect('rule', 40, 24, 112, 3, accent, 1.5, 0.9), dot('node', 39, 163, 5, soft, 0.9)]
    case 'hairline':
      return [rect('rule', 64, 24, 72, 2, accent, 1), rect('rule-tail', 144, 24, 24, 2, soft, 1, 0.65), dot('dot', 32, 52, 4, accent, 0.85)]
    case 'pill':
      return [rect('pill', 24, 48, 8, 64, accent, 4), dot('dot', 28, 126, 6, soft, 0.9), rect('rule', 48, 24, 64, 4, soft, 2)]
    case 'corner':
      return [rect('corner-h', 24, 24, 24, 4, accent, 2), rect('corner-v', 24, 24, 4, 32, accent, 2), dot('dot', 36, 48, 4, soft, 0.9)]
    case 'ticks':
      return [rect('tick-1', 24, 48, 16, 4, accent, 2), rect('tick-2', 24, 60, 10, 4, soft, 2, 0.9), rect('tick-3', 24, 72, 20, 4, faint, 2, 0.9), dot('dot', 38, 96, 4, accent, 0.9)]
    case 'blocks':
      return [rect('block-a', 24, 48, 12, 12, accent, 2), rect('block-b', 24, 66, 12, 12, soft, 2), rect('block-c', 42, 48, 6, 30, faint, 3, 0.75), rect('rule', 44, 24, 56, 3, soft, 1.5, 0.9)]
    case 'dots':
      return [dot('dot-1', 30, 52, 5, accent), dot('dot-2', 30, 68, 5, soft, 0.95), dot('dot-3', 30, 84, 5, faint, 0.9), rect('rule', 44, 24, 72, 3, soft, 1.5, 0.9)]
    default:
      return []
  }
}

// ---------- 无图封面设计变体：按主题在 960×540 逻辑画布上生成原生可编辑构图 ----------

const COVER_COORD_SCALE = 4 / 3
const COVER_LINE_WIDTH_RATIO = 0.99
const COVER_DESIGN_THEMES = new Set(['tech', 'business', 'minimal', 'warm'])

function coverCoord(value: number): number {
  return Math.round(value * COVER_COORD_SCALE * 100) / 100
}

interface CoverTextPart {
  fontSize: number
  lines: string[]
  x: number
  top: number
  width: number
  height: number
}

interface CoverTextBlock {
  title: CoverTextPart
  subtitle: CoverTextPart | null
  top: number
  totalHeight: number
}

interface CoverTextLayoutOptions {
  title: string
  subtitle: string
  x: number
  width: number
  topMin: number
  bottomMax: number
  titlePreferred: number
  titleMin: number
  titleMaxLines: number
  subtitlePreferred: number
  subtitleMin: number
  subtitleMaxLines: number
  gap: number
  vertical: 'middle' | 'bottom'
  reserveTop?: number
}

function wrapCoverLines(text: string, fontSize: number, width: number): string[] {
  return wrapTextLines(text, fontSize, Math.max(fontSize * 2, width * COVER_LINE_WIDTH_RATIO))
}

function coverTextHeight(fontSize: number, lineCount: number): number {
  return Math.max(fontSize * 1.2, lineCount * fontSize * 1.22)
}

/** 在安全区内同时约束标题字号/换行与副标题位置，短标题优先适度缩号保持一行，长标题自动缩号换行且不与副标题重叠。 */
function layoutCoverTextBlock(options: CoverTextLayoutOptions): CoverTextBlock {
  const reserveTop = options.reserveTop ?? 0
  const available = options.bottomMax - options.topMin
  let titleSize = options.titlePreferred
  let titleLines = wrapCoverLines(options.title, titleSize, options.width)
  let subSize = options.subtitlePreferred
  let subLines = options.subtitle ? wrapCoverLines(options.subtitle, subSize, options.width) : []
  let fitted = false
  // 短标题优先单行：在可读字号范围内适度缩号，避免把“产品”等词拆到两行。
  for (let ts = options.titlePreferred; ts >= options.titleMin && !fitted; ts -= 1) {
    const tLines = wrapCoverLines(options.title, ts, options.width)
    if (tLines.length !== 1) continue
    const tHeight = coverTextHeight(ts, 1)
    if (reserveTop + tHeight > available) continue
    if (!options.subtitle) {
      titleSize = ts
      titleLines = tLines
      fitted = true
      break
    }
    for (let ss = options.subtitlePreferred; ss >= options.subtitleMin; ss -= 1) {
      const sLines = wrapCoverLines(options.subtitle, ss, options.width)
      if (sLines.length > options.subtitleMaxLines) continue
      const sHeight = coverTextHeight(ss, sLines.length)
      if (reserveTop + tHeight + options.gap + sHeight > available) continue
      titleSize = ts
      titleLines = tLines
      subSize = ss
      subLines = sLines
      fitted = true
      break
    }
  }
  // 长标题：保留多行换行，从首选字号起寻找能完整容纳的版式。
  for (let ts = options.titlePreferred; ts >= options.titleMin && !fitted; ts -= 1) {
    const tLines = wrapCoverLines(options.title, ts, options.width)
    if (tLines.length > options.titleMaxLines) continue
    const tHeight = coverTextHeight(ts, tLines.length)
    if (reserveTop + tHeight > available) continue
    if (!options.subtitle) {
      titleSize = ts
      titleLines = tLines
      fitted = true
      break
    }
    for (let ss = options.subtitlePreferred; ss >= options.subtitleMin; ss -= 1) {
      const sLines = wrapCoverLines(options.subtitle, ss, options.width)
      if (sLines.length > options.subtitleMaxLines) continue
      const sHeight = coverTextHeight(ss, sLines.length)
      if (reserveTop + tHeight + options.gap + sHeight > available) continue
      titleSize = ts
      titleLines = tLines
      subSize = ss
      subLines = sLines
      fitted = true
      break
    }
  }
  if (!fitted) {
    for (let ts = Math.max(16, options.titleMin - 2); ts >= 16; ts -= 1) {
      const tLines = wrapCoverLines(options.title, ts, options.width)
      const tHeight = coverTextHeight(ts, tLines.length)
      if (options.subtitle) {
        const fallbackSubSize = Math.max(12, options.subtitleMin - 2)
        const sLines = wrapCoverLines(options.subtitle, fallbackSubSize, options.width)
        const sHeight = coverTextHeight(fallbackSubSize, sLines.length)
        if (reserveTop + tHeight + options.gap + sHeight <= available || ts === 16) {
          titleSize = ts
          titleLines = tLines
          subSize = fallbackSubSize
          subLines = sLines
          break
        }
      } else if (reserveTop + tHeight <= available || ts === 16) {
        titleSize = ts
        titleLines = tLines
        subLines = []
        break
      }
    }
  }
  const titleHeight = coverTextHeight(titleSize, titleLines.length)
  const subHeight = options.subtitle ? coverTextHeight(subSize, subLines.length) : 0
  const totalHeight = reserveTop + titleHeight + (options.subtitle ? options.gap + subHeight : 0)
  const top = options.vertical === 'bottom'
    ? options.bottomMax - totalHeight
    : options.topMin + Math.max(0, (available - totalHeight) / 2)
  return {
    title: {
      fontSize: titleSize, lines: titleLines, x: options.x, top: top + reserveTop, width: options.width, height: titleHeight,
    },
    subtitle: options.subtitle
      ? {
          fontSize: subSize, lines: subLines, x: options.x, top: top + reserveTop + titleHeight + options.gap,
          width: options.width, height: subHeight,
        }
      : null,
    top,
    totalHeight,
  }
}

function coverTextNode(part: CoverTextPart, color: string, bold: boolean, align: 'start' | 'middle'): SvgNode {
  // part 使用 960×540 逻辑坐标；makeTextNode 的 x/widthSvg/fontSizeSvg 需为 SVG(1280×720) 坐标，topLogical 保持逻辑坐标不缩放。
  const svgX = part.x * COVER_COORD_SCALE
  const svgTop = part.top * COVER_COORD_SCALE
  // 单行左对齐标题为文本框预留少量内边距，避免下游按字符数估算宽度时把整行误判为折行而回缩字号。
  const boxWidth = bold && align === 'start' && part.lines.length === 1
    ? Math.max(part.width, measureTextWidthUnits(part.lines[0]) * part.fontSize * 1.08)
    : part.width
  const svgWidth = boxWidth * COVER_COORD_SCALE
  const svgHeight = part.height * COVER_COORD_SCALE
  const textNode = makeTextNode({
    x: svgX,
    topLogical: part.top,
    widthSvg: svgWidth,
    fontSizeSvg: part.fontSize * COVER_COORD_SCALE,
    color,
    bold,
    align,
    lineHeight: 1.22,
    lines: part.lines,
  })
  // data-pptx-bounds 与 SVG 元素同坐标系（1280×720），供转换器换算回逻辑框并保留完整可编辑框宽与居中锚点。
  textNode.attrs['data-pptx-bounds'] = formatBounds([svgX, svgTop, svgWidth, svgHeight])
  return textNode
}

function coverCircle(id: string, cx: number, cy: number, r: number, fill: string, opacity = 1): SvgNode {
  return node('circle', {
    id,
    cx: coverCoord(cx),
    cy: coverCoord(cy),
    r: coverCoord(r),
    fill,
    ...(opacity < 1 ? { opacity } : {}),
  })
}

function coverEllipseRing(id: string, cx: number, cy: number, rx: number, ry: number, stroke: string, strokeWidth: number, opacity: number): SvgNode {
  return node('ellipse', {
    id,
    cx: coverCoord(cx),
    cy: coverCoord(cy),
    rx: coverCoord(rx),
    ry: coverCoord(ry),
    fill: 'none',
    stroke,
    'stroke-width': coverCoord(strokeWidth),
    opacity,
  })
}

function coverRectNode(id: string, x: number, y: number, w: number, h: number, fill: string, rx = 0, opacity = 1): SvgNode {
  return node('rect', {
    id,
    x: coverCoord(x),
    y: coverCoord(y),
    width: coverCoord(w),
    height: coverCoord(h),
    ...(rx > 0 ? { rx: coverCoord(rx) } : {}),
    fill,
    ...(opacity < 1 ? { opacity } : {}),
  })
}

/** 无图封面四套主题原生构图：只使用画布内矩形/圆/椭圆环/直线与独立标题、副标题文本框（无外链、无路径降级）。 */
function noImageCoverDesignSvg(item: SlideSpec, theme: SlideTheme): string | null {
  if (!COVER_DESIGN_THEMES.has(theme.key)) return null
  const title = (item.title ?? '').trim()
  if (!title) return null
  const points = (item.points ?? []).map(p => p.trim()).filter(Boolean)
  const subtitle = (item.subtitle ?? '').trim() || points.slice(0, 3).join(' · ')
  const background = theme.background
  const shapes: SvgNode[] = []
  const texts: SvgNode[] = []
  let titleColor = ensureContrast('#FFFFFF', background, 6)
  let subtitleColor = ensureContrast(theme.muted, background, 4.6)

  if (theme.key === 'tech') {
    // 科技蓝：左侧白色大标题，右侧青蓝渐变点阵 + 多层轨道环与几何星球。
    const block = layoutCoverTextBlock({
      title, subtitle, x: 64, width: 470, topMin: 96, bottomMax: 478,
      titlePreferred: 56, titleMin: 40, titleMaxLines: 3,
      subtitlePreferred: 21, subtitleMin: 16, subtitleMaxLines: 3,
      gap: 22, vertical: 'middle',
    })
    titleColor = ensureContrast('#FFFFFF', background, 6)
    subtitleColor = ensureContrast(theme.muted, background, 4.6)
    const cyan = blendHex(theme.accent, '#67E8F9', 0.55)
    const deepBlue = blendHex(theme.accent, '#1D4ED8', 0.62)
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 6; col += 1) {
        const t = Math.min(1, Math.max(0, (col / 5) * 0.7 + ((3 - row) / 3) * 0.3))
        const radius = Math.round((3.4 + col * 0.78 + (3 - row) * 0.45) * 100) / 100
        const opacity = Math.round(Math.min(0.95, 0.22 + (col / 5) * 0.45 + ((3 - row) / 3) * 0.28) * 100) / 100
        shapes.push(coverCircle(
          `cover-tech-dot-${row}-${col}`, 580 + col * 56, 88 + row * 54, radius,
          blendHex(deepBlue, cyan, t), opacity,
        ))
      }
    }
    const orbitCx = 728
    const orbitCy = 388
    shapes.push(coverEllipseRing('cover-tech-orbit-1', orbitCx, orbitCy, 171, 57, cyan, 2.6, 0.75))
    shapes.push(coverEllipseRing('cover-tech-orbit-2', orbitCx, orbitCy, 121, 96, theme.accent, 2, 0.5))
    shapes.push(coverEllipseRing('cover-tech-orbit-3', orbitCx, orbitCy, 86, 68, blendHex(cyan, '#FFFFFF', 0.35), 2.2, 0.65))
    shapes.push(coverCircle('cover-tech-planet', orbitCx, orbitCy, 48, blendHex(deepBlue, cyan, 0.48)))
    shapes.push(coverCircle('cover-tech-planet-highlight', 713, 373, 26, blendHex(cyan, '#FFFFFF', 0.45), 0.85))
    shapes.push(coverCircle('cover-tech-satellite-1', 878, 360.6, 8, cyan))
    shapes.push(coverCircle('cover-tech-satellite-2', 614.3, 420.8, 5, '#FFFFFF', 0.9))
    texts.push(coverTextNode(block.title, titleColor, true, 'start'))
    if (block.subtitle) texts.push(coverTextNode(block.subtitle, subtitleColor, false, 'start'))
  } else if (theme.key === 'business') {
    // 商务深蓝：深靛蓝层次背景，对称居中标题，金色短线与上下细线。
    const block = layoutCoverTextBlock({
      title, subtitle, x: 120, width: 720, topMin: 100, bottomMax: 440,
      titlePreferred: 54, titleMin: 36, titleMaxLines: 3,
      subtitlePreferred: 21, subtitleMin: 16, subtitleMaxLines: 3,
      gap: 20, vertical: 'middle', reserveTop: 34,
    })
    titleColor = ensureContrast('#FFFFFF', background, 6)
    subtitleColor = ensureContrast(theme.muted, background, 4.6)
    shapes.push(node('ellipse', {
      id: 'cover-business-layer-1', cx: coverCoord(480), cy: coverCoord(270), rx: coverCoord(330), ry: coverCoord(228),
      fill: theme.surface, opacity: 0.55,
    }))
    shapes.push(node('ellipse', {
      id: 'cover-business-layer-2', cx: coverCoord(480), cy: coverCoord(270), rx: coverCoord(235), ry: coverCoord(170),
      fill: blendHex(theme.surface, theme.muted, 0.18), opacity: 0.55,
    }))
    shapes.push(node('line', {
      id: 'cover-business-rule-top', x1: coverCoord(150), y1: coverCoord(64), x2: coverCoord(810), y2: coverCoord(64),
      stroke: theme.accent, 'stroke-width': coverCoord(1.6), opacity: 0.5,
    }))
    shapes.push(node('line', {
      id: 'cover-business-rule-bottom', x1: coverCoord(150), y1: coverCoord(476), x2: coverCoord(810), y2: coverCoord(476),
      stroke: theme.accent, 'stroke-width': coverCoord(1.6), opacity: 0.5,
    }))
    shapes.push(coverRectNode('cover-business-accent-line', 434, block.top + 4, 92, 5, ensureContrast(theme.accent, background, 3), 2.5))
    texts.push(coverTextNode(block.title, titleColor, true, 'middle'))
    if (block.subtitle) texts.push(coverTextNode(block.subtitle, subtitleColor, false, 'middle'))
  } else if (theme.key === 'minimal') {
    // 极简白：纯白留白，左下大号黑字与副标题，右上蓝色几何切割图形。
    const block = layoutCoverTextBlock({
      title, subtitle, x: 72, width: 560, topMin: 72, bottomMax: 474,
      titlePreferred: 58, titleMin: 40, titleMaxLines: 3,
      subtitlePreferred: 21, subtitleMin: 16, subtitleMaxLines: 3,
      gap: 22, vertical: 'bottom',
    })
    titleColor = ensureContrast(theme.text, background, 6)
    subtitleColor = ensureContrast(theme.muted, background, 4.6)
    const blue = theme.accent
    shapes.push(coverCircle('cover-minimal-circle', 786, 150, 102, blue))
    shapes.push(coverCircle('cover-minimal-overlap', 704, 220, 46, blendHex(blue, '#FFFFFF', 0.42)))
    shapes.push(coverRectNode('cover-minimal-cut-h', 652, 143, 252, 10, background))
    shapes.push(coverRectNode('cover-minimal-cut-v', 781, 44, 10, 216, background))
    shapes.push(coverRectNode('cover-minimal-block', 854, 228, 30, 30, blue, 4))
    texts.push(coverTextNode(block.title, titleColor, true, 'start'))
    if (block.subtitle) texts.push(coverTextNode(block.subtitle, subtitleColor, false, 'start'))
  } else {
    // 暖色活力：浅米底，左侧深棕大标题，右侧橙红/杏色圆形与半圆几何海报。
    const block = layoutCoverTextBlock({
      title, subtitle, x: 68, width: 420, topMin: 96, bottomMax: 476,
      titlePreferred: 56, titleMin: 38, titleMaxLines: 3,
      subtitlePreferred: 21, subtitleMin: 16, subtitleMaxLines: 3,
      gap: 22, vertical: 'middle',
    })
    titleColor = ensureContrast(theme.text, background, 6)
    subtitleColor = ensureContrast(theme.muted, background, 4.6)
    const accent = theme.accent
    const red = blendHex(accent, '#C62828', 0.42)
    const apricot = blendHex(accent, '#FFFFFF', 0.72)
    const peach = blendHex(accent, '#FFFFFF', 0.5)
    shapes.push(coverCircle('cover-warm-base', 724, 270, 206, apricot))
    shapes.push(coverCircle('cover-warm-red', 626, 286, 68, red))
    shapes.push(coverCircle('cover-warm-dome', 766, 350, 76, peach))
    // 以同色底覆盖圆的下半部形成半圆，覆盖矩形完全落在杏色大圆内部。
    shapes.push(coverRectNode('cover-warm-dome-cut', 690, 350, 152, 78, apricot))
    shapes.push(coverCircle('cover-warm-orange', 818, 186, 102, accent))
    texts.push(coverTextNode(block.title, titleColor, true, 'start'))
    if (block.subtitle) texts.push(coverTextNode(block.subtitle, subtitleColor, false, 'start'))
  }

  const root = node('svg', {
    xmlns: 'http://www.w3.org/2000/svg',
    viewBox: '0 0 1280 720',
    width: '1280',
    height: '720',
    'font-family': 'Microsoft YaHei, Arial',
  }, [
    node('rect', {
      id: 'cover-design-background', x: 0, y: 0, width: 1280, height: 720, fill: background,
      'data-pptx-layer': 'master', 'data-pptx-editable': 'false',
    }),
    ...shapes,
    ...texts,
  ])
  return serializeSvg(root)
}

/** 将真实模板 AST 按内容与视觉方案组合成受限 SVG（viewBox 0 0 1280 720）。 */
export function composeTemplateSvg(options: ComposeTemplateOptions): { svg: string; layoutRef: string; layoutFamily: string } {
  const info = LAYOUT_ASSET_MAP[options.assetId] ?? LAYOUT_ASSETS[0]
  const root = templateRoot(info.id)
  const theme = options.theme
  const themeProfile = themeDesignProfile(theme)
  const item = options.item
  // 无图封面：基于已解析的真实模板信息与主题色/原文绑定，在 compose 阶段生成专属可编辑构图；有图封面与自定义 SVG 不走此分支。
  if (item.kind === 'cover' && options.pictureAssetKeys.length === 0) {
    const coverSvg = noImageCoverDesignSvg(item, theme)
    if (coverSvg) return { svg: coverSvg, layoutRef: info.id, layoutFamily: info.family }
  }
  // 模板极性只决定模板自身的明暗设计意图；背景始终服从用户所选主题，禁止把浅色主题强制成黑底。
  const masterBg = theme.background
  const onDarkField = info.polarity === 'dark'
  const scrimOpacity = Math.min(0.78, Math.max(0.55, options.plan?.image?.scrimOpacity ?? 0.74))

  // 移除不再引用的渐变 defs（蒙版已归一化为原生半透明纯色矩形）。
  root.children = root.children.filter(n => n.tag !== 'defs')

  const layoutPanels: { box: [number, number, number, number]; fill: string }[] = []
  const scrimBoxes: [number, number, number, number][] = []
  // 最坏情况（纯白照片）下蒙版合成后的背景色，确保压图文字在明亮天空下也满足对比度。
  const worstScrimBg = compositeOver('#0B1120', scrimOpacity, '#FFFFFF')
  const mapPanelFill = (fill: string): string | null => {
    if (fill === '#F4F6F8' || fill === '#EEF2F6') return theme.surface
    if (fill === '#E2E8F0') return blendHex(theme.surface, theme.muted, 0.16)
    if (fill === '#F8FAFC') return blendHex(theme.background, theme.surface, 0.45)
    return null
  }
  // 先转换装饰形状和面板，记录映射后的面板填充供文字对比色计算。
  for (const child of root.children) {
    if (child.tag === 'g') continue
    if (child.tag === 'rect') {
      const fill = child.attrs.fill ?? ''
      const box = parseBounds([child.attrs.x ?? '0', child.attrs.y ?? '0', child.attrs.width ?? '0', child.attrs.height ?? '0'].join(' '))
      if (child.attrs['data-pptx-layer'] === 'master') {
        child.attrs.fill = masterBg
        continue
      }
      if (isScrimRect(child)) {
        // 蒙版放在图片之上（文档顺序图片槽位已在前面），文字由 SlidePage.elements 顶层保证。
        child.attrs.fill = '#0B1120'
        child.attrs['fill-opacity'] = String(scrimOpacity)
        child.attrs.opacity = '1'
        if (box) scrimBoxes.push(box)
        continue
      }
      if (box) {
        if (isAccentSmallRect(child) || (child.attrs.id ?? '').includes('-rule') && Number(child.attrs.width) < 200) {
          child.attrs.fill = theme.accent
          child.attrs.stroke = 'none'
        } else {
          const mappedPanel = mapPanelFill(fill)
          if (mappedPanel) {
            child.attrs.fill = mappedPanel
            child.attrs.stroke = blendHex(mappedPanel, theme.muted, 0.28)
            child.attrs['stroke-width'] = '1'
            layoutPanels.push({ box, fill: mappedPanel })
          } else if (fill === '#CBD5E1' || fill === '#D6DCE3') {
            child.attrs.fill = blendHex(masterBg, theme.muted, 0.42)
          } else if (fill === '#94A3B8' || fill === '#64748B') {
            child.attrs.fill = blendHex(masterBg, theme.muted, 0.62)
          }
        }
      }
    } else if (child.tag === 'circle') {
      const cid = child.attrs.id ?? ''
      if (cid.includes('browser-dot')) {
        child.attrs.fill = theme.accent
      } else if (cid.includes('node')) {
        child.attrs.fill = blendHex(masterBg, theme.surface, 0.55)
        child.attrs.stroke = theme.accent
      } else if (cid.includes('anchor')) {
        child.attrs.fill = blendHex(masterBg, theme.accent, 0.12)
        child.attrs.stroke = blendHex(masterBg, theme.accent, 0.34)
      } else {
        child.attrs.fill = blendHex(masterBg, theme.accent, 0.22)
        if (child.attrs.stroke) child.attrs.stroke = theme.accent
      }
    } else if (child.tag === 'line') {
      const lid = child.attrs.id ?? ''
      const originalStroke = child.attrs.stroke ?? ''
      if (lid.includes('axis')) child.attrs.stroke = blendHex(masterBg, theme.accent, 0.65)
      else if (originalStroke === '#CBD5E1' || originalStroke === '#D6DCE3') child.attrs.stroke = blendHex(masterBg, theme.muted, 0.38)
      else if (originalStroke === '#E2E8F0') child.attrs.stroke = blendHex(masterBg, theme.muted, 0.18)
      else child.attrs.stroke = blendHex(masterBg, theme.muted, 0.5)
      child.attrs['stroke-width'] = String(child.attrs['stroke-width'] ?? 3)
    }
  }

  // 调整图片槽位：绑定内部 asset key（绝不输出 1×1 黑图），并按需调整画框比例。
  const pictureKeys = options.pictureAssetKeys
  let pictureIndex = 0
  const nextChildren: SvgNode[] = []
  for (const child of root.children) {
    if (child.tag !== 'g') {
      nextChildren.push(child)
      continue
    }
    if (child.attrs['data-pptx-placeholder'] === 'picture') {
      const key = pictureKeys[pictureIndex] ?? pictureKeys[0]
      pictureIndex += 1
      if (!key) {
        // 无对应素材的图槽移除，避免出现黑框或空壳。
        continue
      }
      const bounds = parseBounds(child.attrs['data-pptx-bounds']) ?? [0, 0, 1280, 720]
      const [x, y, w, h] = computePictureBoundsSvg(bounds, options.pictureAspect)
      child.attrs['data-pptx-bounds'] = formatBounds([x, y, w, h])
        // 同步底层图片背景面板尺寸，保持边框贴合画框。
        for (const panel of root.children) {
          const pid = panel.attrs.id ?? ''
          if (panel.tag === 'rect' && (pid.includes('image-panel') || pid === 'picture-caption-image-panel')) {
            const pb = parseBounds([panel.attrs.x ?? '0', panel.attrs.y ?? '0', panel.attrs.width ?? '0', panel.attrs.height ?? '0'].join(' '))
            if (pb && Math.abs((pb[0] + pb[2] / 2) - (x + w / 2)) < 240) {
              panel.attrs.x = String(x)
              panel.attrs.y = String(y)
              panel.attrs.width = String(w)
              panel.attrs.height = String(h)
              // 更新前面已经 push 的面板填充记录对应 box
              for (const lp of layoutPanels) {
                if (lp.box[0] === pb[0] && lp.box[1] === pb[1]) lp.box = [x, y, w, h]
              }
            }
          }
        }
      child.attrs['data-asset'] = key
      child.attrs['data-fit'] = options.plan?.image?.crop === 'contain' ? 'contain' : 'cover'
      child.children = [] // 移除 1×1 占位载体 <image>，图片由转换器按内部绑定生成
      nextChildren.push(child)
      continue
    }

    if (child.attrs['data-pptx-placeholder'] === 'chart') {
      child.attrs['data-native-chart'] = 'main'
      child.attrs['data-slot-key'] = 'main'
      nextChildren.push(child)
      continue
    }
    if (child.attrs['data-pptx-placeholder'] === 'table') {
      child.attrs['data-native-table'] = 'main'
      child.attrs['data-slot-key'] = 'main'
      nextChildren.push(child)
      continue
    }

    // 若当前页有原生图表/表格/SmartArt，而布局没有专用槽位，把主正文 object 槽位升级为原生数据槽位。
    const objToken = child.children.find(c => c.tag === 'text')?.text.match(/\{\{([A-Z0-9_]+)\}\}/)?.[1] ?? ''
    const isMainObjectSlot = child.attrs['data-pptx-placeholder'] === 'object' && (objToken === 'CONTENT_AREA' || objToken === 'BODY_TEXT')
    const usedNativeDataSlot = nextChildren.some(n =>
      n.attrs['data-native-chart'] || n.attrs['data-native-table'] || n.attrs['data-smartart'] ||
      n.children.some(c => c.attrs['data-native-chart'] || c.attrs['data-native-table'] || c.attrs['data-smartart']),
    )
    const objBounds = parseBounds(child.attrs['data-pptx-bounds'])
    const canHostData = Boolean(objBounds && objBounds[3] >= 180 && objBounds[2] >= 260)
    if (isMainObjectSlot && !usedNativeDataSlot && objBounds && canHostData) {
      const attrName = item.chart ? 'data-native-chart' : item.table ? 'data-native-table' : item.smartart ? 'data-smartart' : null
      if (attrName) {
        const inner = node('g', { [attrName]: 'main', 'data-slot-key': 'main', 'data-pptx-bounds': formatBounds(objBounds) })
        nextChildren.push(node('g', { id: child.attrs.id ?? 'native-data-slot', 'data-pptx-bounds': formatBounds(objBounds) }, [inner]))
        continue
      }
    }

    const panelBg = panelFillForSlot(child, layoutPanels, theme, masterBg, onDarkField)
    const cb = parseBounds(child.attrs['data-pptx-bounds'])
    const coveredByScrim = cb ? scrimBoxes.some(sb =>
      cb[0] >= sb[0] - 2 && cb[1] >= sb[1] - 2 && cb[0] + cb[2] <= sb[0] + sb[2] + 2 && cb[1] + cb[3] <= sb[1] + sb[3] + 2,
    ) : false
    const fieldBg = coveredByScrim ? worstScrimBg : panelBg
    const darkField = coveredByScrim || isDarkColor(panelBg)
    const contentPlan = slotContentFor(info.id, child, { item, chapterNumber: options.chapterNumber })
    if (!contentPlan) continue
    const textNodes = makeSlotTextNodes(child, contentPlan, theme, fieldBg, fieldBg, darkField)
    nextChildren.push(node('g', { id: child.attrs.id ?? `slot-${nextChildren.length}`, 'data-pptx-bounds': child.attrs['data-pptx-bounds'] }, textNodes))
  }

  // 追加主题装饰（原生矩形/圆点，可在成稿中单独编辑）。
  nextChildren.push(...themeDecorationNodes(themeProfile, theme, masterBg))

  // 无额外证据文字的 KPI 证据面板一并移除，避免留下大面积空壳卡片（top_heavy_box_content）。
  if (info.layoutKey === 'kpi_dashboard') {
    const evidenceGroup = nextChildren.find(n => (n.attrs.id ?? '').includes('evidence-slot'))
    const hasEvidenceText = evidenceGroup?.children.some(n => n.tag === 'text')
    if (!hasEvidenceText) {
      root.children = nextChildren.filter(n => n.attrs.id !== 'kpi-dashboard-evidence-panel')
      root.attrs.viewBox = '0 0 1280 720'
      root.attrs.width = '1280'
      root.attrs.height = '720'
      root.attrs['font-family'] = 'Microsoft YaHei, Arial'
      return { svg: serializeSvg(root), layoutRef: info.id, layoutFamily: info.family }
    }
  }

  root.attrs.viewBox = '0 0 1280 720'
  root.attrs.width = '1280'
  root.attrs.height = '720'
  root.attrs['font-family'] = 'Microsoft YaHei, Arial'
  root.children = nextChildren
  return { svg: serializeSvg(root), layoutRef: info.id, layoutFamily: info.family }
}

/** 数据来自已确认大纲的真实 SlideSpec（绝不使用模板 <metadata> 中的示例数值）。 */
export function chartBindingFromItem(item: SlideSpec, theme: SlideTheme): Record<string, ChartBindingInput> | undefined {
  if (!item.chart) return undefined
  const chart: ChartBindingInput = {
    kind: item.chart.type === 'line' ? 'line' : item.chart.type === 'pie' ? 'pie' : 'bar',
    title: item.chart.title && item.chart.title !== item.title ? item.chart.title : undefined,
    categories: [...item.chart.categories],
    series: item.chart.series.map(s => ({ name: s.name, values: [...s.values] })),
    colors: [theme.accent, theme.muted, blendHex(theme.accent, theme.text, 0.4)],
    background: theme.surface,
    textColor: ensureContrast(theme.text, theme.surface, 4.5),
    axisColor: ensureContrast(theme.muted, theme.surface, 3.2),
    fontSize: 13,
    legend: item.chart.series.length > 1,
    stacked: item.chart.stacked,
    showValues: item.chart.showValues,
  }
  return { main: chart }
}

export function tableBindingFromItem(item: SlideSpec, theme: SlideTheme): Record<string, TableBindingInput> | undefined {
  if (!item.table || !item.table.headers.length) return undefined
  const headerFill = blendHex(theme.surface, theme.accent, 0.2)
  const textColor = ensureContrast(theme.text, theme.surface, 4.5)
  const rows = item.table.rows.map(r => [...r])
  const cells = [[...item.table.headers], ...rows]
  const maxLen = Math.max(...cells.map(r => r.length), 1)
  const padded = cells.map(r => Array.from({ length: maxLen }, (_, i) => r[i] ?? ''))
  const table: TableBindingInput = {
    cells: padded,
    header: true,
    fontSize: padded.length > 7 || maxLen > 5 ? 11 : 13,
    fill: theme.surface,
    textColor,
    borderColor: blendHex(theme.surface, theme.muted, 0.4),
    headerFill,
    headerTextColor: ensureContrast(theme.text, headerFill, 4.5),
  }
  return { main: table }
}

export function smartartBindingFromItem(item: SlideSpec, theme: SlideTheme): Record<string, SmartArtBindingInput> | undefined {
  if (!item.smartart?.nodes.length) return undefined
  const sa: SmartArtBindingInput = {
    kind: item.smartart.type,
    nodes: item.smartart.nodes.map(n => ({ ...n })),
    colors: [theme.accent, theme.muted],
    textColor: ensureContrast(theme.text, theme.surface, 4.5),
    fontSize: 14,
  }
  return { main: sa }
}

/** 生成用户可见的演讲者备注：只写用户内容、真实资料来源、真实图片署名和必要的版式说明；内部溯源保留在 page.design，不进备注。 */
function buildNotes(item: SlideSpec, imageCredits: string[], extraNotes: string[]): string {
  const credits = [...new Set(imageCredits.filter(Boolean))]
  const parts: string[] = []
  if (item.note) parts.push(item.note)
  if (item.source) parts.push('来源：' + item.source)
  for (const c of credits) parts.push('图片来源：' + c)
  parts.push(...extraNotes)
  return parts.filter(Boolean).join('\n')
}

export interface CompileTemplateOptions {
  item: SlideSpec
  spec: DeckSpec
  pageId: string
  idPrefix?: string
  layoutRef?: string
  plan?: SlideVisualPlan
  theme?: SlideTheme
  styleId?: string
  /** 直接指定图片画框比例（覆盖计划默认比例） */
  pictureAspect?: number
  /** 已解析的内部素材（key: 'main' 等，src 为安全 data URL） */
  assets?: Record<string, SvgAssetBinding>
  /** 本地 SVG 插画渲染出的 data URL（options.media.svg 允许时使用） */
  localSvgSrc?: string
  chapterNumber?: number
  svgOverride?: string
  svgSource?: SlidePageDesignMeta['svgSource']
  rasterizeComplex?: (svgFragment: string, box: { x: number; y: number; width: number; height: number }) => Promise<string | null>
}

export interface CompileTemplateResult extends SvgConvertResult {
  layoutRef: string
  layoutFamily: string
  composedSvg: string
  recomposedWithoutImage: boolean
}

/** 无图时选择同角色非图片版式（重新构图，不留空图框/黑框/1×1 占位）。 */
export function noPictureAlternative(assetId: string, item: SlideSpec, theme?: SlideTheme): string {
  const info = LAYOUT_ASSET_MAP[assetId]
  const key = info?.layoutKey ?? assetId
  const noImage = (id: string | undefined): id is string => Boolean(id && LAYOUT_ASSET_MAP[id] && LAYOUT_ASSET_MAP[id].pictureSlots === 0)
  if (theme) {
    const profile = themeDesignProfile(theme)
    const themed = item.kind === 'cover' || key === 'title_slide' ? profile.coverNoImage
      : item.kind === 'section' ? profile.sectionNoImage
        : item.kind === 'quote' ? profile.quoteNoImage
          : item.kind === 'closing' ? profile.closingNoImage
            : item.kind === 'content' || key === 'hero_side_scrim' || key === 'split_bleed' || key === 'split_bleed_reverse' ||
                key === 'picture_caption' || key === 'editorial_split' || key === 'title_picture' || key === 'screenshot_focus'
              ? profile.contentNoImage
              : profile.coverNoImage
    const picked = themed.find(noImage)
    if (picked) return picked
  }
  if (key === 'title_slide') return 'presentation_core:title_slide'
  if (item.kind === 'cover') return 'presentation_core:title_slide'
  if (item.kind === 'section') return 'presentation_core:section_header'
  if (item.kind === 'quote') return 'presentation_core:hero_statement'
  if (item.kind === 'closing') return 'presentation_core:hero_statement'
  if (key === 'hero_side_scrim' || key === 'split_bleed' || key === 'split_bleed_reverse') {
    return pointsLength(item) > 100 ? 'presentation_core:title_content' : 'presentation_core:two_content'
  }
  if (key === 'picture_caption') return 'presentation_core:content_caption'
  if (key === 'editorial_split') return 'presentation_core:two_content'
  if (key === 'title_picture') return 'presentation_core:title_content'
  return 'presentation_core:title_content'
}

function pointsLength(item: SlideSpec): number {
  return pointsOf(item).join('').length
}

function singlePictureAlternative(assetId: string, item: SlideSpec): string {
  const key = LAYOUT_ASSET_MAP[assetId]?.layoutKey ?? ''
  if (item.kind === 'cover') return 'editorial_bleed:hero_full'
  if (item.kind === 'closing') return 'editorial_bleed:closing_full'
  if (key.includes('banner')) return 'presentation_core:title_picture'
  return item.layout === 'image-left' ? 'presentation_core:picture_caption' : 'presentation_core:editorial_split'
}

/**
 * 统一编译入口：预览缩略图、样页和成稿全部调用本函数。
 * 组合真实 ppt-master SVG 模板 → 受限 SVG 校验 → 原生 SlidePage（文本/形状/图片/原生图表/表格/SmartArt）。
 */
function mustLayoutInfo(assetId: string): LayoutAssetInfo {
  const found = LAYOUT_ASSET_MAP[assetId] ?? LAYOUT_ASSETS.find(a => a.id === 'presentation_core:title_content') ?? LAYOUT_ASSETS[0]
  if (!found) throw new Error('ppt-master 布局目录为空')
  return found
}

interface PreparedTemplateConversion {
  convertOptions: SvgConvertOptions
  layoutRef: string
  layoutFamily: string
  composedSvg: string
  recomposedWithoutImage: boolean
  extraWarnings: string[]
}

function prepareTemplateConversion(options: CompileTemplateOptions, pictureBoxOverride?: { width: number; height: number }): PreparedTemplateConversion {
  const theme = options.theme ?? options.spec.theme
  const item = options.item
  const effectiveStyleId = options.styleId || options.spec.styleId || 'consulting-decision'
  const provenance = pptMasterProvenance(effectiveStyleId)

  const imageAssets: Record<string, SvgAssetBinding> = {}
  if (options.assets) {
    for (const [k, v] of Object.entries(options.assets)) {
      if (v?.src) imageAssets[k] = v
    }
  }
  if (!imageAssets.main && item.imageSrc) {
    imageAssets.main = { src: item.imageSrc, credit: item.imageCredit }
  }
  if (!imageAssets.main && options.localSvgSrc) {
    imageAssets.main = { src: options.localSvgSrc, credit: '本地 SVG 插画' }
  }

  let assetId = options.layoutRef || options.plan?.layoutRef || chooseDefaultLayout(options.spec, item, { hasImage: Boolean(Object.keys(imageAssets).length), respectLegacyLayout: Boolean(!options.plan && item.imageSrc) }).layoutRef
  let info = mustLayoutInfo(assetId)
  let recomposedWithoutImage = false
  const extraWarnings: string[] = []

  const availablePictureCount = Object.keys(imageAssets).length
  if (info.pictureSlots > 0 && availablePictureCount === 0) {
    const altId = noPictureAlternative(info.id, item, theme)
    extraWarnings.push(`第「${item.title}」页图片未就绪，已改用无图原生版式`)
    assetId = altId
    info = mustLayoutInfo(assetId)
    recomposedWithoutImage = true
  } else if (info.pictureSlots > 1 && availablePictureCount < info.pictureSlots) {
    if (availablePictureCount === 1) {
      assetId = singlePictureAlternative(info.id, item)
      info = mustLayoutInfo(assetId)
      extraWarnings.push(`「${item.title}」多图素材不足，已改为单图版式`)
    } else {
      assetId = noPictureAlternative(info.id, item, theme)
      info = mustLayoutInfo(assetId)
      recomposedWithoutImage = true
      extraWarnings.push(`「${item.title}」图片未就绪，已改为无图版式`)
    }
  }

  const imageCredits = Object.values(imageAssets).map(a => a.credit ?? '').filter(Boolean)
  if (options.svgOverride && options.svgOverride.trim()) {
    return {
      convertOptions: {
        svg: options.svgOverride,
        pageId: options.pageId,
        idPrefix: options.idPrefix ?? options.pageId,
        title: item.title,
        background: theme.background,
        assets: imageAssets,
        charts: chartBindingFromItem(item, theme),
        tables: tableBindingFromItem(item, theme),
        smartarts: smartartBindingFromItem(item, theme),
        rasterizeComplex: options.rasterizeComplex,
        design: {
          layoutRef: info.id,
          layoutFamily: info.family,
          styleId: effectiveStyleId,
          provenance,
          templateSha256: info.sha256,
          svgSource: 'agent-svg',
          fallbacks: [],
        },
        notes: buildNotes(item, imageCredits, ['页面构图：Agent 受约束 SVG（经安全校验与原生转换）']),
      },
      layoutRef: info.id,
      layoutFamily: info.family,
      composedSvg: options.svgOverride,
      recomposedWithoutImage,
      extraWarnings,
    }
  }

  const pictureAssetKeys = Object.keys(imageAssets)
  // 画框比例由显式视觉方案、pictureAspect 覆盖或预裁 imageSrc 比例决定。
  let pictureAspect: number | undefined
  if (pictureBoxOverride) pictureAspect = pictureBoxOverride.width / pictureBoxOverride.height
  else if (options.pictureAspect) pictureAspect = options.pictureAspect
  else if (!options.plan && item.imageSrc && !item.imageSrc.startsWith('data:image/svg')) {
    pictureAspect = item.kind === 'cover' || item.kind === 'closing' ? 0.8 : item.layout === 'image-left' || item.layout === 'image-right' ? 1 : undefined
  } else if (options.plan) {
    pictureAspect = aspectNumber(options.plan.image?.aspect)
  }

  const composed = composeTemplateSvg({
    assetId: info.id,
    item,
    plan: options.plan,
    theme,
    pictureAssetKeys,
    chapterNumber: options.chapterNumber,
    pictureAspect,
    pictureLayoutHint: item.layout,
  })

  return {
    convertOptions: {
      svg: composed.svg,
      pageId: options.pageId,
      idPrefix: options.idPrefix ?? options.pageId,
      title: item.title,
      background: theme.background,
      assets: imageAssets,
      charts: chartBindingFromItem(item, theme),
      tables: tableBindingFromItem(item, theme),
      smartarts: smartartBindingFromItem(item, theme),
      rasterizeComplex: options.rasterizeComplex,
      design: {
        layoutRef: composed.layoutRef,
        layoutFamily: composed.layoutFamily,
        styleId: effectiveStyleId,
        provenance,
        templateSha256: info.sha256,
        svgSource: options.svgSource ?? 'ppt-master-template',
        fallbacks: [],
      },
      notes: buildNotes(item, imageCredits, extraWarnings),
    },
    layoutRef: composed.layoutRef,
    layoutFamily: composed.layoutFamily,
    composedSvg: composed.svg,
    recomposedWithoutImage,
    extraWarnings,
  }
}

/** 解析 '16:9' / '1:1' / '0.8' 等形式的比例字符串。 */
export function aspectNumber(aspect: string | undefined): number | undefined {
  if (!aspect) return undefined
  if (aspect.includes(':')) {
    const [a, b] = aspect.split(':').map(Number)
    if (Number.isFinite(a) && Number.isFinite(b) && b > 0 && a > 0) return a / b
    return undefined
  }
  const n = Number(aspect)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

export async function compileTemplatePage(options: CompileTemplateOptions): Promise<CompileTemplateResult> {
  const theme = options.theme ?? options.spec.theme
  const plan = prepareTemplateConversion(options)
  const converted = await convertSvgToSlide(plan.convertOptions)
  const page = finalizePage(converted.page, options.item, theme, options.plan)
  return {
    ...converted,
    warnings: [...plan.extraWarnings, ...converted.warnings],
    page,
    layoutRef: plan.layoutRef,
    layoutFamily: plan.layoutFamily,
    composedSvg: plan.composedSvg,
    recomposedWithoutImage: plan.recomposedWithoutImage,
  }
}

/** 同步编译入口：与异步入口在无复杂路径模板下产出完全一致的 SlidePage。 */
export function compileTemplatePageSync(options: CompileTemplateOptions): CompileTemplateResult {
  const theme = options.theme ?? options.spec.theme
  const plan = prepareTemplateConversion(options)
  const converted = convertSvgToSlideSync(plan.convertOptions)
  const page = finalizePage(converted.page, options.item, theme, options.plan)
  return {
    ...converted,
    warnings: [...plan.extraWarnings, ...converted.warnings],
    page,
    layoutRef: plan.layoutRef,
    layoutFamily: plan.layoutFamily,
    composedSvg: plan.composedSvg,
    recomposedWithoutImage: plan.recomposedWithoutImage,
  }
}

function finalizePage(page: SlidePage, item: SlideSpec, theme: SlideTheme, plan?: SlideVisualPlan): SlidePage {
  page.title = item.title
  const normalize = (s: string) => s.replace(/\s+/g, '')
  const targetTitle = normalize(item.title)
  // 标题置首：允许长标题在 SVG 中按 tspan 折行（含 \n），不重复插入标题框。
  const titleIdx = page.elements.findIndex(el => normalize(el.text) === targetTitle || normalize(el.text).startsWith(targetTitle.slice(0, 10)))
  if (titleIdx > 0) {
    const [titleEl] = page.elements.splice(titleIdx, 1)
    page.elements.unshift(titleEl)
  } else if (!page.elements.some(el => normalize(el.text) === targetTitle) && targetTitle) {
    // 若 Agent SVG 漏了标题，补一个原生标题文本框放在顶部安全区（绝不空白）。
    page.elements.unshift({
      id: `${page.id}-title-guarantee`,
      x: 48, y: 24, width: 864, text: item.title, fontSize: 26,
      fill: ensureContrast(theme.text, page.background ?? theme.background, 4.6),
      fontFamily: theme.titleFont ? slideFontFace(theme.titleFont) : 'Microsoft YaHei',
      bold: true, align: 'left',
    })
  }
  void plan
  return page
}

export interface ChooseLayoutContext {
  hasImage: boolean
  imageCount?: number
  styleId?: string
  avoidRefs?: string[]
  avoidFamilies?: string[]
  layoutHint?: string
  /** 直接给定 item.layout 与预裁 imageSrc 时优先按左/右图分栏选模板 */
  respectLegacyLayout?: boolean
}

function imageRoleOfLayout(layoutRef: string): 'left' | 'right' | 'banner' | 'full' | 'none' {
  const key = LAYOUT_ASSET_MAP[layoutRef]?.layoutKey ?? ''
  if (key === 'picture_caption' || key === 'split_bleed' || key === 'screenshot_focus' || key === 'two_picture_caption') return 'left'
  if (key === 'editorial_split' || key === 'split_bleed_reverse') return 'right'
  if (key === 'title_picture') return 'banner'
  if (key === 'hero_full' || key === 'hero_side_scrim' || key === 'chapter_full' || key === 'quote_over_image' ||
    key === 'closing_full' || key === 'triptych' || key === 'image_grid_four') return 'full'
  return 'none'
}

const layoutBodySlotCache = new Map<string, boolean>()

/** 模板是否真实含有可承载正文的文本槽（排除仅标题/图片/来源署名的版式）。 */
function layoutHasBodySlot(layoutRef: string): boolean {
  const cached = layoutBodySlotCache.get(layoutRef)
  if (cached !== undefined) return cached
  let has = false
  try {
    const raw = getLayoutSvg(layoutRef)
    for (const match of raw.matchAll(/<g\b[^>]*data-pptx-placeholder="([^"]+)"[^>]*>[\s\S]*?<\/g>/g)) {
      const placeholder = match[1]
      if (placeholder !== 'body' && placeholder !== 'subtitle' && placeholder !== 'object') continue
      const token = match[0].match(/\{\{([A-Z0-9_]+)\}\}/)?.[1] ?? ''
      if (token === 'CHAPTER_NUM' || token === 'SOURCE' || token === 'ATTRIBUTION' || token === 'CONTACT_LINE') continue
      has = true
      break
    }
  } catch {
    has = false
  }
  layoutBodySlotCache.set(layoutRef, has)
  return has
}

const BODY_CONTENT_IMAGE_FALLBACKS = [
  'presentation_core:screenshot_focus',
  'presentation_core:picture_caption',
  'presentation_core:editorial_split',
  'editorial_bleed:hero_side_scrim',
  'editorial_bleed:split_bleed',
  'editorial_bleed:split_bleed_reverse',
]

/** 有正文的配图内容页只保留真实带正文槽的版式；无正文槽的候选（如 title_picture）原位替换为同极性单图正文版式。 */
function bodySafeContentImageCandidates(themed: string[]): string[] {
  const used = new Set(themed)
  const out: string[] = []
  for (const id of themed) {
    if (layoutHasBodySlot(id)) {
      out.push(id)
      continue
    }
    const removed = LAYOUT_ASSET_MAP[id]
    const replacement = BODY_CONTENT_IMAGE_FALLBACKS.find(ref => {
      const candidate = LAYOUT_ASSET_MAP[ref]
      return candidate && candidate.pictureSlots === 1 && layoutHasBodySlot(ref) && !used.has(ref) &&
        (!removed || candidate.polarity === removed.polarity)
    })
    if (replacement) {
      used.add(replacement)
      out.push(replacement)
    }
  }
  return out
}

/** 纯本地的内容驱动版式选择（结合信息模型、素材可用性、阅读模式与相邻页节奏）。 */
export function chooseDefaultLayout(spec: DeckSpec, item: SlideSpec, ctx: ChooseLayoutContext): { layoutRef: string; reason: string } {
  const styleId = ctx.styleId ?? spec.styleId ?? recommendedStyleId(spec)
  const profile = themeDesignProfile(spec.theme)
  const avoid = new Set(ctx.avoidRefs ?? [])
  const avoidFamilies = new Set(ctx.avoidFamilies ?? [])
  const pick = (candidates: string[], reason: string): { layoutRef: string; reason: string } => {
    const valid = [...new Set(candidates)].filter(id => LAYOUT_ASSET_MAP[id])
    const fresh = valid.find(id => !avoid.has(id) && !avoidFamilies.has(LAYOUT_ASSET_MAP[id].family)) ?? valid.find(id => !avoid.has(id)) ?? valid[0]
    return { layoutRef: fresh ?? 'presentation_core:title_content', reason: `${profile.label}主题：${reason}` }
  }

  if (item.kind === 'cover') {
    if (ctx.hasImage && ctx.respectLegacyLayout && item.layout === 'image-left') {
      return pick(['presentation_core:picture_caption'], '按指定的左图右文版式排布封面主视觉')
    }
    if (ctx.hasImage && ctx.respectLegacyLayout && item.layout === 'image-right') {
      return pick(['presentation_core:editorial_split'], '按指定的右图左文版式排布封面主视觉')
    }
    if (ctx.hasImage) return pick(profile.coverImage, '封面主视觉按主题构图并保留真实图片槽')
    return pick(profile.coverNoImage, '封面无图时使用主题对应的纯文字主张版式')
  }
  if (item.kind === 'section') {
    if (ctx.hasImage) return pick(profile.sectionImage, '章节页重置视觉节奏并保留主题图片槽')
    return pick(profile.sectionNoImage, '章节导航页使用清晰结构标识')
  }
  if (item.kind === 'closing') {
    if (ctx.hasImage && ctx.respectLegacyLayout && item.layout === 'image-left') {
      return pick(['presentation_core:picture_caption'], '按左图右文排布结尾要点与主视觉')
    }
    if (ctx.hasImage && ctx.respectLegacyLayout) return pick(['presentation_core:editorial_split'], '按右图左文排布结尾要点与主视觉')
    if (ctx.hasImage) return pick(profile.closingImage, '结尾页以主题主视觉收束核心结论')
    return pick(profile.closingNoImage, '结尾给出明确结论或行动号召而非空泛致谢')
  }
  if (item.kind === 'quote' || item.quote) {
    if (ctx.hasImage) return pick(profile.quoteImage, '引述与主视觉按主题层级组合')
    return pick(profile.quoteNoImage, '引述以留白和大字号突出观点')
  }
  if (item.chart) {
    return pick(profile.chart, '数值对比采用原生图表与洞察分栏，保持数据可读')
  }
  if (item.table) {
    return pick(profile.table, '行列矩阵采用原生可编辑表格与摘要栏')
  }
  if (item.kind === 'comparison' || (item.columns && item.columns.length >= 2)) {
    return pick(profile.comparison, '对比关系用双栏对齐呈现，不用装饰图遮挡数据')
  }
  if (item.kind === 'kpi' || (item.cards && item.cards.length)) {
    return pick(profile.kpi, '关键指标采用指标卡与证据区层级')
  }
  if (item.kind === 'timeline' || (item.milestones && item.milestones.length <= 4 && item.milestones.length > 0)) {
    return pick(profile.timeline, '时间顺序或里程碑用横向流程节点')
  }
  if (item.kind === 'smartart' && item.smartart) {
    return pick(['presentation_core:title_content', 'presentation_core:data_story'], '流程/层级关系绑定原生可编辑 SmartArt')
  }
  if (item.kind === 'agenda') {
    return pick(['presentation_core:title_content', 'presentation_core:two_content'], '目录采用清晰序号列表或双栏导航')
  }

  // 普通 content 页：依据主题编排节奏、是否有图、文字容量、布局方向与相邻构图选择。
  const pts = pointsOf(item)
  const charCount = pts.join('').length
  if (ctx.hasImage) {
    const hasBody = pts.length > 0 || Boolean(item.note?.trim())
    const bodySafe = hasBody ? bodySafeContentImageCandidates(profile.contentImage) : profile.contentImage
    const themed = bodySafe.length ? bodySafe : hasBody
      ? ['presentation_core:picture_caption', 'presentation_core:editorial_split']
      : profile.contentImage
    if (planTreatmentWantsFullBleed(spec, item, charCount, styleId)) {
      const wide = themed.filter(id => ['full', 'banner'].includes(imageRoleOfLayout(id)))
      return pick(wide.length ? [...wide, ...themed] : themed, '重点视觉主张页使用全幅/横幅场景，形成视觉高潮')
    }
    if (item.layout === 'image-left') {
      const left = themed.filter(id => imageRoleOfLayout(id) === 'left')
      return pick(left.length ? [...left, ...themed] : ['presentation_core:picture_caption', 'presentation_core:editorial_split'], '非对称图文分栏，图片居左建立视觉锚点')
    }
    if (item.layout === 'image-right') {
      const right = themed.filter(id => imageRoleOfLayout(id) === 'right')
      return pick(right.length ? [...right, ...themed] : ['presentation_core:editorial_split', 'presentation_core:picture_caption'], '非对称图文分栏，右图左文保持正文极性')
    }
    if (item.layout === 'image-full') {
      const wide = themed.filter(id => ['full', 'banner'].includes(imageRoleOfLayout(id)))
      return pick(wide.length ? [...wide, ...themed] : themed, '宽幅主图配标题的画廊式版式')
    }
    return pick(themed, '图文分栏分离文字与照片，按主题节奏交替构图')
  }

  if (charCount > 220) return pick(profile.contentDense, '论证密度较高时用整幅正文区或侧栏注释版式保证字号下限')
  if (pts.length === 3 && pts.every(p => p.length <= 34)) {
    return pick(profile.contentShortThree, '三项并列要点按主题节奏组织卡片或分栏结构')
  }
  if (charCount <= 65 && pts.length <= 2) {
    return pick(profile.contentSparse, '单点聚焦页保留充足留白，形成呼吸节奏')
  }
  return pick(profile.contentNoImage, '按论证顺序组织正文层级与留白，保持主题内页节奏')
}

function planTreatmentWantsFullBleed(spec: DeckSpec, item: SlideSpec, charCount: number, styleId: string): boolean {
  if (item.layout === 'image-full') return true
  const fullBleedCount = spec.pages.filter(p => p.kind === 'content').length
  void fullBleedCount
  return charCount > 0 && charCount <= 90 && (styleId === 'narrative-keynote' || styleId === 'creative-pitch' || styleId === 'product-launch')
}

export { contrastRatioHex, relativeLuminance }
export type { SlideChartElement, SlideTableElement }
