import { Extension } from '@tiptap/core'
import { academicStyle } from '../../../utils/academicStyle'

/** AI 段落的默认样式只写在块上，行内手动设置的字体、字号仍优先。 */
export const AcademicFormat = Extension.create({
  name: 'academicFormat',
  addGlobalAttributes() {
    return [
      ...['paragraph', 'heading'].map(type => ({
        types: [type],
        attributes: {
          academicRole: {
            default: null,
            keepOnSplit: type === 'paragraph',
            parseHTML: (element: HTMLElement) => element.dataset.academicRole ?? null,
            renderHTML: (attrs: Record<string, unknown>) => {
              const preset = academicStyle(attrs.academicRole)
              if (!preset) return {}
              const family = preset.font === 'SimSun'
                ? '"Times New Roman", SimSun, "Songti SC", serif'
                : 'SimHei, "Heiti SC", sans-serif'
              return {
                'data-academic-role': attrs.academicRole,
                // 使用 padding 避免相邻块的 margin 折叠导致段间距丢失。
                style: [
                  `font-family: ${family}`,
                  `font-size: ${preset.size}pt`,
                  'margin: 0',
                  `padding-block: ${preset.before}pt ${preset.after}pt`,
                  ...(!attrs.lineHeight ? [`line-height: ${preset.line}`] : []),
                ].join('; '),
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
              const indent = element.style.textIndent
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
