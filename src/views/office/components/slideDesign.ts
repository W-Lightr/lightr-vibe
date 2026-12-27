import type { SlidePage, SlidePageDesignMeta } from '../../../types/office'
import type { DeckDesignState } from '../../../types/slideDesign'
import type { SlideVisualPlan } from '../../../types/slideDesign'
import { createId } from '../../../utils/id.ts'
import { buildDeckFromSpec, type DeckSpec } from './deckTemplates.ts'
import { compileTemplatePageSync, recommendedStyleId } from './pptMaster.ts'
import { findSlideTheme, SLIDE_THEMES, type SlideTheme } from './slideTheme.ts'
import type { MediaOptions } from './slideMedia'
import { defaultMedia, planSlideVisuals } from './slideVisualPlan.ts'
import { qcSlidePages } from './slideQc.ts'
import { illustrationSvg } from './slideIllustration.ts'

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

const STYLE_BY_THEME_KEY: Record<string, string> = {
  business: 'consulting-decision',
  indigo: 'consulting-decision',
  office: 'consulting-decision',
  minimal: 'consulting-decision',
  tech: 'technical-deepdive',
  midnight: 'technical-deepdive',
  graphite: 'technical-deepdive',
  cream: 'academic-research',
  forest: 'academic-research',
  warm: 'product-launch',
  ember: 'product-launch',
  rose: 'creative-pitch',
}

/** 模板阶段支持通过聊天指定已知配色、十六进制主色及字体。 */
export function customTheme(theme: SlideTheme, request: string): SlideTheme {
  const named = SLIDE_THEMES.find((item) => request.includes(item.name))
  const style = styles.find(([pattern]) => pattern.test(request))
  const chosen = named ?? (style ? findSlideTheme(style[1]) : theme)
  const accent = request.match(/#[0-9a-f]{6}\b/i)?.[0]
  const font = /宋体|衬线/.test(request) && !/无衬线/.test(request) ? 'SimSun'
    : /楷体/.test(request) ? 'KaiTi'
    : /黑体|雅黑|无衬线/.test(request) ? 'Microsoft YaHei' : undefined
  const styleMatch = STYLE_SPECS_BY_NAME.find(([re]) => re.test(request))
  const base: SlideTheme = { ...chosen, styleId: styleMatch?.[1] ?? chosen.styleId ?? STYLE_BY_THEME_KEY[chosen.key] }
  if (!font && !accent) return base
  return {
    ...base,
    name: '自定义风格',
    accent: accent ?? base.accent,
    ...(font ? { titleFont: font, bodyFont: font } : {}),
  }
}

const STYLE_SPECS_BY_NAME: [RegExp, string][] = [
  [/咨询|决策|商业分析/, 'consulting-decision'],
  [/学术|研究|论文/, 'academic-research'],
  [/产品发布|新品|上市/, 'product-launch'],
  [/叙事|演讲|主题分享/, 'narrative-keynote'],
  [/技术|架构|深度解析/, 'technical-deepdive'],
  [/创意|品牌|营销/, 'creative-pitch'],
]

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

/** 模板候选直接返回主题皮肤，并附带对应 ppt-master 风格规范 id（版式预览来自真实模板 SVG）。 */
export function templateChoices(spec: DeckSpec, batch: number): SlideTheme[] {
  const recommended = recommendedDesign(spec).key
  return [...SLIDE_THEMES]
    .sort((a, b) => Number(b.key === recommended) - Number(a.key === recommended))
    .slice(batch * 4, batch * 4 + 4)
    .map(theme => ({ ...theme, styleId: theme.styleId ?? STYLE_BY_THEME_KEY[theme.key] ?? recommendedStyleId(spec) }))
}

export interface BuildDesignedOptions {
  /** 逐页视觉方案（续写/插入/重设计由创作控制器显式传入） */
  visualPlans?: SlideVisualPlan[]
  /** 文稿设计规范（持久化在草稿与 Rust 快照 design 字段中） */
  design?: DeckDesignState | null
  /** 素材选项（未显式传 visualPlans 时用于计算默认视觉分布） */
  media?: MediaOptions
  /** 每页确定的 SlidePage.id 与元素 id 前缀（预览/样页/成稿一致与重试幂等的关键） */
  pageIds?: string[]
  chapterStartNumber?: number
}

/**
 * 面向用户展示的系统说明清洗（仅用于系统生成的错误/回退提示，绝不处理用户正文）：
 * 去除 ppt-master 名称、来源文件路径、内部版式标识（如 xxx:yyy）与机器溯源横幅，不删真实图片署名或用户内容。
 */
export function sanitizePublicSlideText(text: string): string {
  if (!text) return text
  return text
    .split('\n')
    .filter(line => !/^\s*模板来源：\s*ppt-master\b/i.test(line) && !/skills[\\/]ppt-master[\\/]/i.test(line) && !/github\.com\/hugohe3\/ppt-master/i.test(line))
    .map(line => line
      .replace(/\b(?:editorial_bleed|presentation_core):[a-z0-9_]+\b/gi, '内置版式')
      .replace(/(?:skills|src[\\/]assets)[\\/]ppt-master[\\/][^\s，。；）)]+/gi, '')
      .replace(/templates\/(?:layouts|styles)\/[^\s，。；）)]+/gi, '')
      .replace(/ppt-master(?:\s+v?\d+\.\d+\.\d+)?(?:\s*\([0-9a-f]{6,40}\))?/gi, '内置版式')
      .replace(/\b55c6df11[0-9a-f]*\b/gi, '')
      .replace(/（\s*）/g, '')
      .replace(/\(\s*\)/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim())
    .filter(Boolean)
    .join('\n')
}

