import { Extension } from '@tiptap/core'
import { academicStyle } from '../../../utils/academicStyle'

let measureContext: CanvasRenderingContext2D | null | undefined
const naturalHeightCache = new Map<string, number>()

/** 字体自然行高（px）：优先 canvas 真实字体度量，失败退回 1.2em。 */
function naturalLineHeightPx(family: string, sizePt: number): number {
  const key = `${family}|${sizePt}`
  const cached = naturalHeightCache.get(key)
  if (cached) return cached
  let height = sizePt * (96 / 72) * 1.2
  try {
    if (measureContext === undefined) {
      measureContext = document.createElement('canvas').getContext('2d')
    }
    if (measureContext) {
      measureContext.font = `${sizePt}pt ${family || 'SimSun'}`
      const metrics = measureContext.measureText('国Ag')
      const ascent = metrics.fontBoundingBoxAscent
      const descent = metrics.fontBoundingBoxDescent
      if (Number.isFinite(ascent) && Number.isFinite(descent) && ascent + descent > 0) {
        height = ascent + descent
      }
    }
  } catch {
    // 非浏览器环境：使用估算值
  }
  naturalHeightCache.set(key, height)
  return height
}

/** 1 twip = 1/20 pt；pt → px 按 96dpi。 */
function twipsToPxString(twips: number): string {
  return `${((twips / 20) * (96 / 72)).toFixed(2)}px`
}

