import { Extension } from '@tiptap/core'
import { academicStyle } from '../../../utils/academicStyle'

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
          academicRole: {
            default: null,
            keepOnSplit: type === 'paragraph',
            parseHTML: (element: HTMLElement) => element.dataset.academicRole ?? null,
            renderHTML: (attrs: Record<string, unknown>) => {
              const preset = academicStyle(attrs.academicRole)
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
    ]
  },
})
