// 逐页视觉规划：结合页面观点、证据载体、前后页节奏、素材权限与用户显式约束决定视觉方案。
// 纯 TypeScript（slideMedia / deckTemplates 仅 type-only 引用），可直接在 Node 测试中验证分布。
import type { DeckSpec, SlideSpec } from './deckTemplates.ts'
import type { MediaOptions } from './slideMedia'
import type { SlideDesignConstraints, SlideImagePlan, SlideVisualPlan, VisualIntent, VisualTreatment } from '../../../types/slideDesign'
import { chooseDefaultLayout, getLayoutSvg, LAYOUT_ASSET_MAP } from './pptMaster.ts'
import { themeDesignProfile } from './slideTheme.ts'

export const defaultMedia = (): MediaOptions => ({
  svg: true, gallery: false, web: false, generate: false, density: 'medium',
})

export interface VisualPlanContext {
  constraints?: SlideDesignConstraints
  /** 文稿已使用的布局（续写时避免与前序页重复构图） */
  existingLayouts?: string[]
  /** 局部重设计时保留的元素与手工文本 */
  preserveByPage?: Record<string, { preserve: string[]; texts: string[] }>
}

/** 解析用户明确提出的配图限制（与构图建议区分；只有用户明说才设 onlyCoverImages）。 */
export function parseVisualConstraints(text: string, current: SlideDesignConstraints): SlideDesignConstraints {
  const next = { ...current }
  if (/(?:只|仅)(?:要|有|给|为|在|想)?(?:封面|首页)(?:有图|配图|加图|插图)?|仅首页配图|除了封面都?不要图|非封面不要配图/.test(text)) {
    next.onlyCoverImages = true
  }
  if (/取消.*(?:仅封面|只.*封面)|恢复.*(?:自动配图|按内容配图)/.test(text)) {
    next.onlyCoverImages = undefined
  }
  if (/无外部图片|不要外部图片|不用外部图片|禁止联网配图|不联网配图/.test(text)) {
    next.noExternalImages = true
  } else if (/允许联网配图|开启联网配图/.test(text)) {
    next.noExternalImages = undefined
  }
  return next
}

function textOfPoints(item: SlideSpec): string {
  if (item.points?.length) return item.points.join('')
  if (item.columns?.length) return item.columns.flatMap(c => c.points).join('')
  if (item.cards?.length) return item.cards.map(c => c.label + c.value).join('')
  return item.subtitle ?? ''
}

function intentOf(item: SlideSpec): VisualIntent {
  if (item.kind === 'cover') return 'hook'
  if (item.kind === 'section') return 'transition'
  if (item.kind === 'closing') return 'action'
  if (item.kind === 'quote' || item.quote) return 'quote'
  if (item.kind === 'comparison' || (item.columns?.length ?? 0) >= 2) return 'comparison'
  if (item.kind === 'chart' || item.kind === 'table' || item.kind === 'kpi' || item.chart || item.table) return 'data'
  if (item.kind === 'timeline' || item.kind === 'smartart' || item.milestones) return 'process'
  if (item.source || /\d+%|\d+\.\d+/.test(item.title)) return 'evidence'
  if (item.kind === 'agenda') return 'context'
  return 'claim'
}

function concreteSubjectScore(text: string): number {
  const m = text.match(/城市|建筑|工厂|风电|光伏|自然|森林|海洋|山|河流|人物|团队|办公|产品|手机|芯片|汽车|实验室|校园|医院|用户|场景|设备|机器人|卫星|农业|物流|港口/g)
  return m ? Math.min(24, new Set(m).size * 7) : 0
}