/** 按 Word 的 spacing（line/lineRule、before/after）生成 CSS，让行距/段距接近 Word。 */
function wordLayoutStyles(attrs: Record<string, unknown>): string[] {
  const styles: string[] = []
  const familyRaw =
    typeof attrs.fontFamily === 'string' && attrs.fontFamily
      ? attrs.fontFamily.split(',')[0].replace(/["']/g, '').trim()
      : 'SimSun'
  const sizePt = Number.parseFloat(String(attrs.fontSize ?? '')) || 12
  const line = Number(attrs.wordLine)
  const rule = typeof attrs.wordLineRule === 'string' ? attrs.wordLineRule : 'auto'
  if (Number.isFinite(line) && line > 0) {
    if (rule === 'exact') {
      styles.push(`line-height: ${((line / 20) * (96 / 72)).toFixed(2)}px`)
    } else if (rule === 'atLeast') {
      const minPx = (line / 20) * (96 / 72)
      styles.push(`line-height: ${Math.max(minPx, naturalLineHeightPx(familyRaw, sizePt)).toFixed(2)}px`)
    } else {
      const multiple = line / 240
      const pitch = Number(attrs.gridPitch) / 15
      const height = naturalLineHeightPx(familyRaw, sizePt) * multiple
      // Word's line grid rounds automatic spacing up to a whole number of grid lines.
      const snapped = pitch > 0 ? Math.ceil(height / pitch) * pitch : height
      styles.push(`line-height: ${snapped.toFixed(2)}px`)
    }
  }
  const before = Number(attrs.spaceBefore)
  const after = Number(attrs.spaceAfter)
  if (Number.isFinite(before) && before >= 0) styles.push(`margin-top: ${twipsToPxString(before)}`)
  if (Number.isFinite(after) && after >= 0) styles.push(`margin-bottom: ${twipsToPxString(after)}`)
  const firstLineChars = Number(attrs.firstLineChars)
  const firstLineTwips = Number(attrs.firstLineTwips)
  if (Number.isFinite(firstLineChars) && firstLineChars > 0) {
    styles.push(`text-indent: ${firstLineChars / 100}em`)
  } else if (Number.isFinite(firstLineTwips) && firstLineTwips > 0) {
    styles.push(`text-indent: ${twipsToPxString(firstLineTwips)}`)
  }
  return styles
}

/** 任意 CSS 颜色（#rgb/#rrggbb/rgb()/rgba()）→ #RRGGBB；识别失败返回 null。 */
function normalizeHexColor(value: string): string | null {
  const text = value.trim()
  if (!text) return null
  const hex = text.replace(/^#/, '')
  if (/^[0-9a-fA-F]{6}$/.test(hex)) return `#${hex.toUpperCase()}`
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    return `#${hex
      .split('')
      .map((ch) => ch + ch)
      .join('')
      .toUpperCase()}`
  }
  const rgb = text.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
  if (rgb) {
    const toHex = (part: string) => Number.parseInt(part, 10).toString(16).padStart(2, '0')
    return `#${toHex(rgb[1])}${toHex(rgb[2])}${toHex(rgb[3])}`.toUpperCase()
  }
  return null
}

/** AI 段落的默认样式只写在块上；块级显式字体（fontFamily/fontSize）与行内 mark 都优先。 */
export const AcademicFormat = Extension.create({
  name: 'academicFormat',
  addGlobalAttributes() {
    return [
      ...['paragraph', 'heading'].map(type => ({
        types: [type],
        attributes: {
          /** 块级显式字体（CSS font-family 栈）；设置后压过学术预设 */
          fontFamily: {
            default: null,
            parseHTML: (element: HTMLElement) => element.dataset.fontFamily ?? null,
            renderHTML: (attrs: Record<string, unknown>) =>
              typeof attrs.fontFamily === 'string' && attrs.fontFamily
                ? { 'data-font-family': attrs.fontFamily }
                : {},
          },
          /** 块级显式字号（如 "14pt"） */
          fontSize: {
            default: null,
            parseHTML: (element: HTMLElement) => element.dataset.fontSize ?? null,
            renderHTML: (attrs: Record<string, unknown>) =>
              typeof attrs.fontSize === 'string' && attrs.fontSize
                ? { 'data-font-size': attrs.fontSize }
                : {},
          },
          /** OOXML 顶层块下标（docx 的 body 顺序），保存/补丁时用来定位 */
          ooxmlBlockIndex: {
            default: null,
            parseHTML: (element: HTMLElement) =>
              element.dataset.ooxmlBlockIndex
                ? Number.parseInt(element.dataset.ooxmlBlockIndex, 10)
                : null,
            renderHTML: (attrs: Record<string, unknown>) =>
              Number.isFinite(attrs.ooxmlBlockIndex)
                ? { 'data-ooxml-block-index': String(attrs.ooxmlBlockIndex) }
                : {},
          },
          /** docx 段落样式 id（Heading2 / Normal …），用于“改全部同类标题” */
          styleId: {
            default: null,
            parseHTML: (element: HTMLElement) => element.dataset.styleId ?? null,
            renderHTML: (attrs: Record<string, unknown>) =>
              typeof attrs.styleId === 'string' && attrs.styleId
                ? { 'data-style-id': attrs.styleId }
                : {},
          },
          academicRole: {
            default: null,
            keepOnSplit: type === 'paragraph',
            parseHTML: (element: HTMLElement) => element.dataset.academicRole ?? null,
            renderHTML: (attrs: Record<string, unknown>) => {              const preset = academicStyle(attrs.academicRole)
              const explicitFamily =
                typeof attrs.fontFamily === 'string' && attrs.fontFamily ? attrs.fontFamily : ''
              const explicitSize =
                typeof attrs.fontSize === 'string' && attrs.fontSize ? attrs.fontSize : ''
              if (!preset && !explicitFamily && !explicitSize) return {}
              const family = preset
                ? preset.font === 'SimSun'
                  ? '"Times New Roman", SimSun, "Songti SC", serif'
                  : 'SimHei, "Heiti SC", sans-serif'
                : ''
              const style = [
                explicitFamily || family ? `font-family: ${explicitFamily || family}` : '',
                explicitSize || preset ? `font-size: ${explicitSize || `${preset?.size ?? 12}pt`}` : '',
                preset ? 'margin: 0' : '',
                preset ? `padding-block: ${preset.before}pt ${preset.after}pt` : '',
                preset && !attrs.lineHeight ? `line-height: ${preset.line}` : '',
              ]
                .filter(Boolean)
                .join('; ')
              return {
                ...(attrs.academicRole ? { 'data-academic-role': attrs.academicRole } : {}),
                ...(style ? { style } : {}),
              }
            },
          },
          /** 以下为 Word 分页/行距原始信息（导入时从 pPr 读取），用于贴近 Word 分页 */
          wordLine: {
            default: null,
            renderHTML: () => ({}),
          },
          wordLineRule: {
            default: null,
            renderHTML: () => ({}),
          },
          spaceBefore: {
            default: null,
            renderHTML: () => ({}),
          },
          spaceAfter: {
            default: null,
            renderHTML: () => ({}),
          },
          keepNext: {
            default: null,
            renderHTML: () => ({}),
          },
          pageBreakBefore: {
            default: null,
            keepOnSplit: false,
            renderHTML: () => ({}),
          },
          dotLeader: {
            default: false,
            renderHTML: () => ({}),
          },
          gridPitch: { default: null, renderHTML: () => ({}) },
          tabIndent: {
            default: null,
            renderHTML: (attrs: Record<string, unknown>) => typeof attrs.tabIndent === 'number'
              ? { style: `padding-left: calc(2em + ${twipsToPxString(attrs.tabIndent)})` } : {},
          },
          numberLabel: {
            default: null,
            keepOnSplit: false,
            renderHTML: (attrs: Record<string, unknown>) => attrs.numberLabel ? { 'data-number-label': attrs.numberLabel } : {},
          },
          widowControl: {
            default: null,
            renderHTML: () => ({}),
          },
          firstLineChars: {
            default: null,
            renderHTML: () => ({}),
          },
          firstLineTwips: {
            default: null,
            renderHTML: () => ({}),
          },
          /** 按 Word 行距/段距生成 CSS（放在 academicRole 之后，覆盖预设） */
          wordLayout: {
            default: null,
            renderHTML: (attrs: Record<string, unknown>) => {
              const styles = wordLayoutStyles(attrs)
              if (!styles.length) return {}
              return { style: styles.join('; ') }
            },
          },
        },
      })),
      {
        types: ['paragraph'],
        attributes: {
          firstLineIndent: {
            default: null,
            parseHTML: element => {
              const indent = (element as HTMLElement).style.textIndent
              return /^\d+(?:\.\d+)?em$/.test(indent) ? Number.parseFloat(indent) : null
            },
            renderHTML: attrs => Number.isFinite(attrs.firstLineIndent)
              ? { style: `text-indent: ${attrs.firstLineIndent}em` }
              : {},
          },
        },
      },
      {
        // 表格单元格底纹（斑马纹/强调色）：Tiptap 原生只有 colspan/rowspan/colwidth/align。
        types: ['tableCell', 'tableHeader'],
        attributes: {
          cellVertical: {
            default: null,
            renderHTML: attrs => attrs.cellVertical ? { 'data-cell-vertical': attrs.cellVertical } : {},
          },
          background: {
            default: null,
            parseHTML: (element: HTMLElement) => {
              const value = element.dataset.background ?? element.style.backgroundColor ?? ''
              return normalizeHexColor(value)
            },
            renderHTML: (attrs: Record<string, unknown>) =>
              typeof attrs.background === 'string' && attrs.background
                ? { style: `background-color: ${attrs.background}`, 'data-background': attrs.background }
                : {},
          },
        },
      },
      {
        // 图片对齐（左/中/右）：图片是块级 inline=false 节点，用 margin 控制。
        types: ['image'],
        attributes: {
          align: {
            default: null,
            parseHTML: (element: HTMLElement) => element.dataset.align ?? null,
            renderHTML: (attrs: Record<string, unknown>) => {
              const align = attrs.align
              if (align === 'center') {
                return { 'data-align': 'center', style: 'display: block; margin-left: auto; margin-right: auto' }
              }
              if (align === 'right') {
                return { 'data-align': 'right', style: 'display: block; margin-left: auto; margin-right: 0' }
              }
              if (align === 'left') {
                return { 'data-align': 'left', style: 'display: block; margin-left: 0; margin-right: auto' }
              }
              return {}
            },
          },
          /** 环绕：left/right = 浮动，文字绕图（近似 Word 的“四周型”） */
          wrap: {
            default: null,
            parseHTML: (element: HTMLElement) => element.dataset.wrap ?? null,
            renderHTML: (attrs: Record<string, unknown>) => {
              const wrap = attrs.wrap
              if (wrap === 'left') {
                return { 'data-wrap': 'left', style: 'float: left; margin: 0 12px 8px 0' }
              }
              if (wrap === 'right') {
                return { 'data-wrap': 'right', style: 'float: right; margin: 0 0 8px 12px' }
              }
              return {}
            },
          },
        },
      },
      {
        // 表格也要锚到 docx 的 body 块下标，并记住导入时的单元格文本基线：
        // 补丁导出靠它判断“改过哪些单元格”，从而只写 `<w:tc>` 里的文字。
        types: ['table'],
        attributes: {
          ooxmlBlockIndex: {
            default: null,
            renderHTML: () => ({}),
          },
          ooxmlRows: {
            default: null,
            renderHTML: () => ({}),
          },
          ooxmlCols: {
            default: null,
            renderHTML: () => ({}),
          },
          ooxmlCells: {
            default: null,
            renderHTML: () => ({}),
          },
        },
      },
    ]
  },
})
