// 分页布局（近似 Word）：按页高在块边界或段落行边界插入"页间隔" decoration，
// 让正文一页一页显示。不改变文档模型（不插入真实节点），撤销/导出都不受影响。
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
  /** 该文字节点在全文里的起始字符下标（只数文字，不含 hardBreak） */
  start: number
  /** 文字节点在文档里的起始位置 */
  docPos: number
  length: number
}

/** 收集段落内文字节点的文档位置（按顺序，跳过 widget）。 */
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

/** 全文第 index 个字符（0-based）所在行的矩形（相对视口）。 */
function charLineRect(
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
  const local = Math.min(index - starts[low], text.data.length - 1)
  if (local < 0) return null
  const range = document.createRange()
  range.setStart(text, local)
  range.setEnd(text, local + 1)
  const rect = range.getBoundingClientRect()
  return rect.height > 0 ? rect : null
}

/** 找 [from, total) 中第一个"行底边超过 limitY"的字符下标；没有返回 -1。 */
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
    const rect = charLineRect(domTexts, starts, mid)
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

/** 该字符所在行的顶部 Y（视口坐标）。 */
function charLineTop(domTexts: Text[], starts: number[], index: number): number | null {
  const rect = charLineRect(domTexts, starts, index)
  return rect ? rect.top : null
}

/** 把字符下标映射到文档位置。 */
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
  // 测量前临时隐藏页间隔（调用方负责），这里拿到的是"纯正文流"位置。
  const origin = view.dom.getBoundingClientRect().top
  const breaks: BreakPoint[] = []
  let pageStart = 0
  let forceBreak = false
  // keepNext 链（用于不可拆分的块，例如表格/图片前的标题）
  let chain: { pos: number; top: number } | null = null

  view.state.doc.forEach((node, offset) => {
    if (node.type.name === 'pageBreak') {
      forceBreak = true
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
    const pageBreakBefore = attrs.pageBreakBefore === true
    const keepNext = attrs.keepNext === true

    if (pageBreakBefore && top > pageStart) {
      breaks.push({ pos: offset, height: Math.max(8, pageStart + pageHeight - top + gap) })
      pageStart = top
      chain = null
      forceBreak = false
      return
    }
    if (forceBreak && top > pageStart) {
      breaks.push({ pos: offset, height: Math.max(8, pageStart + pageHeight - top + gap) })
      pageStart = top
      chain = null
      forceBreak = false
    }
    forceBreak = false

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
      // 逐页扫描：一行放不下就切在该行行首
      let from = 0
      while (from < total && total > 0 && runs.length > 0) {
        const limitY = origin + pageStart + pageHeight
        const overflowChar = findOverflowChar(domTexts, starts, total, from, limitY)
        if (overflowChar < 0) break
        const lineTopViewport = charLineTop(domTexts, starts, overflowChar)
        if (lineTopViewport == null) break
        const lineTop = lineTopViewport - origin
        const docPos = charDocPos(runs, overflowChar)
        if (docPos == null) break
        // 如果这一行就是段落的第一行，且前面有 keepNext 标题：把标题一起带到新页
        if (overflowChar === 0 && chain && chain.top > pageStart) {
          const lineHeight = (charLineRect(domTexts, starts, 0)?.height ?? 0)
          if (lineHeight <= pageHeight - (lineTop - chain.top)) {
            breaks.push({
              pos: chain.pos,
              height: Math.max(8, pageStart + pageHeight - chain.top + gap),
            })
            pageStart = chain.top
            chain = null
            continue
          }
        }
        if (lineTop <= pageStart) {
          // 整行比一页还高：避免死循环，直接跳到下一字符
          from = overflowChar + 1
          continue
        }
        breaks.push({
          pos: docPos,
          height: Math.max(8, pageStart + pageHeight - lineTop + gap),
        })
        pageStart = lineTop
        chain = null
        from = overflowChar
      }
      // 段落自身没有溢出，但 keepNext 标记留给下一个块（不可拆分块用）
      if (keepNext) {
        if (!chain) chain = { pos: offset, top }
      } else if (pageStart + pageHeight >= top + height) {
        chain = null
      }
      return
    }

    // 不可拆分块（表格/图片/列表等）：整块挪页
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
          height: Math.max(8, pageStart + pageHeight - breakTop + gap),
        })
        pageStart = breakTop
      }
      chain = null
    }
    if (keepNext) {
      if (!chain) chain = { pos: offset, top }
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
