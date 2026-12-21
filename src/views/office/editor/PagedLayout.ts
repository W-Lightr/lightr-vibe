// 分页布局（近似）：按页高在块边界插入"页间隔" widget，让正文一页一页显示。
// 不改变文档模型（不插入真实节点），只在视图层加 decoration，撤销/导出都不受影响。
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { EditorView } from '@tiptap/pm/view'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    pagedLayout: {
      updatePageLayout: (options: { pageHeight: number; gap?: number }) => ReturnType
    }
  }
}

interface BreakPoint {
  pos: number
  height: number
}

interface PagedState {
  pageHeight: number
  gap: number
  breaks: BreakPoint[]
  signature: string
}

const pagedKey = new PluginKey<PagedState>('pagedLayout')

function signatureOf(breaks: BreakPoint[]): string {
  return breaks.map((b) => `${b.pos}:${Math.round(b.height)}`).join(',')
}

function computeBreaks(view: EditorView, pageHeight: number, gap: number): BreakPoint[] {
  if (pageHeight <= 0) return []
  const breaks: BreakPoint[] = []
  let used = 0
  view.state.doc.forEach((node, offset) => {
    const dom = view.nodeDOM(offset)
    const element = dom instanceof HTMLElement ? dom : null
    if (node.type.name === 'pageBreak') {
      // 显式分页符：把当前页剩余空间也留白，下一页从页首开始
      breaks.push({ pos: offset + node.nodeSize, height: Math.max(8, pageHeight - used + gap) })
      used = 0
      return
    }
    if (!element) return
    const style = window.getComputedStyle(element)
    const height =
      element.getBoundingClientRect().height +
      (Number.parseFloat(style.marginTop) || 0) +
      (Number.parseFloat(style.marginBottom) || 0)
    if (!Number.isFinite(height) || height <= 0) return
    if (used > 0 && used + height > pageHeight && height <= pageHeight) {
      breaks.push({ pos: offset, height: Math.max(8, pageHeight - used + gap) })
      used = 0
    }
    used = height > pageHeight ? height % pageHeight : used + height
  })
  return breaks
}

export const PagedLayout = Extension.create({
  name: 'pagedLayout',
  addCommands() {
    return {
      updatePageLayout:
        (options) =>
        ({ tr, dispatch }) => {
          if (dispatch) {
            tr.setMeta(pagedKey, {
              type: 'config',
              pageHeight: options.pageHeight,
              gap: options.gap ?? 28,
            })
          }
          return true
        },
    }
  },
  addProseMirrorPlugins() {
    return [
      new Plugin<PagedState>({
        key: pagedKey,
        state: {
          init: () => ({ pageHeight: 900, gap: 28, breaks: [], signature: '' }),
          apply(tr, value) {
            const meta = tr.getMeta(pagedKey) as
              | { type: 'config'; pageHeight: number; gap: number }
              | { type: 'breaks'; breaks: BreakPoint[]; signature: string }
              | undefined
            if (meta?.type === 'config') {
              const changed =
                meta.pageHeight !== value.pageHeight || meta.gap !== value.gap
              return {
                ...value,
                pageHeight: meta.pageHeight,
                gap: meta.gap,
                breaks: changed ? [] : value.breaks,
                signature: changed ? '' : value.signature,
              }
            }
            if (meta?.type === 'breaks') {
              if (meta.signature === value.signature) return value
              return { ...value, breaks: meta.breaks, signature: meta.signature }
            }
            if (tr.docChanged) {
              return { ...value, breaks: [], signature: '' }
            }
            return value
          },
        },
        props: {
          decorations(state) {
            const pluginState = pagedKey.getState(state)
            if (!pluginState?.breaks.length) return null
            const decorations = pluginState.breaks.map((item) =>
              Decoration.widget(
                item.pos,
                () => {
                  const element = document.createElement('div')
                  element.className = 'page-gap'
                  element.style.height = `${Math.round(item.height)}px`
                  return element
                },
                { side: -1, key: `page-gap-${item.pos}-${Math.round(item.height)}` },
              ),
            )
            return DecorationSet.create(state.doc, decorations)
          },
        },
        view(editorView) {
          let frame = 0
          const schedule = (): void => {
            if (frame) return
            frame = requestAnimationFrame(() => {
              frame = 0
              const state = pagedKey.getState(editorView.state)
              if (!state || editorView.composing) return
              const breaks = computeBreaks(editorView, state.pageHeight, state.gap)
              const signature = signatureOf(breaks)
              if (signature === state.signature) return
              const tr = editorView.state.tr.setMeta(pagedKey, {
                type: 'breaks',
                breaks,
                signature,
              })
              tr.setMeta('addToHistory', false)
              editorView.dispatch(tr)
            })
          }
          schedule()
          return {
            update: () => schedule(),
            destroy: () => {
              if (frame) cancelAnimationFrame(frame)
            },
          }
        },
      }),
    ]
  },
})
