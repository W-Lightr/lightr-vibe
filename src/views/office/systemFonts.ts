// 系统字体目录：桌面端由 Rust GDI 枚举（无授权弹窗），浏览器 dev 用 canvas
// 探测常见系统字体；两条路都不依赖网络。

import { listHostFonts } from '../../services/systemFontsService'

/** 常用字体 + CSS 栈：作为兜底，也是 Ribbon 首次渲染的列表 */
export const FONT_STACKS: Record<string, string> = {
  Calibri: 'Calibri, "Segoe UI", sans-serif',
  Arial: 'Arial, "Helvetica Neue", sans-serif',
  'Times New Roman': '"Times New Roman", Times, serif',
  微软雅黑: '"Microsoft YaHei", "PingFang SC", sans-serif',
  宋体: 'SimSun, "Songti SC", serif',
  黑体: 'SimHei, "Heiti SC", sans-serif',
  仿宋: 'FangSong, "FangSong_GB2312", serif',
  楷体: 'KaiTi, "Kaiti SC", serif',
}

/** canvas 探测候选：Windows / macOS 常见中英文字体 */
const CANDIDATE_FAMILIES = [
  'Arial',
  'Arial Black',
  'Arial Narrow',
  'Aptos',
  'Aptos Display',
  'Aptos Mono',
  'Avenir',
  'Avenir Next',
  'Bahnschrift',
  'Baskerville',
  'Book Antiqua',
  'Bookman Old Style',
  'Calibri',
  'Calibri Light',
  'Cambria',
  'Candara',
  'Cascadia Code',
  'Cascadia Mono',
  'Century',
  'Century Gothic',
  'Comic Sans MS',
  'Consolas',
  'Constantia',
  'Corbel',
  'Courier New',
  'Didot',
  'Franklin Gothic Medium',
  'Fira Code',
  'Futura',
  'Garamond',
  'Georgia',
  'Gill Sans MT',
  'Helvetica',
  'Helvetica Neue',
  'Impact',
  'Inter',
  'JetBrains Mono',
  'Lato',
  'Lucida Console',
  'Lucida Sans Unicode',
  'Menlo',
  'Monaco',
  'Montserrat',
  'Noto Sans',
  'Noto Serif',
  'Open Sans',
  'Optima',
  'Palatino Linotype',
  'Perpetua',
  'Poppins',
  'Roboto',
  'Roboto Mono',
  'Rockwell',
  'Segoe Print',
  'Segoe Script',
  'Segoe UI',
  'SF Pro',
  'SF Pro Text',
  'Source Code Pro',
  'Tahoma',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana',
  'Webdings',
  'Wingdings',
  // 中文（Windows）
  '微软雅黑',
  '微软雅黑 Light',
  'Microsoft YaHei',
  'Microsoft YaHei UI',
  '宋体',
  'SimSun',
  '新宋体',
  'NSimSun',
  '黑体',
  'SimHei',
  '仿宋',
  'FangSong',
  '楷体',
  'KaiTi',
  '等线',
  '等线 Light',
  'DengXian',
  '幼圆',
  'YouYuan',
  '隶书',
  'LiSu',
  '华文细黑',
  'STXihei',
  '华文黑体',
  'STHeiti',
  '华文楷体',
  'STKaiti',
  '华文宋体',
  'STSong',
  '华文仿宋',
  'STFangsong',
  '华文琥珀',
  'STHupo',
  '华文彩云',
  'STCaiyun',
  '方正舒体',
  'FZShuTi',
  '方正姚体',
  'FZYaoti',
  // 中文（macOS / 常见开源字体）
  'PingFang SC',
  'Hiragino Sans GB',
  'Songti SC',
  'Heiti SC',
  'Kaiti SC',
  'Source Han Sans SC',
  'Source Han Serif SC',
  '思源黑体',
  '思源宋体',
  'Noto Sans SC',
  'Noto Serif SC',
  'LXGW WenKai',
  '霞鹜文楷',
  'HarmonyOS Sans SC',
  'MiSans',
  'OPPO Sans',
  'Alibaba PuHuiTi',
]

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })

