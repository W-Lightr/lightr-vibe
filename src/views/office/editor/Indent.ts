// 段落缩进扩展：给 paragraph / heading 增加 indent 属性（0-8 级，每级 2em）。
// why: Tiptap 没有内置段落缩进；列表缩进走 sinkListItem，这里只补普通段落与标题。

import { Extension, type CommandProps } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    indent: {
      /** 增加一级缩进 */
      indent: () => ReturnType
      /** 减少一级缩进 */
      outdent: () => ReturnType
    }
  }
}

export interface IndentOptions {
  types: string[]
  maxLevel: number
}

interface IndentUpdate {
  pos: number
  node: ProseMirrorNode
  next: number
}

export const Indent = Extension.create<IndentOptions>({
  name: 'indent',

  addOptions() {
    return {
      types: ['paragraph', 'heading'],
      maxLevel: 8,
    }
  },

  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          indent: {
            default: 0,
            parseHTML: (element) => {
              const value = Number(element.getAttribute('data-indent') ?? 0)
              return Number.isFinite(value) ? Math.max(0, value) : 0
            },
            renderHTML: (attributes) => {
              const level = Number(attributes.indent ?? 0)
              if (!level) return {}
              return {
                'data-indent': String(level),
                style: `margin-left: ${level * 2}em`,
              }
            },
          },
        },
      },
    ]
  },

  addCommands() {
    const shift = (delta: number) => {
      return ({ state, tr, dispatch }: CommandProps) => {
        const { from, to, $from } = state.selection
        const updates: IndentUpdate[] = []
        const max = this.options.maxLevel

        const collect = (node: ProseMirrorNode, pos: number): void => {
          if (!this.options.types.includes(node.type.name)) return
          const current = Number(node.attrs.indent ?? 0)
          const next = Math.max(0, Math.min(max, current + delta))
          if (next !== current) updates.push({ pos, node, next })
        }

        if (from === to) {
          // 光标态：只处理光标所在的文本块
          collect($from.parent, $from.before($from.depth))
        } else {
          state.doc.nodesBetween(from, to, (node, pos) => {
            collect(node, pos)
          })
        }

        if (updates.length === 0) return false
        if (dispatch) {
          for (const { pos, node, next } of updates) {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: next })
          }
        }
        return true
      }
    }

    return {
      indent: () => shift(1),
      outdent: () => shift(-1),
    }
  },
})