function treatmentForLayout(layoutRef: string, needsImage: boolean): { treatment: VisualTreatment; family: string } {
  const info = LAYOUT_ASSET_MAP[layoutRef]
  const key = info?.layoutKey ?? layoutRef
  const family = info?.family ?? layoutRef
  if (!needsImage) {
    if (family === 'chart-insight' || family === 'data-story') return { treatment: 'chart-focus', family }
    if (family === 'table-summary') return { treatment: 'table-focus', family }
    if (family === 'comparison') return { treatment: 'comparison-grid', family }
    if (family === 'kpi-grid' || family === 'three-card') return { treatment: 'kpi-grid', family }
    if (family === 'timeline') return { treatment: 'timeline', family }
    if (family === 'hero-statement' || family === 'dark-statement') return { treatment: 'statement', family }
    if (family === 'whitespace-title') return { treatment: 'whitespace', family }
    return { treatment: 'core', family }
  }
  if (key === 'hero_side_scrim') return { treatment: 'side-scrim', family }
  if (family === 'full-bleed-bottom' || family === 'closing-bleed' || family === 'chapter-bleed' || family === 'quote-bleed') {
    return { treatment: 'full-bleed-scrim', family }
  }
  if (family === 'bleed-left-split' || family === 'bleed-right-split' || family === 'picture-caption-left' || family === 'editorial-split-right') {
    return { treatment: 'asymmetric-split', family }
  }
  if (family === 'triptych') return { treatment: 'triptych', family }
  return { treatment: 'framed', family }
}

function parseBoundsAttr(raw: string): { x: number; y: number; width: number; height: number } | null {
  const m = raw.match(/data-pptx-bounds="([^"]+)"/)
  if (!m) return null
  const [x, y, w, h] = m[1].trim().split(/\s+/).map(Number)
  if ([x, y, w, h].some(n => !Number.isFinite(n))) return null
  return { x: x * 0.75, y: y * 0.75, width: w * 0.75, height: h * 0.75 }
}

/** 从真实模板 SVG 的文字槽位 data-pptx-bounds 推导文字安全区（960×540 坐标）。 */
export function textRegionForLayout(layoutRef: string): { x: number; y: number; width: number; height: number } {
  const assetId = layoutRef
  const fallback = { x: 48, y: 36, width: 480, height: 460 }
  const raw = (() => {
    try { return getLayoutSvg(assetId) } catch { return '' }
  })()
  if (!raw) return fallback
  const boxes: { x: number; y: number; width: number; height: number }[] = []
  const groupRe = /<g\b[^>]*data-pptx-placeholder="(title|subtitle|body)"[^>]*>[\s\S]*?<\/g>/g
  for (const m of raw.matchAll(groupRe)) {
    const b = parseBoundsAttr(m[0])
    if (b) boxes.push(b)
  }
  if (!boxes.length) return fallback
  const minX = Math.min(...boxes.map(b => b.x))
  const minY = Math.min(...boxes.map(b => b.y))
  const maxX = Math.max(...boxes.map(b => b.x + b.width))
  const maxY = Math.max(...boxes.map(b => b.y + b.height))
  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.round(Math.max(120, maxX - minX)),
    height: Math.round(Math.max(80, maxY - minY)),
  }
}

function aspectForLayout(layoutRef: string): string {
  const info = LAYOUT_ASSET_MAP[layoutRef]
  const key = info?.layoutKey ?? ''
  if (key === 'split_bleed' || key === 'split_bleed_reverse') return '8:9'
  if (key === 'title_picture') return '16:9'
  if (info && info.pictureSlots > 0 && key !== 'hero_full' && key !== 'hero_side_scrim' && key !== 'chapter_full' && key !== 'quote_over_image' && key !== 'closing_full') {
    return '4:3'
  }
  return '16:9'
}

/**
 * 逐页生成结构化视觉方案。
 * - 观点、证据（图表/表格/对比/KPI）决定证据载体优先级，数据/对比页不被装饰图遮挡。
 * - 相邻页节奏与文稿已用构图影响 layoutRef 与是否需要图片，避免单调或机械奇偶交替。
 * - 外部素材仅在 options.web/gallery/generate 至少开启一个且约束未禁止外部图时标记 permitted-media；
 *   无外部图片版权限的“无外部图片版”绝不会产生外部请求计划。
 */