/** 图标 / 表情 / 符号 / 竖排变体：写字时没有意义 */
const EXCLUDED_FAMILY =
  /(icons?|mdl2|emoji|webdings|wingdings|marlett|hololens|bookshelf|reference\s*specialty|symbol)/i

let detectedCache: string[] | null = null
let hostFontsCache: string[] | null = null
let hostFontsPending: Promise<string[]> | null = null

function escapeFamily(family: string): string {
  return family.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** 把任意字体名转成 CSS font-family 栈 */
export function fontStackFor(family: string): string {
  return FONT_STACKS[family] ?? `"${escapeFamily(family)}"`
}

/** 从 CSS font-family 栈反推可展示的字体名（优先映射回内置中文名） */
export function familyFromStack(stack: string | null | undefined): string {
  const first = stack?.split(',')[0]?.replace(/["']/g, '').trim() ?? ''
  if (!first) return ''
  const known = Object.entries(FONT_STACKS).find(([, value]) => {
    const family = value.split(',')[0]?.replace(/["']/g, '').trim()
    return family?.toLowerCase() === first.toLowerCase()
  })
  return known?.[0] ?? first
}

function normalizeFamilies(families: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of families) {
    const family = raw.trim()
    if (!family) continue
    // 文档字体列表不展示图标/符号/竖排变体字体（Word 同样会隐藏）
    if (/^@/.test(family) || EXCLUDED_FAMILY.test(family)) continue
    const key = family.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(family)
  }
  return result
}

/** canvas 度量：候选字体与三种 fallback 的宽度不同即视为已安装 */
export function detectInstalledFontFamilies(): string[] {
  if (detectedCache) return detectedCache
  if (typeof document === 'undefined') return (detectedCache = [])

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return (detectedCache = [])

  const bases = ['monospace', 'serif', 'sans-serif']
  const texts = ['mmmmmmmmmmlli', '汉字测试']
  const measure = (font: string): number[] => {
    ctx.font = font
    return texts.map((text) => ctx.measureText(text).width)
  }
  const baseWidths = bases.map((base) => measure(`72px ${base}`))

  const installed = CANDIDATE_FAMILIES.filter((family) => {
    const quoted = `"${escapeFamily(family)}"`
    return bases.some((base, index) => {
      const widths = measure(`72px ${quoted}, ${base}`)
      return (
        Math.abs(widths[0] - baseWidths[index][0]) > 0.5 ||
        Math.abs(widths[1] - baseWidths[index][1]) > 0.5
      )
    })
  })

  detectedCache = normalizeFamilies(installed)
  return detectedCache
}

/** Rust 命令 system_list_fonts：完整枚举，无权限提示；失败时返回空数组 */
async function queryHostFontFamilies(): Promise<string[]> {
  if (hostFontsCache) return hostFontsCache
  if (hostFontsPending) return hostFontsPending

  hostFontsPending = (async () => {
    hostFontsCache = normalizeFamilies(await listHostFonts())
    hostFontsPending = null
    return hostFontsCache
  })()

  return hostFontsPending
}

/**
 * 返回字体族列表；`includeHostFonts` 为 true 时额外调用 Rust 枚举。
 * 不传时只用 canvas 探测，适合组件首次渲染。
 */
export async function discoverSystemFonts(includeHostFonts = false): Promise<string[]> {
  const detected = detectInstalledFontFamilies()
  const host = includeHostFonts ? await queryHostFontFamilies() : []
  return normalizeFamilies([...Object.keys(FONT_STACKS), ...detected, ...host])
}

/** 按「内置常用 → 其余按中文排序」组织下拉列表 */
export function sortFontFamilies(families: string[]): string[] {
  const curated = Object.keys(FONT_STACKS)
  const seen = new Set(curated.map((name) => name.toLowerCase()))
  const extras: string[] = []
  for (const family of families) {
    const key = family.trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    extras.push(family.trim())
  }
  extras.sort((a, b) => collator.compare(a, b))
  return [...curated, ...extras]
}