function legacyFallbackPage(spec: DeckSpec, index: number, pageId: string, rawReason: string): SlidePage {
  const reason = sanitizePublicSlideText(rawReason) || '模板渲染异常，已回退到基础可编辑版式（可撤销恢复）'
  const item = spec.pages[index]
  const fallbackSpec: DeckSpec = { ...spec, pages: [item] }
  const page = buildDeckFromSpec(fallbackSpec)[0]
  page.id = pageId
  page.title = item.title
  const fallbackMeta: SlidePageDesignMeta = {
    layoutRef: 'legacy:deckTemplates',
    layoutFamily: 'legacy',
    styleId: spec.styleId ?? spec.theme.styleId ?? 'consulting-decision',
    provenance: {
      source: 'legacy',
      styleId: 'legacy',
      repository: 'local',
      version: 'legacy',
      commit: '',
      shortCommit: '',
      license: 'MIT',
      licensePath: '',
    },
    svgSource: 'legacy',
    fallbacks: [{
      id: `${pageId}-legacy-fallback`,
      kind: 'legacy-template',
      reason,
      x: 0, y: 0, width: 960, height: 540,
      replaceAssetIds: [],
    }],
    visualSummary: reason,
  }
  page.design = fallbackMeta
  page.notes = [page.notes, `版式说明：${reason}`].filter(Boolean).join('\n')
  return page
}

/**
 * 构建可直接预览、样页展示和成稿提交的页面集合。
 * 缩略图预览、样页与成稿全部走同一个 compileTemplatePage(Sync)（真实 ppt-master 模板 SVG → 受限 SVG → 原生对象），
 * 只有模板资源异常缺失时才显式记录 legacy-template 降级并保留可见说明，绝不提交空白页。
 */
export function buildDesignedDeck(spec: DeckSpec, options: BuildDesignedOptions = {}): SlidePage[] {
  const design = options.design ?? null
  const effectiveSpec: DeckSpec = {
    ...spec,
    theme: design?.style.theme ?? spec.theme,
    styleId: spec.styleId ?? design?.style.styleId ?? spec.theme.styleId,
  }
  const visualPlans = options.visualPlans
  return effectiveSpec.pages.map((item, index) => {
    const pageId = options.pageIds?.[index] ?? createId('slide')
    const plan = visualPlans?.[index]
    try {
      const result = compileTemplatePageSync({
        item,
        spec: effectiveSpec,
        pageId,
        idPrefix: pageId,
        theme: effectiveSpec.theme,
        styleId: effectiveSpec.styleId,
        ...(plan ? { plan } : {}),
        layoutRef: plan?.layoutRef,
        chapterNumber: (options.chapterStartNumber ?? 1) + index,
      })
      const qc = qcSlidePages([result.page])
      if (result.recomposedWithoutImage) {
        for (const w of result.warnings) {
          if (!qc.pages[0].notes?.includes(w)) qc.pages[0].notes = [qc.pages[0].notes, w].filter(Boolean).join('\n')
        }
      }
      return qc.pages[0]
    } catch {
      // 面向用户的回退说明不写内部引擎名、异常中的资源路径或内部版式 ID。
      return legacyFallbackPage(effectiveSpec, index, pageId, '模板渲染异常，已回退到基础可编辑版式（可撤销恢复）')
    }
  })
}

/** 根据文稿已有主题与素材偏好推断后续创作可复用的视觉方案（供续写/插页复用）。 */
export function defaultPlansForSpec(spec: DeckSpec, media?: MediaOptions, constraints?: DeckDesignState['constraints']): SlideVisualPlan[] {
  return planSlideVisuals(spec, media ?? defaultMedia(), { constraints })
}

/**
 * 模板卡片与预览共用的封面真实编译：只用本地 SVG 插画，绝不发起联网/图库/生图请求。
 * 仍走与样页、成稿完全相同的 planSlideVisuals → buildDesignedDeck 规则，确保有图/无图构图一致。
 */
export function buildThemeCoverPreview(
  spec: DeckSpec,
  theme: SlideTheme,
  media?: MediaOptions,
  constraints?: DeckDesignState['constraints'],
): SlidePage {
  const source = spec.pages[0]
  if (!source) throw new Error('缺少封面大纲')
  const item: DeckSpec['pages'][number] = { ...source }
  const previewSpec: DeckSpec = {
    ...spec,
    theme: { ...theme },
    styleId: theme.styleId ?? spec.styleId,
    pages: [item],
  }
  const localSvg = Boolean(media?.svg) && !media?.noImage
  const localMedia: MediaOptions = media
    ? {
        ...media,
        svg: localSvg,
        gallery: false,
        web: false,
        generate: false,
        noImage: !localSvg,
      }
    : { ...defaultMedia(), svg: false, gallery: false, web: false, generate: false, noImage: true }
  const plans = planSlideVisuals(previewSpec, localMedia, { ...(constraints ? { constraints } : {}) })
  const plan = plans[0]
  if (plan?.needsImage && localSvg) {
    item.imageSrc = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(illustrationSvg(previewSpec, 0))
  } else if (!plan?.needsImage) {
    delete item.imageSrc
    delete item.imageCredit
  }
  return buildDesignedDeck(previewSpec, { visualPlans: plans })[0]
}
