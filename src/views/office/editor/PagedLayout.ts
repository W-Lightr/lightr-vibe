// 分页布局：只按"分页符"分页（显式分页符节点 + 段前分页），不做自动行级分页。
// 在分页符之后插入一个页间隔 decoration，让后续内容从下一张纸的顶部开始。
// 不改变文档模型（不插入真实节点），撤销/导出都不受影响。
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
  // 测量时页间隔被隐藏（调用方负责），拿到的是纯正文流位置。
  const origin = view.dom.getBoundingClientRect().top
  const breaks: BreakPoint[] = []
  let pageStart = 0
  let pendingBreak = false
  view.state.doc.forEach((node, offset) => {
    if (node.type.name === 'pageBreak') {
      pendingBreak = true
      return
    }
    const dom = view.nodeDOM(offset)
    const element = dom instanceof HTMLElement ? dom : null
    if (!element) return
    const attrs = (node.attrs ?? {}) as Record<string, unknown>
    const pageBreakBefore = attrs.pageBreakBefore === true
    if (!pendingBreak && !pageBreakBefore) return
    const rect = element.getBoundingClientRect()
    const top = rect.top - origin
    // 补足当前页剩余空间 + 页间间隔，让该块从下一张纸的正文区顶部开始；
    // 内容已超出当前页时只留页间间隔，避免出现负高度。
    const remaining = pageStart + pageHeight - top
    breaks.push({ pos: offset, height: Math.max(gap, remaining + gap) })
    pageStart = top
    pendingBreak = false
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
              editorView.dom.classList.add('paged-measuring')
              const breaks = computeBreaks(editorView, state.pageHeight, state.gap)
              editorView.dom.classList.remove('paged-measuring')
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
