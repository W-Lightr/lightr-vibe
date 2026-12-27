// 演示主题：向导选择的风格 → 背景/文字/主色。
// Agent 生成的新页没有背景，前端会按 deckTheme 补齐，保证整份 deck 风格一致。
export interface SlideTheme {
  key: string
  name: string
  background: string
  text: string
  accent: string
  surface: string
  muted: string
  /** AI Style JSON 指定的标题/正文字体（单家族名，渲染时转成字体栈） */
  titleFont?: string
  bodyFont?: string
  /** 关联的 ppt-master 风格规范 id（方法/版式节奏默认；颜色仍由本主题皮肤决定） */
  styleId?: string
}

export const SLIDE_THEMES: SlideTheme[] = [
  {
    key: 'business',
    name: '商务深蓝',
    background: '#0b2545',
    text: '#f8fafc',
    accent: '#f0b429',
    surface: '#13315c',
    muted: '#c9d6e8',
  },
  {
    key: 'tech',
    name: '科技蓝',
    background: '#071a33',
    text: '#e8f2ff',
    accent: '#38bdf8',
    surface: '#0e2a4a',
    muted: '#9fc7e8',
  },
  {
    key: 'minimal',
    name: '极简白',
    background: '#ffffff',
    text: '#1f2328',
    accent: '#185abd',
    surface: '#f3f6fb',
    muted: '#6b7077',
  },
  {
    key: 'warm',
    name: '暖色活力',
    background: '#fff8f0',
    text: '#3a2a1a',
    accent: '#e07a1f',
    surface: '#ffe8d2',
    muted: '#7a5a3a',
  },
  // 以下 8 套对齐 GenOffice Design 标签的内置主题配色
  {
    key: 'office',
    name: '办公蓝',
    background: '#ffffff',
    text: '#000000',
    accent: '#4472c4',
    surface: '#e7e6e6',
    muted: '#6b6b6b',
  },
  {
    key: 'ember',
    name: '焦糖橙',
    background: '#ffffff',
    text: '#2b1b14',
    accent: '#c43e1c',
    surface: '#f7ebe6',
    muted: '#8a6d5c',
  },
  {
    key: 'indigo',
    name: '靛蓝',
    background: '#ffffff',
    text: '#1f2a44',
    accent: '#2e4fa3',
    surface: '#e8ecf6',
    muted: '#6b7a99',
  },
  {
    key: 'forest',
    name: '森林绿',
    background: '#ffffff',
    text: '#1e2b20',
    accent: '#217346',
    surface: '#e9f2eb',
    muted: '#6b8580',
  },
  {
    key: 'cream',
    name: '米色',
    background: '#fbf6ec',
    text: '#3b3226',
    accent: '#c0a062',
    surface: '#f0e7d5',
    muted: '#8a7a63',
  },
  {
    key: 'rose',
    name: '玫瑰',
    background: '#ffffff',
    text: '#3a1f33',
    accent: '#b44582',
    surface: '#f8ecf4',
    muted: '#8c6b81',
  },
  {
    key: 'graphite',
    name: '石墨黑',
    background: '#1e1e1e',
    text: '#f2f2f2',
    accent: '#4fc3f7',
    surface: '#333333',
    muted: '#a0a0a0',
  },
  {
    key: 'midnight',
    name: '午夜蓝',
    background: '#0f1c2e',
    text: '#eaf2ff',
    accent: '#4a9ede',
    surface: '#1e3350',
    muted: '#9fb6d4',
  },
]

export type ThemeDecoration = 'bar-rule' | 'double-bar' | 'hairline' | 'pill' | 'corner' | 'ticks' | 'blocks' | 'dots'

