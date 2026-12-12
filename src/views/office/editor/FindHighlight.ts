// 查找高亮扩展：从 storage 读取命中区间，交给 Tiptap 的 addDecorations 渲染。
// why: update: 'manual' 让高亮只在查找结果变化时重建，不干扰正常打字。

import { Decoration, Extension, type Editor } from '@tiptap/core'
import type { FindMatch } from './find'

export interface FindHighlightStorage {
  matches: FindMatch[]
  activeFrom: number
  highlightAll: boolean
}

declare module '@tiptap/core' {
  interface Storage {
    findHighlight: FindHighlightStorage
  }

  interface Commands<ReturnType> {
    findHighlight: {
      /** 更新查找命中并重绘高亮 */
      setFindHighlights: (matches: FindMatch[], activeFrom: number, highlightAll: boolean) => ReturnType
      /** 清空高亮 */
      clearFindHighlights: () => ReturnType
    }
  }
}

function applyStorage(storage: FindHighlightStorage, matches: FindMatch[], activeFrom: number, highlightAll: boolean): void {
  storage.matches = matches
  storage.activeFrom = activeFrom
  storage.highlightAll = highlightAll
}

export const FindHighlight = Extension.create<Record<string, never>, FindHighlightStorage>({
  name: 'findHighlight',

  addStorage() {
    return { matches: [], activeFrom: -1, highlightAll: true }
  },

  addCommands() {
    return {
      setFindHighlights:
        (matches, activeFrom, highlightAll) =>
        ({ editor }) => {
          applyStorage(this.storage, matches, activeFrom, highlightAll)
          ;(editor as Editor).commands.updateDecorations(this.name)
          return true
        },
      clearFindHighlights:
        () =>
        ({ editor }) => {
          applyStorage(this.storage, [], -1, true)
          ;(editor as Editor).commands.updateDecorations(this.name)
          return true
        },
    }
  },

  addDecorations() {
    return {
      update: 'manual',
      create: ({ state }) => {
        const { matches, activeFrom, highlightAll } = this.storage
        if (matches.length === 0) return []
        // 命中太多时只画当前一个，避免几千个 span 卡顿（与 GenOffice HIGHLIGHT_CAP 同思路）
        const limit = matches.length > 2000
        const decorations: Decoration[] = []
        for (const match of matches) {
          if (limit && match.from !== activeFrom) continue
          if (!highlightAll && match.from !== activeFrom) continue
          decorations.push(
            Decoration.Inline(match.from, match.to, {
              class: match.from === activeFrom ? 'find-hit find-hit-active' : 'find-hit',
            }),
          )
        }
        void state
        return decorations
      },
    }
  },
})
