// View-only pagination keeps automatic page boundaries out of undo and export.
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
  kind?: 'row' | 'parallel'
  tableMask?: { from: number; to: number; stops: string[] }
}

interface PagedState {
  pageHeight: number
  gap: number
  pages: DecorationSet
  signature: string | null
  revealCaret: boolean
}

const pagedKey = new PluginKey<PagedState>('pagedLayout')

function signatureOf(breaks: BreakPoint[]): string {
  return JSON.stringify(breaks)
}

function pageDecorations(doc: EditorView['state']['doc'], breaks: BreakPoint[]): DecorationSet {
  const decorations = breaks.map((item) =>
    Decoration.widget(
      item.pos,
      () => {
        const element = document.createElement(item.kind === 'row' ? 'tr' : 'div')
        element.className = item.kind === 'parallel' ? 'page-gap parallel-gap' : 'page-gap'
        element.style.height = `${item.height}px`
        return element
      },
      { side: 1, key: `page-gap-${item.kind}-${item.pos}-${item.height}` },
    ),
  )
  for (const { tableMask } of breaks) {
    if (!tableMask) continue
    decorations.push(Decoration.node(tableMask.from, tableMask.to, {
      style: `mask-image: linear-gradient(black, ${tableMask.stops.join(', ')}, black)`,
    }))
  }
  return DecorationSet.create(doc, decorations)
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
  const bounds = view.dom.getBoundingClientRect()
  if (!bounds.width) return []
  // DOM rectangles include CSS zoom, widget heights are in layout pixels.
  const scale = bounds.width / (parseFloat(getComputedStyle(view.dom).width) || bounds.width)
  const origin = bounds.top
  pageHeight *= scale
  gap *= scale
  const breaks: BreakPoint[] = []
  let pageStart = 0
  let chain: { pos: number; top: number } | null = null

  view.state.doc.forEach((node, offset) => {
    const dom = view.nodeDOM(offset)
    const element = dom instanceof HTMLElement ? dom : null
    if (!element) return
    const rect = element.getBoundingClientRect()
    const top = rect.top - origin
    if (node.type.name === 'pageBreak') {
      // A zero-height marker can also be first, last, or one of several in a row.
      breaks.push({ pos: offset, height: Math.max(gap, pageStart + pageHeight - top + gap) })
      pageStart = top
      chain = null
      return
    }
    const height = rect.height
    if (!Number.isFinite(height) || height <= 0) return
    const attrs = (node.attrs ?? {}) as Record<string, unknown>
    const keepNext = attrs.keepNext === true

    if (attrs.pageBreakBefore === true) {
      if (offset > 0 && top > pageStart && view.state.doc.resolve(offset).nodeBefore?.type.name !== 'pageBreak') {
        breaks.push({ pos: offset, height: Math.max(gap, pageStart + pageHeight - top + gap) })
        pageStart = top
      }
      chain = null
    }

    if (node.type.name === 'table') {
      let inserted = 0
      const mask = { from: offset, to: offset + node.nodeSize, stops: [] as string[] }
      // A row spacer must be a tr inside tbody. Keep the original table and cell selection.
      node.forEach((_row, rowOffset) => {
        const pos = offset + 1 + rowOffset
        const tr = view.nodeDOM(pos)
        if (!(tr instanceof HTMLTableRowElement)) return
        const box = tr.getBoundingClientRect()
        const rowTop = box.top - origin
        if (box.bottom - origin <= pageStart + pageHeight) return
        if (box.height <= pageHeight) {
          const keep = rowOffset === 0 && chain && chain.top > pageStart &&
            box.bottom - origin - chain.top <= pageHeight ? chain : null
          const start = keep?.top ?? rowTop
          const space = Math.max(gap, pageStart + pageHeight - start + gap)
          if (rowOffset) inserted += space
          breaks.push({
            pos: keep?.pos ?? (rowOffset ? pos : offset),
            height: space,
            kind: !keep && rowOffset ? 'row' : undefined,
          })
          pageStart = start
          chain = null
          return
        }

        // Split very tall rows at a common boundary. Each continuing cell needs
        // its own spacer, but only one of them represents a new sheet.
        const cells = Array.from(tr.cells).map((cell) => {
          const texts = collectDomTexts(cell)
          let total = 0
          const starts = texts.map((text) => {
            const start = total
            total += text.length
            return start
          })
          return { texts, starts, total, from: 0 }
        })
        while (box.bottom - origin > pageStart + pageHeight) {
          const limit = origin + pageStart + pageHeight
          const cuts: { pos: number; top: number }[] = []
          for (const cell of cells) {
            const { texts, starts, total, from } = cell
            const index = findOverflowChar(texts, starts, total, from, limit)
            if (index < 0) continue
            const line = charRect(texts, starts, index)
            if (!line || line.top <= origin + pageStart) continue
            let run = starts.length - 1
            while (run > 0 && starts[run] > index) run--
            cuts.push({
              pos: view.posAtDOM(texts[run], index - starts[run]),
              top: line.top - origin,
            })
            cell.from = index + 1
          }
          if (!cuts.length) break
          const start = Math.min(...cuts.map((cut) => cut.top))
          const space = Math.max(gap, pageStart + pageHeight - start + gap)
          // Cell borders and shading otherwise span the gutter. Leave a little
          // room for font ascenders and descenders at the edges of the text area.
          const end = (start - top + inserted + space) / scale
          const inset = Math.min(8, gap / scale / 4)
          const a = end - gap / scale + inset
          const b = end - inset
          const firstCut = !mask.stops.length
          mask.stops.push(`black ${a}px, transparent ${a}px ${b}px, black ${b}px`)
          cuts.forEach((cut, index) => breaks.push({
            pos: cut.pos, height: space, kind: index ? 'parallel' : undefined,
            tableMask: firstCut && !index ? mask : undefined,
          }))
          inserted += space
          pageStart = start
        }
        chain = null
      })
      chain = null
      return
    }

    const isTextBlock =
      (node.type.name === 'paragraph' || node.type.name === 'heading' || node.type.name === 'blockquote') &&
      node.textContent.length > 0

    if (isTextBlock) {
      // A glyph can fit even when its line box extends into the bottom margin.
      // Include the lower half-leading when testing a Word paragraph against the page.
      const lineHeightPx = parseFloat(getComputedStyle(element).lineHeight) * scale
      // Aim to keep at least two opening lines with a keepNext heading.
      const openingBottom = top + Math.min(height, 2 * lineHeightPx)
      if (chain && chain.top > pageStart &&
          openingBottom > pageStart + pageHeight && openingBottom - chain.top <= pageHeight) {
        breaks.push({ pos: chain.pos, height: pageStart + pageHeight - chain.top + gap })
        pageStart = chain.top
        chain = null
      }
      if (top + height <= pageStart + pageHeight) {
        chain = keepNext ? chain ?? { pos: offset, top } : null
        return
      }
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
        const first = charRect(domTexts, starts, from)
        const leading = first && Number.isFinite(lineHeightPx) ? Math.max(0, (lineHeightPx - first.height) / 2) : 0
        const limitY = origin + pageStart + pageHeight - leading
        const overflowChar = findOverflowChar(domTexts, starts, total, from, limitY)
        if (overflowChar < 0) break
        const lineRect = charRect(domTexts, starts, overflowChar)
        if (!lineRect) break
        const lineTop = Math.max(top, lineRect.top - origin - leading)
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
        // Keep a whole first line outside the spacer, especially for flex-based tab stops.
        if (overflowChar === 0 && top > pageStart) {
          breaks.push({ pos: offset, height: Math.max(gap, pageStart + pageHeight - top + gap) })
          pageStart = top
          chain = null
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

    // 不可拆分块（图片/列表）：放不下就整块挪到下一页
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
  return breaks.map((item) => ({ ...item, height: item.height / scale }))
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
          init: () => ({ pageHeight: 900, gap: 28, pages: DecorationSet.empty, signature: '[]', revealCaret: false }),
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
                signature: changed ? null : value.signature,
              }
            }
            if (meta?.type === 'breaks') {
              if (meta.signature === value.signature) return value
              return { ...value, pages: pageDecorations(tr.doc, meta.breaks), signature: meta.signature, revealCaret: false }
            }
            if (tr.docChanged) {
              // Keep prior sheets in the DOM while ProseMirror scrolls to the edited
              // selection. Replacing them with an empty set collapses the scroll range.
              return {
                ...value,
                pages: value.pages.map(tr.mapping, tr.doc),
                signature: null,
                revealCaret: tr.scrolledIntoView || value.revealCaret,
              }
            }
            return value
          },
        },
        props: {
          decorations(state) {
            const pluginState = pagedKey.getState(state)
            if (!pluginState) return null
            const decorations: Decoration[] = []
            // 保留制表符原文，仅把页码前的最后一个制表符显示为点引导线。
            state.doc.forEach((block, offset) => {
              if (block.childCount === 1 && block.firstChild?.type.name === 'inlineImage') {
                decorations.push(Decoration.node(offset, offset + block.nodeSize, { class: 'image-paragraph' }))
              }
              if (!block.attrs.dotLeader || !block.isTextblock) return
              let tab = -1
              block.forEach((child, pos) => {
                const index = child.text?.lastIndexOf('\t') ?? -1
                if (index >= 0) tab = offset + 1 + pos + index
              })
              if (tab < 0) return
              decorations.push(
                Decoration.node(offset, offset + block.nodeSize, { class: 'dot-tab-line' }),
                Decoration.inline(tab, tab + 1, { class: 'dot-tab' }),
              )
            })
            return pluginState.pages.add(state.doc, decorations)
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
              // A split at the page bottom may have moved the caret onto the next sheet.
              if (state.revealCaret && editorView.hasFocus() && editorView.state.selection.empty) {
                tr.scrollIntoView()
              }
              editorView.dispatch(tr)
            })
          }
          const observer = new ResizeObserver(schedule)
          observer.observe(editorView.dom)
          editorView.dom.addEventListener('load', schedule, true)
          schedule()
          return {
            update: () => schedule(),
            destroy: () => {
              observer.disconnect()
              editorView.dom.removeEventListener('load', schedule, true)
              if (frame) cancelAnimationFrame(frame)
            },
          }
        },
      }),
    ]
  },
})