export function planSlideVisuals(spec: DeckSpec, options: MediaOptions, context: VisualPlanContext = {}): SlideVisualPlan[] {
  const constraints = context.constraints
  const externalAllowed = !constraints?.noExternalImages && Boolean(options.web || options.gallery || options.generate)
  const localSvgAllowed = Boolean(options.svg)
  const anyVisualSource = externalAllowed || localSvgAllowed
  const chosenRefs: string[] = []
  const chosenFamilies: string[] = []
  const existing = context.existingLayouts ?? []
  const plans: SlideVisualPlan[] = []
  let recentImageRun = 0

  for (let index = 0; index < spec.pages.length; index++) {
    const item = spec.pages[index]
    const prevItem = spec.pages[index - 1]
    const nextItem = spec.pages[index + 1]
    const intent = intentOf(item)
    const pointsText = textOfPoints(item)
    const charCount = pointsText.length
    const isDataEvidence = Boolean(item.chart || item.table || item.kind === 'chart' || item.kind === 'table' || item.kind === 'comparison' || (item.columns?.length ?? 0) >= 2)
    const onlyCover = Boolean(constraints?.onlyCoverImages)

    let needsImage = false
    let useLocalSvg = false
    const imageEligibleKind = item.kind === 'cover' || item.kind === 'section' || item.kind === 'closing' || item.kind === 'quote' || item.kind === 'content'

    if (anyVisualSource && !onlyCover && imageEligibleKind) {
      if (item.kind !== 'content') {
        // 封面默认有视觉潜力；章节与结尾页在默认 medium 下保留克制排版，high 丰富度才配全幅照片。
        needsImage = item.kind === 'cover' || (options.density === 'high' && (item.kind === 'closing' || item.kind === 'section')) || Boolean(item.imageSrc)
      } else if (!isDataEvidence) {
        // 内容页内容驱动的视觉得分（不再使用 length>180 一刀切或奇偶取模）
        const subject = `${item.imageQuery ?? ''} ${item.title} ${pointsText.slice(0, 60)}`
        let score = 30 + concreteSubjectScore(subject)
        if (item.imageQuery?.trim()) score += 20
        if (item.layout === 'image-full') score += 25
        if (charCount <= 80) score += 16
        else if (charCount <= 160) score += 8
        else score -= 12
        if ((item.points?.length ?? 0) >= 5) score -= 18
        if (recentImageRun >= 1) score -= options.density === 'high' ? 12 : 26
        if (prevItem?.kind === 'chart' || prevItem?.kind === 'table' || prevItem?.kind === 'comparison') score += 10 // 数据页之后用视觉页调节节奏
        const threshold = options.density === 'high' ? 30 : options.density === 'low' ? 62 : 44
        needsImage = score >= threshold || Boolean(item.imageSrc && item.layout !== 'text')
      }
    } else if (onlyCover && item.kind === 'cover' && anyVisualSource) {
      needsImage = true
    }

    if (needsImage) {
      useLocalSvg = !externalAllowed && localSvgAllowed
    } else {
      useLocalSvg = false
    }

    // 相邻页与文稿已用构图去重（相邻两页尽量不重复 layoutRef 或同一构图族）。
    const recentRefs = [...existing.slice(-4), ...chosenRefs].slice(-6)
    const recentFamilies = [...chosenFamilies].slice(-2)
    const layoutHint = needsImage
      ? (item.layout === 'image-left' ? 'image-left' : item.layout === 'image-right' ? 'image-right' : item.layout === 'image-full' ? 'image-full' : undefined)
      : item.layout
    const effectiveItem: SlideSpec = layoutHint && layoutHint !== item.layout ? { ...item, layout: layoutHint as SlideSpec['layout'] } : item
    const hasImageForLayout = needsImage || (item.kind !== 'content' && false)
    const choice = chooseDefaultLayout(spec, effectiveItem, {
      hasImage: hasImageForLayout,
      styleId: spec.styleId,
      avoidRefs: recentRefs.slice(-3),
      avoidFamilies: item.kind === 'content' ? recentFamilies.slice(-1) : [],
    })
    // 若规划需要图但所选模板无图槽（如无图备选），按主题偏好与相邻去重换成带图版式
    let layoutRef = choice.layoutRef
    const layoutInfo = LAYOUT_ASSET_MAP[layoutRef]
    if (needsImage && layoutInfo && layoutInfo.pictureSlots === 0) {
      const profile = themeDesignProfile(spec.theme)
      const themedImageLayouts = item.kind === 'cover' ? profile.coverImage
        : item.kind === 'closing' ? profile.closingImage
          : item.kind === 'section' ? profile.sectionImage
            : item.kind === 'quote' ? profile.quoteImage
              : profile.contentImage
      const fallbackImageLayout = themedImageLayouts.find(ref => LAYOUT_ASSET_MAP[ref]?.pictureSlots > 0 && !recentRefs.slice(-1).includes(ref))
        ?? themedImageLayouts.find(ref => LAYOUT_ASSET_MAP[ref]?.pictureSlots > 0)
        ?? 'presentation_core:editorial_split'
      if (!recentRefs.slice(-1).includes(fallbackImageLayout)) layoutRef = fallbackImageLayout
    }

    const info = LAYOUT_ASSET_MAP[layoutRef]
    const { treatment, family } = treatmentForLayout(layoutRef, needsImage && (info?.pictureSlots ?? 0) > 0)
    const actuallyNeedsImage = needsImage && (info?.pictureSlots ?? 0) > 0

    let imagePlan: SlideImagePlan | undefined
    if (actuallyNeedsImage) {
      const isScreenshot = /截图|界面|产品页面|原型|screenshot|ui\b/i.test(item.title + ' ' + (item.imageQuery ?? ''))
      const scrimmed = treatment === 'full-bleed-scrim' || treatment === 'side-scrim' || treatment === 'triptych'
      imagePlan = {
        purpose: item.kind === 'cover' || item.kind === 'section' || item.kind === 'closing' ? 'atmosphere' : item.source ? 'evidence' : 'context',
        query: (item.imageQuery?.trim() || item.title).slice(0, 120),
        aspect: aspectForLayout(layoutRef),
        crop: isScreenshot ? 'contain' : 'cover',
        sourcePreference: externalAllowed ? 'permitted-media' : useLocalSvg ? 'local-svg' : 'none',
        textRegion: textRegionForLayout(layoutRef),
        scrimOpacity: scrimmed ? 0.74 : 0,
      }
    }

    const preserve = context.preserveByPage?.[item.pageId ?? String(index)]?.preserve ?? []
    const preserveTexts = context.preserveByPage?.[item.pageId ?? String(index)]?.texts ?? []

    const plan: SlideVisualPlan = {
      pageId: item.pageId,
      pageIndex: index,
      intent,
      claim: item.title,
      visualFocus: item.imageQuery?.trim() || pointsText.slice(0, 36) || item.title,
      layoutRef,
      layoutFamily: family,
      treatment,
      needsImage: actuallyNeedsImage,
      useLocalSvg: actuallyNeedsImage && (useLocalSvg || (!externalAllowed && localSvgAllowed)),
      ...(imagePlan ? { image: imagePlan } : {}),
      nativeChart: Boolean(item.chart),
      nativeTable: Boolean(item.table),
      nativeSmartart: Boolean(item.smartart) || item.kind === 'smartart',
      preserve,
      preserveTexts,
      whitespace: isDataEvidence || charCount > 200 ? 'dense' : charCount < 60 || item.kind === 'cover' || item.kind === 'section' || item.kind === 'quote' ? 'generous' : 'balanced',
      reason: buildReason(item, index, prevItem, nextItem, actuallyNeedsImage, externalAllowed, localSvgAllowed, choice.reason, onlyCover),
    }
    plans.push(plan)
    chosenRefs.push(layoutRef)
    chosenFamilies.push(family)
    recentImageRun = actuallyNeedsImage ? recentImageRun + 1 : 0
  }

  // 保证开启素材后不退化回“只有封面配图”的分布缺陷（用户显式 onlyCoverImages 约束除外）。
  if (anyVisualSource && !onlyCoverImagesIn(constraints) && !plans.some(p => p.pageIndex > 0 && p.needsImage)) {
    const candidateIdx = spec.pages.findIndex((p, i) =>
      i > 0 && (p.kind === 'content' || p.kind === 'section' || p.kind === 'quote') && !p.chart && !p.table,
    )
    if (candidateIdx > 0) {
      const item = spec.pages[candidateIdx]
      const profile = themeDesignProfile(spec.theme)
      const themedImageLayouts = item.kind === 'section' ? profile.sectionImage
        : item.kind === 'quote' ? profile.quoteImage
          : profile.contentImage
      const altRef = themedImageLayouts.find(ref => LAYOUT_ASSET_MAP[ref]?.pictureSlots > 0) ?? 'presentation_core:editorial_split'
      const prevRef = plans[candidateIdx - 1]?.layoutRef
      const layoutRef = (prevRef === altRef ? themedImageLayouts.find(ref => ref !== prevRef && LAYOUT_ASSET_MAP[ref]?.pictureSlots > 0) : undefined) ?? altRef
      const finalLayout = LAYOUT_ASSET_MAP[layoutRef] ? layoutRef : altRef
      const themedTreatment = treatmentForLayout(finalLayout, true)
      plans[candidateIdx] = {
        ...plans[candidateIdx],
        layoutRef: finalLayout,
        layoutFamily: LAYOUT_ASSET_MAP[finalLayout]?.family ?? themedTreatment.family,
        treatment: themedTreatment.treatment,
        needsImage: true,
        useLocalSvg: !externalAllowed && localSvgAllowed,
        image: {
          purpose: 'context',
          query: (item.imageQuery?.trim() || item.title).slice(0, 120),
          aspect: aspectForLayout(finalLayout),
          crop: 'cover',
          sourcePreference: externalAllowed ? 'permitted-media' : 'local-svg',
          textRegion: textRegionForLayout(finalLayout),
          scrimOpacity: themedTreatment.treatment === 'full-bleed-scrim' || themedTreatment.treatment === 'side-scrim' ? 0.74 : 0,
        },
        reason: plans[candidateIdx].reason + '；为避免配图只集中在封面，按主题内容节奏在本非封面页安排视觉主体',
      }
    }
  }
  return plans
}