/** 主题的版式与装饰画像：只描述视觉编排倾向，不改变模板名称、顺序与功能。 */
export interface ThemeDesignProfile {
  key: string
  label: string
  /** 封面/章节/结尾等场景的真实模板偏好（均可在 LAYOUT_ASSET_MAP 中溯源） */
  coverImage: string[]
  coverNoImage: string[]
  sectionImage: string[]
  sectionNoImage: string[]
  closingImage: string[]
  closingNoImage: string[]
  quoteImage: string[]
  quoteNoImage: string[]
  /** 正文页编排节奏：有图、无图、长文密集、短句留白、三项并列分别给出优先顺序 */
  contentImage: string[]
  contentNoImage: string[]
  contentDense: string[]
  contentSparse: string[]
  contentShortThree: string[]
  chart: string[]
  table: string[]
  comparison: string[]
  kpi: string[]
  timeline: string[]
  /** 本地 SVG 插画在主题词无法识别题材时的主场景 */
  illustrationFallback: 'wind' | 'chip' | 'city' | 'orbit' | 'leaf' | 'peaks' | 'abstract'
  titleScale: number
  subtitleScale: number
  bodyScale: number
  decoration: ThemeDecoration
}

function profile(key: string, label: string, p: Omit<ThemeDesignProfile, 'key' | 'label'>): ThemeDesignProfile {
  return { key, label, ...p }
}

const SECTION_LIGHT = ['presentation_core:editorial_split', 'presentation_core:picture_caption', 'editorial_bleed:chapter_full']
const SECTION_DARK = ['editorial_bleed:chapter_full', 'editorial_bleed:hero_side_scrim', 'presentation_core:editorial_split']
const CLOSING_LIGHT = ['presentation_core:editorial_split', 'presentation_core:picture_caption', 'editorial_bleed:closing_full']
const CLOSING_DARK = ['editorial_bleed:closing_full', 'editorial_bleed:hero_full', 'presentation_core:editorial_split']
const QUOTE_IMAGE = ['editorial_bleed:quote_over_image', 'presentation_core:picture_caption']
const QUOTE_NO_IMAGE = ['presentation_core:hero_statement', 'presentation_core:section_header']
const SECTION_NO_IMAGE = ['presentation_core:section_header', 'presentation_core:title_slide']
const CLOSING_NO_IMAGE = ['presentation_core:hero_statement', 'presentation_core:title_slide']
const CHART_DEFAULT = ['presentation_core:chart_insight', 'presentation_core:data_story']
const CHART_STORY = ['presentation_core:data_story', 'presentation_core:chart_insight']
const TABLE_DEFAULT = ['presentation_core:table_summary', 'presentation_core:data_story']
const TABLE_STORY = ['presentation_core:data_story', 'presentation_core:table_summary']
const TIMELINE = ['presentation_core:process_timeline']

