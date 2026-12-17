import type { Editor } from '@tiptap/core'
import { familyFromStack } from '../systemFonts'

const chineseSizes: Record<string, string> = {
  5: '八号', 5.5: '七号', 6.5: '小六', 7.5: '六号', 9: '小五', 10.5: '五号',
  12: '小四', 14: '四号', 15: '小三', 16: '三号', 18: '小二', 22: '二号',
  24: '小一', 26: '一号', 36: '小初', 42: '初号',
}

export const sizeOptions = [5, 5.5, 6.5, 7.5, 8, 9, 10, 10.5, 11, 12, 14, 15, 16, 18, 20, 22, 24, 26, 28, 36, 42, 48, 72]
  .map(size => ({
    value: String(size),
    label: chineseSizes[size] ?? String(size),
    hint: chineseSizes[size] ? `${size} pt` : undefined,
  }))

function points(size: string): string {
  const n = Number.parseFloat(size)
  return n > 0 ? String(Math.round(n * (size.endsWith('px') ? 0.75 : 1) * 100) / 100) : ''
}

// 双语字体栈中，中文与英文使用不同的字族。仅检查实际选中的字符。
function family(stack: string, text: string): string {
  const primary = familyFromStack(stack)
  const fallback = primary === 'Times New Roman' && /SimSun|宋体/i.test(stack)
    ? '宋体'
    : primary === 'Inter Variable' && stack.includes('Noto Sans SC') ? 'Noto Sans SC' : ''
  if (!fallback || (text && !/[\p{Script=Han}，。！？、；：“”]/u.test(text))) return primary
  return /[a-z0-9]/i.test(text) ? '混合' : fallback
}

export function selectionTypography(editor: Editor) {
  const { doc, selection, storedMarks } = editor.state
  const { from, to, $from } = selection
  let font = ''
  let size = ''
  function read(element: Element, text: string, attrs?: Record<string, unknown>) {
    const css = getComputedStyle(element)
    const stack = typeof attrs?.fontFamily === 'string' ? attrs.fontFamily : css.fontFamily
    const nextFont = family(stack, text)
    const nextSize = points(typeof attrs?.fontSize === 'string' ? attrs.fontSize : css.fontSize)
    font = font && font !== nextFont ? '混合' : nextFont
    size = size && size !== nextSize ? '混合' : nextSize
  }
  if (!selection.empty) {
    doc.nodesBetween(from, to, (node, pos) => {
      if (font === '混合' && size === '混合') return false
      if (!node.isText || !node.text) return
      const run = editor.view.nodeDOM(pos)?.parentElement
      if (run) read(run, node.text.slice(Math.max(0, from - pos), to - pos))
    })
  }
  if (!font) {
    const block = $from.depth ? editor.view.nodeDOM($from.before()) : null
    const marks = storedMarks ?? $from.marks()
    const attrs = marks.find(mark => mark.type.name === 'textStyle')?.attrs
    const neighbor = $from.nodeBefore?.text?.slice(-1) ?? $from.nodeAfter?.text?.slice(0, 1) ?? ''
    read(block instanceof Element ? block : editor.view.dom, neighbor, attrs)
  }
  return { font, size }
}