function onlyCoverImagesIn(constraints?: SlideDesignConstraints): boolean {
  return Boolean(constraints?.onlyCoverImages)
}

function buildReason(
  item: SlideSpec, index: number, prev: SlideSpec | undefined, next: SlideSpec | undefined,
  needsImage: boolean, externalAllowed: boolean, localSvgAllowed: boolean, layoutReason: string, onlyCover: boolean,
): string {
  const parts: string[] = []
  if (onlyCover) parts.push('用户明确要求仅封面配图，本页遵循显式约束')
  else if (needsImage) {
    parts.push(`本页以「${item.title.slice(0, 14)}」为视觉主体，承担${item.kind === 'cover' ? '开场印象' : item.kind === 'closing' ? '收束' : '场景化证据'}作用`)
    if (!externalAllowed) parts.push(localSvgAllowed ? '未开启外部素材，使用本地 SVG 插画' : '外部素材已关闭')
    else if (prev?.kind === 'chart' || prev?.kind === 'comparison') parts.push('紧接数据/对比页，用视觉场景调节阅读节奏')
  } else if (item.chart || item.table || item.kind === 'comparison') {
    parts.push('数据/对比证据需要完整可读画布，不叠加装饰配图')
  } else if (item.kind !== 'cover' && !localSvgAllowed && !externalAllowed) {
    parts.push('未开启任何配图来源，采用纯文字与原生图形版式')
  } else {
    parts.push(index > 0 && prev && (item.kind === prev.kind || next?.kind === item.kind) ? '为保持前后页节奏变化与留白，本页采用非配图构图' : '观点以文字层级表达更清晰，保留留白')
  }
  parts.push(layoutReason)
  return parts.join('；')
}

