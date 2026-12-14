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
]

export function findSlideTheme(key: string): SlideTheme {
  return SLIDE_THEMES.find((theme) => theme.key === key) ?? SLIDE_THEMES[0]
}
