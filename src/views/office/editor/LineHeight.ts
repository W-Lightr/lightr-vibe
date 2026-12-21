// 行距扩展：把 line-height 作为段落 / 标题的节点属性，而不是行内 textStyle mark。
// why: 内置 LineHeight 只会 setMark('textStyle')，选区不完整时行距不生效，
// 也和 Word「整段行距」的心智不符。

import { Extension, type CommandProps } from '@tiptap/core'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    blockLineHeight: {
      /** 设置段落/标题行距，值直接写进 style（如 '1.5'） */
      setLineHeight: (lineHeight: string) => ReturnType
      /** 清除行距 */
      unsetLineHeight: () => ReturnType
    }
  }
}

export interface BlockLineHeightOptions {
  types: string[]
}

export const BlockLineHeight = Extension.create<BlockLineHeightOptions>({
  name: 'blockLineHeight',

  addOptions() {
    return {
      types: ['paragraph', 'heading'],
    }
  },

  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          lineHeight: {
            default: null,
            parseHTML: (element) => element.style.lineHeight || null,
            renderHTML: (attributes) => {
              // 有 Word 原始行距（wordLine）时由 AcademicFormat.wordLayout 统一换算，避免被倍数覆盖
              if (attributes.wordLine) return {}
              const value = attributes.lineHeight as string | null
              if (!value) return {}
              return { style: `line-height: ${value}` }
            },
          },
        },
      },
    ]
  },

  addCommands() {
    const apply = (lineHeight: string | null) => {
      return ({ commands }: CommandProps) =>
        this.options.types.reduce(
          (changed, type) => commands.updateAttributes(type, { lineHeight }) || changed,
          false,
        )
    }

    return {
      setLineHeight: (lineHeight: string) => apply(lineHeight),
      unsetLineHeight: () => apply(null),
    }
  },
})
