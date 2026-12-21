// 分页布局（近似 Word）：内容到页底自动分页（段落按行切分，表格/图片整块挪页），
// 显式分页符强制换页。只加视图层 decoration，不改变文档模型，撤销/导出不受影响。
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

interface TextRunInfo {
  start: number
  docPos: number
  length: number
}

function collectTextRuns(view: EditorView, offset: number): TextRunInfo[] {
  const node = view.state.doc.nodeAt(offset)
  if (!node) return []
  const runs: TextRunInfo[] = []
  let charIndex = 0
  node.descendants((child, pos) => {
    if (child.isText) {
      const text = child.text ?? ''
      runs.push({ start: charIndex, docPos: offset + 1 + pos, length: text.length })
      charIndex += text.length
    }
    return true
  })
  return runs
}

function collectDomTexts(element: HTMLElement): Text[] {
  const texts: Text[] = []
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    if (text.parentElement?.closest('.page-gap')) continue
    if (text.data.length > 0) texts.push(text)
  }
  return texts
}

function charRect(
  domTexts: Text[],
  starts: number[],
  index: number,
): DOMRect | null {
  let low = 0
  let high = domTexts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (starts[mid] <= index) low = mid
    else high = mid - 1
  }
  const text = domTexts[low]
  const local = Math.min(Math.max(index - starts[low], 0), text.data.length - 1)
  const range = document.createRange()
  range.setStart(text, local)
  range.setEnd(text, local + 1)
  const rect = range.getBoundingClientRect()
  return rect.height > 0 ? rect : null
}

/** [from, total) 中第一个行底边超过 limitY 的字符下标；没有返回 -1。 */
function findOverflowChar(
  domTexts: Text[],
  starts: number[],
  total: number,
  from: number,
  limitY: number,
): number {
  let low = from
  let high = total - 1
  let answer = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    const rect = charRect(domTexts, starts, mid)
    if (!rect) {
      low = mid + 1
      continue
    }
    if (rect.bottom > limitY) {
      answer = mid
      high = mid - 1
    } else {
      low = mid + 1
    }
  }
  return answer
}

function charDocPos(runs: TextRunInfo[], index: number): number | null {
  for (const run of runs) {
    if (index >= run.start && index < run.start + run.length) {
      return run.docPos + (index - run.start)
    }
  }
  return null
}

function computeBreaks(view: EditorView, pageHeight: number, gap: number): BreakPoint[] {
  if (pageHeight <= 0) return []
  const origin = view.dom.getBoundingClientRect().top
  const breaks: BreakPoint[] = []
  let pageStart = 0
  let pendingBreak = false
  let chain: { pos: number; top: number } | null = null

  view.state.doc.forEach((node, offset) => {
    if (node.type.name === 'pageBreak') {
      pendingBreak = true
      chain = null
      return
    }
    const dom = view.nodeDOM(offset)
    const element = dom instanceof HTMLElement ? dom : null
    if (!element) return
    const rect = element.getBoundingClientRect()
    const height = rect.height
    if (!Number.isFinite(height) || height <= 0) return
    const top = rect.top - origin
    const attrs = (node.attrs ?? {}) as Record<string, unknown>
    const keepNext = attrs.keepNext === true

    if (pendingBreak) {
      if (top > pageStart) {
        breaks.push({ pos: offset, height: Math.max(gap, pageStart + pageHeight - top + gap) })
        pageStart = top
      }
      pendingBreak = false
      chain = null
    }

    const isTextBlock =
      (node.type.name === 'paragraph' || node.type.name === 'heading' || node.type.name === 'blockquote') &&
      node.textContent.length > 0

    if (isTextBlock) {
      const runs = collectTextRuns(view, offset)
      const domTexts = collectDomTexts(element)
      const total = domTexts.reduce((sum, text) => sum + text.data.length, 0)
      const starts: number[] = []
      let cursor = 0
      for (const text of domTexts) {
        starts.push(cursor)
        cursor += text.data.length
      }
      let from = 0
      while (from < total && runs.length > 0) {
        const limitY = origin + pageStart + pageHeight
        const overflowChar = findOverflowChar(domTexts, starts, total, from, limitY)
        if (overflowChar < 0) break
        const lineRect = charRect(domTexts, starts, overflowChar)
        if (!lineRect) break
        const lineTop = lineRect.top - origin
        if (overflowChar === 0 && chain && chain.top > pageStart) {
          const lineHeight = lineRect.height
          if (lineHeight <= pageHeight - (lineTop - chain.top)) {
            breaks.push({
              pos: chain.pos,
              height: Math.max(gap, pageStart + pageHeight - chain.top + gap),
            })
            pageStart = chain.top
            chain = null
            continue
          }
        }
        if (lineTop <= pageStart) {
          from = overflowChar + 1
          continue
        }
        const docPos = charDocPos(runs, overflowChar)
        if (docPos == null) break
        breaks.push({
          pos: docPos,
          height: Math.max(gap, pageStart + pageHeight - lineTop + gap),
        })
        pageStart = lineTop
        chain = null
        from = overflowChar
      }
      if (keepNext) {
        chain = { pos: offset, top }
      } else if (top + height <= pageStart + pageHeight) {
        chain = null
      }
      return
    }

    // 不可拆分块（表格/图片/列表）：放不下就整块挪到下一页
    const overflow = top - pageStart + height > pageHeight && top > pageStart
    if (overflow && height <= pageHeight) {
      const chainFits =
        chain != null && chain.top > pageStart && height <= pageHeight - (top - chain.top)
      const useChain = chainFits
      const breakPos = useChain ? chain!.pos : offset
      const breakTop = useChain ? chain!.top : top
      if (breakTop > pageStart) {
        breaks.push({
          pos: breakPos,
          height: Math.max(gap, pageStart + pageHeight - breakTop + gap),
        })
        pageStart = breakTop
      }
      chain = null
    }
    if (keepNext) {
      chain = { pos: offset, top }
    } else if (!overflow) {
      chain = null
    }
    if (height > pageHeight) {
      pageStart = top + (height % pageHeight)
      chain = null
    }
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
                { side: 1, key: `page-gap-${item.pos}-${Math.round(item.height)}` },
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