export const THEME_DESIGN_PROFILES: Record<string, ThemeDesignProfile> = {
  business: profile('business', '商务深蓝', {
    coverImage: ['editorial_bleed:split_bleed', 'editorial_bleed:hero_side_scrim', 'presentation_core:editorial_split'],
    coverNoImage: ['presentation_core:title_slide', 'presentation_core:hero_statement', 'presentation_core:title_content'],
    sectionImage: SECTION_DARK, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_DARK, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['presentation_core:picture_caption', 'presentation_core:editorial_split', 'editorial_bleed:split_bleed_reverse', 'presentation_core:title_picture'],
    contentNoImage: ['presentation_core:title_content', 'presentation_core:content_caption', 'presentation_core:two_content'],
    contentDense: ['presentation_core:title_content', 'presentation_core:content_caption'],
    contentSparse: ['presentation_core:title_content', 'presentation_core:hero_statement'],
    contentShortThree: ['presentation_core:title_content', 'presentation_core:three_card'],
    chart: CHART_DEFAULT, table: TABLE_DEFAULT,
    comparison: ['presentation_core:comparison', 'presentation_core:two_content'],
    kpi: ['presentation_core:kpi_dashboard', 'presentation_core:three_card'],
    timeline: TIMELINE,
    illustrationFallback: 'city', titleScale: 0.96, subtitleScale: 0.98, bodyScale: 0.98, decoration: 'bar-rule',
  }),
  tech: profile('tech', '科技蓝', {
    coverImage: ['editorial_bleed:hero_full', 'editorial_bleed:hero_side_scrim', 'presentation_core:title_picture'],
    coverNoImage: ['presentation_core:hero_statement', 'presentation_core:title_slide', 'presentation_core:title_content'],
    sectionImage: SECTION_DARK, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_DARK, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['editorial_bleed:hero_side_scrim', 'presentation_core:editorial_split', 'presentation_core:title_picture', 'presentation_core:picture_caption'],
    contentNoImage: ['presentation_core:two_content', 'presentation_core:content_caption', 'presentation_core:title_content'],
    contentDense: ['presentation_core:two_content', 'presentation_core:title_content'],
    contentSparse: ['presentation_core:two_content', 'presentation_core:hero_statement'],
    contentShortThree: ['presentation_core:two_content', 'presentation_core:title_content'],
    chart: CHART_STORY, table: TABLE_STORY,
    comparison: ['presentation_core:two_content', 'presentation_core:comparison'],
    kpi: ['presentation_core:kpi_dashboard', 'presentation_core:three_card'],
    timeline: TIMELINE,
    illustrationFallback: 'chip', titleScale: 1.03, subtitleScale: 1.0, bodyScale: 1.0, decoration: 'double-bar',
  }),
  minimal: profile('minimal', '极简白', {
    coverImage: ['presentation_core:picture_caption', 'presentation_core:editorial_split', 'presentation_core:title_picture'],
    coverNoImage: ['presentation_core:title_content', 'presentation_core:title_slide', 'presentation_core:hero_statement'],
    sectionImage: ['presentation_core:editorial_split', 'presentation_core:picture_caption'],
    sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_LIGHT, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['presentation_core:picture_caption', 'presentation_core:editorial_split', 'presentation_core:title_picture'],
    contentNoImage: ['presentation_core:content_caption', 'presentation_core:hero_statement', 'presentation_core:title_content'],
    contentDense: ['presentation_core:title_content', 'presentation_core:content_caption'],
    contentSparse: ['presentation_core:hero_statement', 'presentation_core:content_caption'],
    contentShortThree: ['presentation_core:content_caption', 'presentation_core:three_card'],
    chart: CHART_DEFAULT, table: TABLE_DEFAULT,
    comparison: ['presentation_core:comparison', 'presentation_core:two_content'],
    kpi: ['presentation_core:kpi_dashboard', 'presentation_core:three_card'],
    timeline: TIMELINE,
    illustrationFallback: 'peaks', titleScale: 1.06, subtitleScale: 1.04, bodyScale: 1.03, decoration: 'hairline',
  }),
  warm: profile('warm', '暖色活力', {
    coverImage: ['presentation_core:editorial_split', 'presentation_core:picture_caption', 'presentation_core:title_picture'],
    coverNoImage: ['presentation_core:section_header', 'presentation_core:hero_statement', 'presentation_core:title_slide'],
    sectionImage: SECTION_LIGHT, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_LIGHT, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['presentation_core:title_picture', 'presentation_core:editorial_split', 'presentation_core:picture_caption'],
    contentNoImage: ['presentation_core:three_card', 'presentation_core:title_content', 'presentation_core:content_caption'],
    contentDense: ['presentation_core:content_caption', 'presentation_core:title_content'],
    contentSparse: ['presentation_core:content_caption', 'presentation_core:hero_statement'],
    contentShortThree: ['presentation_core:three_card', 'presentation_core:content_caption'],
    chart: CHART_STORY, table: TABLE_STORY,
    comparison: ['presentation_core:two_content', 'presentation_core:comparison'],
    kpi: ['presentation_core:three_card', 'presentation_core:kpi_dashboard'],
    timeline: TIMELINE,
    illustrationFallback: 'leaf', titleScale: 1.05, subtitleScale: 1.03, bodyScale: 1.03, decoration: 'pill',
  }),
  office: profile('office', '办公蓝', {
    coverImage: ['presentation_core:title_picture', 'presentation_core:picture_caption', 'presentation_core:editorial_split'],
    coverNoImage: ['presentation_core:title_content', 'presentation_core:title_slide', 'presentation_core:hero_statement'],
    sectionImage: SECTION_LIGHT, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_LIGHT, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['presentation_core:title_picture', 'presentation_core:editorial_split', 'presentation_core:picture_caption'],
    contentNoImage: ['presentation_core:two_content', 'presentation_core:title_content', 'presentation_core:content_caption'],
    contentDense: ['presentation_core:title_content', 'presentation_core:content_caption'],
    contentSparse: ['presentation_core:hero_statement', 'presentation_core:title_content'],
    contentShortThree: ['presentation_core:three_card', 'presentation_core:title_content'],
    chart: CHART_DEFAULT, table: TABLE_DEFAULT,
    comparison: ['presentation_core:comparison', 'presentation_core:two_content'],
    kpi: ['presentation_core:kpi_dashboard', 'presentation_core:three_card'],
    timeline: TIMELINE,
    illustrationFallback: 'city', titleScale: 1.0, subtitleScale: 0.98, bodyScale: 0.98, decoration: 'corner',
  }),
  ember: profile('ember', '焦糖橙', {
    coverImage: ['editorial_bleed:split_bleed_reverse', 'presentation_core:editorial_split', 'presentation_core:picture_caption'],
    coverNoImage: ['presentation_core:hero_statement', 'presentation_core:title_content', 'presentation_core:title_slide'],
    sectionImage: SECTION_LIGHT, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_LIGHT, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['presentation_core:editorial_split', 'presentation_core:picture_caption', 'presentation_core:title_picture'],
    contentNoImage: ['presentation_core:content_caption', 'presentation_core:title_content', 'presentation_core:two_content'],
    contentDense: ['presentation_core:content_caption', 'presentation_core:title_content'],
    contentSparse: ['presentation_core:content_caption', 'presentation_core:hero_statement'],
    contentShortThree: ['presentation_core:three_card', 'presentation_core:content_caption'],
    chart: CHART_STORY, table: TABLE_STORY,
    comparison: ['presentation_core:two_content', 'presentation_core:comparison'],
    kpi: ['presentation_core:three_card', 'presentation_core:kpi_dashboard'],
    timeline: TIMELINE,
    illustrationFallback: 'peaks', titleScale: 1.02, subtitleScale: 1.02, bodyScale: 1.02, decoration: 'ticks',
  }),
  indigo: profile('indigo', '靛蓝', {
    coverImage: ['presentation_core:screenshot_focus', 'presentation_core:picture_caption', 'presentation_core:editorial_split'],
    coverNoImage: ['presentation_core:section_header', 'presentation_core:title_slide', 'presentation_core:hero_statement'],
    sectionImage: SECTION_LIGHT, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_LIGHT, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['presentation_core:screenshot_focus', 'presentation_core:picture_caption', 'presentation_core:editorial_split'],
    contentNoImage: ['presentation_core:content_caption', 'presentation_core:two_content', 'presentation_core:title_content'],
    contentDense: ['presentation_core:content_caption', 'presentation_core:two_content'],
    contentSparse: ['presentation_core:two_content', 'presentation_core:content_caption'],
    contentShortThree: ['presentation_core:content_caption', 'presentation_core:three_card'],
    chart: CHART_DEFAULT, table: TABLE_DEFAULT,
    comparison: ['presentation_core:comparison', 'presentation_core:two_content'],
    kpi: ['presentation_core:kpi_dashboard', 'presentation_core:three_card'],
    timeline: TIMELINE,
    illustrationFallback: 'orbit', titleScale: 0.97, subtitleScale: 0.98, bodyScale: 0.98, decoration: 'dots',
  }),
  forest: profile('forest', '森林绿', {
    coverImage: ['presentation_core:editorial_split', 'presentation_core:picture_caption', 'presentation_core:title_picture'],
    coverNoImage: ['presentation_core:title_slide', 'presentation_core:hero_statement', 'presentation_core:title_content'],
    sectionImage: SECTION_LIGHT, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_LIGHT, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['presentation_core:editorial_split', 'presentation_core:picture_caption', 'presentation_core:title_picture'],
    contentNoImage: ['presentation_core:content_caption', 'presentation_core:title_content', 'presentation_core:two_content'],
    contentDense: ['presentation_core:title_content', 'presentation_core:content_caption'],
    contentSparse: ['presentation_core:content_caption', 'presentation_core:hero_statement'],
    contentShortThree: ['presentation_core:three_card', 'presentation_core:content_caption'],
    chart: CHART_DEFAULT, table: TABLE_DEFAULT,
    comparison: ['presentation_core:comparison', 'presentation_core:two_content'],
    kpi: ['presentation_core:three_card', 'presentation_core:kpi_dashboard'],
    timeline: TIMELINE,
    illustrationFallback: 'leaf', titleScale: 1.04, subtitleScale: 1.02, bodyScale: 1.02, decoration: 'blocks',
  }),
  cream: profile('cream', '米色', {
    coverImage: ['presentation_core:title_picture', 'presentation_core:picture_caption', 'presentation_core:editorial_split'],
    coverNoImage: ['presentation_core:title_slide', 'presentation_core:section_header', 'presentation_core:hero_statement'],
    sectionImage: SECTION_LIGHT, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_LIGHT, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['presentation_core:title_picture', 'presentation_core:picture_caption', 'presentation_core:editorial_split'],
    contentNoImage: ['presentation_core:content_caption', 'presentation_core:hero_statement', 'presentation_core:title_content'],
    contentDense: ['presentation_core:content_caption', 'presentation_core:title_content'],
    contentSparse: ['presentation_core:hero_statement', 'presentation_core:title_content'],
    contentShortThree: ['presentation_core:content_caption', 'presentation_core:three_card'],
    chart: CHART_DEFAULT, table: TABLE_DEFAULT,
    comparison: ['presentation_core:comparison', 'presentation_core:two_content'],
    kpi: ['presentation_core:kpi_dashboard', 'presentation_core:three_card'],
    timeline: TIMELINE,
    illustrationFallback: 'peaks', titleScale: 1.08, subtitleScale: 1.05, bodyScale: 1.05, decoration: 'corner',
  }),
  rose: profile('rose', '玫瑰', {
    coverImage: ['presentation_core:picture_caption', 'presentation_core:editorial_split', 'presentation_core:title_picture'],
    coverNoImage: ['presentation_core:title_content', 'presentation_core:hero_statement', 'presentation_core:title_slide'],
    sectionImage: SECTION_LIGHT, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_LIGHT, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['presentation_core:picture_caption', 'presentation_core:editorial_split', 'presentation_core:title_picture'],
    contentNoImage: ['presentation_core:content_caption', 'presentation_core:two_content', 'presentation_core:title_content'],
    contentDense: ['presentation_core:two_content', 'presentation_core:content_caption'],
    contentSparse: ['presentation_core:content_caption', 'presentation_core:hero_statement'],
    contentShortThree: ['presentation_core:three_card', 'presentation_core:content_caption'],
    chart: CHART_STORY, table: TABLE_STORY,
    comparison: ['presentation_core:two_content', 'presentation_core:comparison'],
    kpi: ['presentation_core:three_card', 'presentation_core:kpi_dashboard'],
    timeline: TIMELINE,
    illustrationFallback: 'wind', titleScale: 1.03, subtitleScale: 1.03, bodyScale: 1.03, decoration: 'dots',
  }),
  graphite: profile('graphite', '石墨黑', {
    coverImage: ['editorial_bleed:hero_side_scrim', 'editorial_bleed:hero_full', 'presentation_core:editorial_split'],
    coverNoImage: ['presentation_core:hero_statement', 'presentation_core:section_header', 'presentation_core:title_slide'],
    sectionImage: SECTION_DARK, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_DARK, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['editorial_bleed:hero_side_scrim', 'presentation_core:editorial_split', 'presentation_core:picture_caption'],
    contentNoImage: ['presentation_core:two_content', 'presentation_core:content_caption', 'presentation_core:title_content'],
    contentDense: ['presentation_core:two_content', 'presentation_core:title_content'],
    contentSparse: ['presentation_core:two_content', 'presentation_core:title_content'],
    contentShortThree: ['presentation_core:two_content', 'presentation_core:three_card'],
    chart: CHART_STORY, table: TABLE_DEFAULT,
    comparison: ['presentation_core:two_content', 'presentation_core:comparison'],
    kpi: ['presentation_core:kpi_dashboard', 'presentation_core:three_card'],
    timeline: TIMELINE,
    illustrationFallback: 'orbit', titleScale: 0.95, subtitleScale: 0.96, bodyScale: 0.96, decoration: 'ticks',
  }),
  midnight: profile('midnight', '午夜蓝', {
    coverImage: ['editorial_bleed:split_bleed', 'editorial_bleed:hero_full', 'presentation_core:title_picture'],
    coverNoImage: ['presentation_core:section_header', 'presentation_core:title_slide', 'presentation_core:hero_statement'],
    sectionImage: SECTION_DARK, sectionNoImage: SECTION_NO_IMAGE,
    closingImage: CLOSING_DARK, closingNoImage: CLOSING_NO_IMAGE,
    quoteImage: QUOTE_IMAGE, quoteNoImage: QUOTE_NO_IMAGE,
    contentImage: ['editorial_bleed:split_bleed_reverse', 'presentation_core:editorial_split', 'presentation_core:title_picture', 'presentation_core:picture_caption'],
    contentNoImage: ['presentation_core:title_content', 'presentation_core:content_caption', 'presentation_core:two_content'],
    contentDense: ['presentation_core:title_content', 'presentation_core:two_content'],
    contentSparse: ['presentation_core:title_content', 'presentation_core:content_caption'],
    contentShortThree: ['presentation_core:three_card', 'presentation_core:title_content'],
    chart: CHART_DEFAULT, table: TABLE_STORY,
    comparison: ['presentation_core:comparison', 'presentation_core:two_content'],
    kpi: ['presentation_core:kpi_dashboard', 'presentation_core:three_card'],
    timeline: TIMELINE,
    illustrationFallback: 'orbit', titleScale: 1.01, subtitleScale: 1.0, bodyScale: 1.0, decoration: 'double-bar',
  }),
}

