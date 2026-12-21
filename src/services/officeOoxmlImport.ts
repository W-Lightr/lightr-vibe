// 把 OOXML 检查结果标注到导入后的 Tiptap 文档上：
// 每块写入 ooxmlBlockIndex / styleId / 生效字体 / 字号，保证显示的是原件字体，
// 并为后续“按块补丁保存”“改全部同一样式”提供锚点。
import type { JSONContent } from '@tiptap/core'
import type { OoxmlInspect } from './officeOoxml'

/** docx 字体名 → CSS 字体栈：只保留同类别通用兜底，避免跨字体 fallback 改变断行/行高。 */
export function fontStackForDocx(font: string): string {
  const name = font.trim()
  if (!name) return ''
  const serif = /宋|song|simsun|times|serif|仿宋|楷|fang|kai/i.test(name)
  return `"${name}", ${serif ? 'serif' : 'sans-serif'}`
}

export interface OoxmlAnnotation {
  matched: number
  /** 视图层可显示的提示：页眉页脚/批注等未纳入编辑但已保留 */
  note: string | null
  /** 导入时的块文本（按顶层段落/标题顺序），用于判断“只有格式改动” */
  texts: string[]
  /** 导入时的生效字体/字号，用于判断格式是否被改过 */
  formats: Array<{ font: string | null; sizePt: number | null }>
  /** 文档里的表格块下标，用于检测“表格被删掉”这类结构改动 */
  tables: number[]
}

function textOf(node: JSONContent): string {
  if (typeof node.text === 'string') return node.text
  return (node.content ?? []).map(textOf).join('')
}

/** 按 body 顺序把 OOXML 段落/标题的元信息写到 Tiptap 顶层块上（就地修改）。 */
export function annotateContentWithOoxml(
  content: JSONContent,
  inspect: OoxmlInspect,
): OoxmlAnnotation {
  const source = inspect.blocks.filter(
    (block) => block.kind === 'paragraph' || block.kind === 'heading',
  )
  const targets = (content.content ?? []).filter(
    (node) => node.type === 'paragraph' || node.type === 'heading',
  )
  const texts = targets.map((node) => textOf(node).trim())
  const formats = targets.map((_, index) => {
    const meta = source[index]
    return { font: meta?.font ?? null, sizePt: meta?.sizePt ?? null }
  })
  let matched = 0
  targets.forEach((node, index) => {
    const meta = source[index]
    if (!meta) return
    const attrs = (node.attrs ??= {}) as Record<string, unknown>
    attrs.ooxmlBlockIndex = meta.index
    if (meta.styleId) attrs.styleId = meta.styleId
    const stack = meta.font ? fontStackForDocx(meta.font) : ''
    // 只补块级默认值：run 级 mark（导入时已带）优先。
    if (stack && !attrs.fontFamily) attrs.fontFamily = stack
    if (meta.sizePt && !attrs.fontSize) attrs.fontSize = `${meta.sizePt}pt`
    // 段落布局：直接格式已由导入写入；缺的用样式链解析结果补齐（贴近 Word 分页）
    if (meta.wordLine != null && attrs.wordLine == null) {
      attrs.wordLine = meta.wordLine
      attrs.wordLineRule = meta.wordLineRule ?? 'auto'
      if ((meta.wordLineRule ?? 'auto') === 'auto' && attrs.lineHeight == null) {
        attrs.lineHeight = String(meta.wordLine / 240)
      }
    }
    if (meta.spaceBefore != null && attrs.spaceBefore == null) attrs.spaceBefore = meta.spaceBefore
    if (meta.spaceAfter != null && attrs.spaceAfter == null) attrs.spaceAfter = meta.spaceAfter
    if (
      meta.firstLineChars != null &&
      attrs.firstLineChars == null &&
      attrs.firstLineTwips == null
    ) {
      attrs.firstLineChars = meta.firstLineChars
    } else if (
      meta.firstLineTwips != null &&
      attrs.firstLineChars == null &&
      attrs.firstLineTwips == null
    ) {
      attrs.firstLineTwips = meta.firstLineTwips
    }
    if (meta.keepNext === true && attrs.keepNext == null) attrs.keepNext = true
    if (meta.pageBreakBefore === true && attrs.pageBreakBefore == null) {
      attrs.pageBreakBefore = true
    }
    if (meta.widowControl === false && attrs.widowControl == null) attrs.widowControl = false
    matched += 1
  })

  // 顶层表格按文档顺序对应 inspect 的表格块：形状一致才标注，
  // 这样补丁导出能只改“动过的单元格”，形状对不上时宁可不标（导出会明确拒绝而不是猜）。
  const tableSources = inspect.blocks.filter((block) => block.kind === 'table')
  const tables: number[] = []
  let tableCursor = 0
  for (const node of content.content ?? []) {
    if (node.type !== 'table') continue
    const meta = tableSources[tableCursor]
    tableCursor += 1
    if (!meta) break
    tables.push(meta.index)
    const rows = node.content ?? []
    const cols = rows.reduce((max, row) => Math.max(max, (row.content ?? []).length), 0)
    if (!meta.cells || meta.rows !== rows.length || meta.cols !== cols) continue
    const attrs = (node.attrs ??= {}) as Record<string, unknown>
    attrs.ooxmlBlockIndex = meta.index
    attrs.ooxmlRows = meta.rows
    attrs.ooxmlCols = meta.cols
    attrs.ooxmlCells = meta.cells
    if (meta.cellFills) attrs.ooxmlCellFills = meta.cellFills
  }

  const preserved: string[] = []
  const editable: string[] = []
  if (inspect.hasHeader) {
    preserved.push('页眉')
    if (inspect.headerParagraphs.length) editable.push('页眉')
  }
  if (inspect.hasFooter) {
    preserved.push('页脚')
    if (inspect.footerParagraphs.length) editable.push('页脚')
  }
  if (inspect.comments > 0) {
    const label = `${inspect.comments} 条批注`
    if (inspect.commentParagraphs?.length) editable.push(label)
    else preserved.push(label)
  }
  if (inspect.revisions > 0) preserved.push(`${inspect.revisions} 处修订`)
  if (inspect.notes?.length) {
    preserved.push('脚注/尾注')
    editable.push('脚注/尾注')
  }
  const readOnly = preserved.filter((item) => !editable.includes(item))
  const editableNote = editable.length
    ? `${editable.join('、')}可在「Word 文档工具」里改文字`
    : ''
  const note = [
    readOnly.length ? `${readOnly.join('、')}已原样保留（当前只读）` : '',
    editableNote,
  ]
    .filter(Boolean)
    .join('；')
  return {
    matched,
    note: note || null,
    texts,
    formats,
    tables,
  }
}