/** 保留旧签名供素材选择器显示配图页数与封面缩略图预览使用；内部已由逐页视觉规划驱动。 */
export function visualPages(spec: DeckSpec, options: MediaOptions): number[] {
  if (!options.svg && !options.generate && !options.gallery && !options.web) return []
  const plans = planSlideVisuals(spec, options)
  return plans.filter(p => p.needsImage).map(p => p.pageIndex)
}

export interface ImageRequest {
  op: 'add' | 'replace' | 'delete'
  index: number | null
  imageIndex?: number
  side?: 'left' | 'right'
  query: string
}

export type EditImage = (request: ImageRequest & {
  load: (title: string) => Promise<{ src: string; credit: string } | null>
}) => Promise<void>

const digits = '零一二三四五六七八九'
function ordinal(value: string) {
  if (/^\d+$/.test(value)) return Number(value)
  const [tens, ones] = value.replace('两', '二').split('十')
  if (ones === undefined) return digits.indexOf(tens)
  return (tens ? digits.indexOf(tens) : 1) * 10 + digits.indexOf(ones)
}

/** 仅解析单页图片指令。最终修改需在卡片中确认，避免把提问直接当作删除。 */
export function imageRequest(text: string): ImageRequest | null {
  if (/不要|别删|不用|不需要|禁止|[？?]|能否|如何|怎么|整套|所有页|每一?页/.test(text)) return null
  if (!/图[片像]|插画|照片|配图|张.*图|张.*照|生图|示意图|插图|张.*风景|张.*海报|加一张|插一张/.test(text)) return null
  const op = /删除|移除|删掉|去掉/.test(text) ? 'delete'
    : /替换|更换|换成|换一张|换掉/.test(text) ? 'replace'
      : /插入|插一张|增加|添加|配图|加|放|配一|生图|画一/.test(text) ? 'add' : null
  if (!op || /(?:一份|一套|整份).*(?:ppt|演示|汇报|课件)/i.test(text)) return null
  if (/插入一?页|加一?页|新增一?页|插一?页/.test(text)) return null
  const pages = [...text.matchAll(/第?\s*([0-9一二三四五六七八九十两]+)\s*页/g)]
  if (pages.length > 1) return null
  const target = text.match(/第\s*([0-9一二三四五六七八九十两]+)\s*张/)
  const query = text.replace(/^.*(?:替换为|换成|改成|图片为|图片改为)/, '').replace(/第?\s*[0-9一二三四五六七八九十两]+\s*页|当前页|这一页|本页|第\s*[0-9一二三四五六七八九十两]+\s*张/g, '')
    .replace(/^(?:请|给|帮我|在|为|把|从|的|左侧|右侧|左边|右边|插入|插|增加|添加|配图|加|放|配|一张|更换|替换|换成|图片|用|联网|图库|搜索|\s)+/, '')
    .replace(/的?(?:图片|照片|插画|配图|图)[。！!]*$/, '').trim()
  return {
    op, query, index: pages.length ? ordinal(pages[0][1]) - 1 : null,
    imageIndex: target ? ordinal(target[1]) - 1 : undefined,
    side: /左侧|左边|左上|左下/.test(text) ? 'left' : /右侧|右边|右上|右下/.test(text) ? 'right' : undefined,
  }
}
