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