export function themeDesignProfile(theme?: string | SlideTheme | null): ThemeDesignProfile {
  const key = typeof theme === 'string' ? theme : theme?.key
  return (key && THEME_DESIGN_PROFILES[key]) || THEME_DESIGN_PROFILES.minimal
}

export function findSlideTheme(key: string): SlideTheme {
  return SLIDE_THEMES.find((theme) => theme.key === key) ?? SLIDE_THEMES[0]
}

/** 允许 AI 选择的字体（都是本机/系统常见字体，且有中文字体兜底） */
export const SLIDE_FONT_STACKS: Record<string, string> = {
  Arial: 'Arial, "Noto Sans SC", sans-serif',
  Calibri: 'Calibri, "Noto Sans SC", sans-serif',
  'Segoe UI': '"Segoe UI", "Noto Sans SC", sans-serif',
  'Trebuchet MS': '"Trebuchet MS", "Noto Sans SC", sans-serif',
  Candara: 'Candara, "Noto Sans SC", sans-serif',
  Georgia: 'Georgia, "Songti SC", SimSun, serif',
  'Times New Roman': '"Times New Roman", "Songti SC", SimSun, serif',
  'Microsoft YaHei': '"Microsoft YaHei", "Noto Sans SC", sans-serif',
  SimHei: 'SimHei, "Noto Sans SC", sans-serif',
  SimSun: 'SimSun, "Songti SC", serif',
  KaiTi: 'KaiTi, "Songti SC", serif',
}

export function slideFontStack(family?: string): string {
  return (family && SLIDE_FONT_STACKS[family]) || SLIDE_FONT_STACKS.Arial
}

/** 从字体栈里取单一家族名（pptx 的 fontFace 只接受一个名字） */
export function slideFontFace(stack?: string): string {
  const first = stack?.split(',')[0]?.replace(/["']/g, '').trim()
  return first || 'Arial'
}
