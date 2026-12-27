// 文稿级设计状态构建与历史文稿推断（纯函数，Node 可测）。
import type { SlidePage } from '../../../types/office'
import type { DeckDesignState, DeckStyleProfile, SlideDesignConstraints, SlideMediaPrefs } from '../../../types/slideDesign'
import type { DeckSpec } from './deckTemplates.ts'
import { pptMasterProvenance, recommendedStyleId } from './pptMaster.ts'
import { findSlideTheme, type SlideTheme } from './slideTheme.ts'

function mediaPrefsOf(media: Partial<SlideMediaPrefs> | undefined): SlideMediaPrefs {
  return {
    svg: media?.svg ?? true,
    gallery: media?.gallery ?? false,
    web: media?.web ?? false,
    generate: media?.generate ?? false,
    density: media?.density ?? 'medium',
    ...(media?.visionReview ? { visionReview: true } : {}),
    ...(media?.noImage ? { noImage: true } : {}),
  }
}

function styleProfileOf(theme: SlideTheme, styleId: string): DeckStyleProfile {
  return {
    styleId,
    layoutPackIds: ['editorial_bleed', 'presentation_core'],
    theme: { ...theme },
    typography: {
      titleFont: theme.titleFont || 'Microsoft YaHei',
      bodyFont: theme.bodyFont || 'Microsoft YaHei',
    },
    palette: {
      background: theme.background,
      surface: theme.surface,
      text: theme.text,
      muted: theme.muted,
      accent: theme.accent,
      scrim: '#0B1120',
    },
  }
}

/** 为新大纲构建可持久化、可跨续写/插页/重开复用的文稿设计规范。 */
export function buildDeckDesignState(
  spec: Pick<DeckSpec, 'theme' | 'pages' | 'topic' | 'projectType' | 'audience'> & { styleId?: string },
  media?: Partial<SlideMediaPrefs>,
  constraints?: Partial<SlideDesignConstraints>,
  usedCompositions?: string[],
): DeckDesignState {
  const styleId = spec.styleId || spec.theme.styleId || recommendedStyleId(spec)
  return {
    provenance: pptMasterProvenance(styleId),
    style: styleProfileOf(spec.theme, styleId),
    constraints: {
      keepManualEdits: true,
      ...constraints,
      ...(constraints?.noExternalImages ? { noExternalImages: true } : {}),
    },
    media: mediaPrefsOf(media),
    assetPreferences: {
      preferredSources: [
        ...(media?.generate ? ['generate'] : []),
        ...(media?.gallery ? ['gallery'] : []),
        ...(media?.web ? ['web'] : []),
        ...(media?.svg !== false ? ['local-svg'] : []),
      ],
      reusedCredits: [],
    },
    usedCompositions: [...(usedCompositions ?? [])],
    inferred: false,
    updatedAt: Date.now(),
  }
}

function dominantColor(colors: string[]): string | undefined {
  const counts = new Map<string, number>()
  for (const c of colors) {
    if (!/^#[0-9a-f]{6}$/i.test(c)) continue
    const k = c.toUpperCase()
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
}

/**
 * 历史文稿缺少设计规范时，从当前页面（或其自带 page.design 元数据）推断设计状态，允许后续调整。
 */
export function inferDeckDesign(slides: SlidePage[], preferredTheme?: SlideTheme | null, media?: Partial<SlideMediaPrefs>): DeckDesignState {
  const withDesign = slides.find(p => p.design?.provenance?.source === 'ppt-master')
  const backgrounds = slides.map(s => s.background).filter((c): c is string => Boolean(c))
  const bg = dominantColor(backgrounds) ?? preferredTheme?.background ?? '#FFFFFF'
  const themeCandidate = preferredTheme ?? findSlideTheme('minimal')
  const textColor = dominantColor(slides.flatMap(s => s.elements.map(e => e.fill))) ?? themeCandidate.text
  const accentColor = dominantColor(slides.flatMap(s => (s.shapes ?? []).filter(sh => sh.fill !== 'transparent' && sh.width < 200).map(s => s.fill))) ?? themeCandidate.accent

  const inferredTheme: SlideTheme = preferredTheme ?? {
    ...themeCandidate,
    background: bg,
    text: textColor,
    accent: accentColor,
    surface: bg.toUpperCase() === '#FFFFFF' ? '#F4F6F8' : bg,
  }
  const styleId = withDesign?.design?.styleId ?? 'consulting-decision'
  const design: DeckDesignState = {
    provenance: withDesign?.design?.provenance ?? { ...pptMasterProvenance(styleId), source: 'inferred' },
    style: styleProfileOf(inferredTheme, styleId),
    constraints: { keepManualEdits: true },
    media: mediaPrefsOf(media),
    assetPreferences: {
      preferredSources: media?.web ? ['web', 'local-svg'] : ['local-svg'],
      reusedCredits: [...new Set(slides.flatMap(s => (s.images ?? []).map(i => i.credit).filter((c): c is string => Boolean(c))))].slice(0, 12),
    },
    usedCompositions: slides.map(s => s.design?.layoutRef).filter((id): id is string => Boolean(id)),
    inferred: true,
    updatedAt: Date.now(),
  }
  return design
}

/** 将新页面的布局并入已用构图记录，保持文稿级去重上下文最新。 */
export function mergeUsedCompositions(design: DeckDesignState, pages: SlidePage[]): DeckDesignState {
  const next = [...design.usedCompositions]
  for (const p of pages) {
    const ref = p.design?.layoutRef
    if (ref && next[next.length - 1] !== ref) next.push(ref)
  }
  return { ...design, usedCompositions: next.slice(-80), updatedAt: Date.now() }
}
