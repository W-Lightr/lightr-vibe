// docx 导入：把 word/document.xml 映射回 Tiptap JSON + 页面设置。
// why: 现有导出是 OOXML → JSON 的单向映射，这里补上反向；只覆盖编辑器真实支持的
// 节点与 mark（段落/标题/列表/表格 + 粗斜体下划线/颜色/字号/对齐/缩进/行距），
// 图片、页眉页脚、修订、域等不在编辑器模型内的内容跳过，不静默伪造。
import JSZip from 'jszip'
import type { JSONContent } from '@tiptap/core'
import type { PageSetup } from '../types/office'
import { DEFAULT_PAGE_SETUP } from './officeDocx'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** rId → dataURL；本次导入期间有效 */
let mediaResolver: (rid: string) => string | null = () => null

interface ImportResult {
  content: JSONContent
  pageSetup: PageSetup
  /** 编辑器不支持但文档里存在的内容（用于提示用户，避免误以为完整保真） */
  skipped: string[]
}

function child(el: Element | null, tag: string): Element | null {
  if (!el) return null
  for (const node of Array.from(el.children)) {
    if (node.localName === tag && node.namespaceURI === W) return node
  }
  return null
}

function children(el: Element | null, tag: string): Element[] {
  if (!el) return []
  return Array.from(el.children).filter(
    (node) => node.localName === tag && node.namespaceURI === W,
  )
}

function val(el: Element | null): string {
  return el?.getAttributeNS(W, 'val') ?? ''
}

/** 单元格底纹：`w:tcPr/w:shd@w:fill` → `#RRGGBB`（auto/空视为无）。 */
function cellShading(tc: Element): string | undefined {
  const shd = child(child(tc, 'tcPr'), 'shd')
  if (!shd) return undefined
  const fill = (shd.getAttributeNS(W, 'fill') ?? '').trim().replace('#', '').toUpperCase()
  if (!/^[0-9A-F]{6}$/.test(fill)) return undefined
  return `#${fill}`
}

function isOn(el: Element | null): boolean {
  if (!el) return false
  const raw = val(el).toLowerCase()
  return raw === '' || raw === '1' || raw === 'true' || raw === 'on'
}

/** 把 rPr 的 marks 叠加到当前 mark 集合（run 级覆盖段落 mark） */
function collectMarks(rPr: Element | null): JSONContent['marks'] {
  if (!rPr) return undefined
  const marks: NonNullable<JSONContent['marks']> = []
  if (isOn(child(rPr, 'b'))) marks.push({ type: 'bold' })
  if (isOn(child(rPr, 'i'))) marks.push({ type: 'italic' })
  if (isOn(child(rPr, 'u'))) marks.push({ type: 'underline' })
  if (isOn(child(rPr, 'strike'))) marks.push({ type: 'strike' })
  if (isOn(child(rPr, 'vertAlign'))) {
    const align = val(child(rPr, 'vertAlign'))
    if (align === 'superscript') marks.push({ type: 'superscript' })
    if (align === 'subscript') marks.push({ type: 'subscript' })
  }

  const color = val(child(rPr, 'color'))
  const highlight = val(child(rPr, 'highlight'))
  const size = val(child(rPr, 'sz'))
  const sizeCs = val(child(rPr, 'szCs'))
  const font = val(child(rPr, 'rFonts')) || child(rPr, 'rFonts')?.getAttributeNS(W, 'ascii') || ''
  const attrs: Record<string, string> = {}
  if (/^[0-9a-f]{6}$/i.test(color)) attrs.color = `#${color}`
  if (/^[0-9a-f]{6}$/i.test(highlight)) attrs.backgroundColor = `#${highlight}`
  const halfPoints = Number.parseInt(size || sizeCs, 10)
  if (Number.isFinite(halfPoints) && halfPoints > 0) attrs.fontSize = `${halfPoints / 2}pt`
  if (font) attrs.fontFamily = `"${font}", sans-serif`
  if (Object.keys(attrs).length > 0) marks.push({ type: 'textStyle', attrs })

  return marks.length > 0 ? marks : undefined
}

/** 解析段落属性 → Tiptap 节点属性 */
function paragraphAttrs(pPr: Element | null): Record<string, unknown> {
  if (!pPr) return {}
  const attrs: Record<string, unknown> = {}

  const style = val(child(pPr, 'pStyle'))
  const headingMatch = /^Heading([1-3])$/i.exec(style) ?? /^标题\s*([1-3])$/.exec(style)
  if (headingMatch) attrs.level = Number(headingMatch[1])

  const jc = val(child(pPr, 'jc'))
  if (['left', 'center', 'right', 'both'].includes(jc)) {
    attrs.textAlign = jc === 'both' ? 'justify' : jc
  }

  const ind = child(pPr, 'ind')
  if (ind) {
    const left = Number.parseInt(
      ind.getAttributeNS(W, 'left') ?? ind.getAttributeNS(W, 'start') ?? '',
      10,
    )
    if (Number.isFinite(left) && left > 0) attrs.indent = Math.min(8, Math.round(left / 480))
    const firstLineChars = Number.parseInt(ind.getAttributeNS(W, 'firstLineChars') ?? '', 10)
    const firstLine = Number.parseInt(ind.getAttributeNS(W, 'firstLine') ?? '', 10)
    if (Number.isFinite(firstLineChars) && firstLineChars > 0) attrs.firstLineChars = firstLineChars
    else if (Number.isFinite(firstLine) && firstLine > 0) attrs.firstLineTwips = firstLine
  }

  const spacing = child(pPr, 'spacing')
  if (spacing) {
    const line = Number.parseInt(spacing.getAttributeNS(W, 'line') ?? '', 10)
    const rule = spacing.getAttributeNS(W, 'lineRule') ?? 'auto'
    if (Number.isFinite(line) && line > 0) {
      attrs.wordLine = line
      attrs.wordLineRule = rule
      if (rule === 'auto') attrs.lineHeight = String(line / 240)
      else attrs.lineHeight = `${line / 20}pt`
    }
    const before = Number.parseInt(spacing.getAttributeNS(W, 'before') ?? '', 10)
    const after = Number.parseInt(spacing.getAttributeNS(W, 'after') ?? '', 10)
    if (Number.isFinite(before) && before >= 0) attrs.spaceBefore = before
    if (Number.isFinite(after) && after >= 0) attrs.spaceAfter = after
  }
  // 分页控制：标题与下段同页 / 段前分页 / 孤行控制
  const keepNext = child(pPr, 'keepNext')
  if (keepNext && isOn(keepNext)) attrs.keepNext = true
  const pageBreakBefore = child(pPr, 'pageBreakBefore')
  if (pageBreakBefore && isOn(pageBreakBefore)) attrs.pageBreakBefore = true
  const widowControl = child(pPr, 'widowControl')
  if (widowControl) attrs.widowControl = isOn(widowControl)

  return attrs
}

function isHeading(attrs: Record<string, unknown>): boolean {
  return typeof attrs.level === 'number' && attrs.level >= 1 && attrs.level <= 3
}

/** 段落内的 runs → inline 节点；同时处理超链接包裹 */
function inlineNodes(p: Element, skipped: Set<string>): JSONContent[] {
  const out: JSONContent[] = []
  const walk = (parent: Element, inherited?: JSONContent['marks']): void => {
    for (const node of Array.from(parent.children)) {
      if (node.namespaceURI !== W) continue
      switch (node.localName) {
        case 't':
          if (node.textContent) {
            out.push({ type: 'text', text: node.textContent, ...(inherited ? { marks: inherited } : {}) })
          }
          break
        case 'tab':
          out.push({ type: 'text', text: '\t', ...(inherited ? { marks: inherited } : {}) })
          break
        case 'br':
        case 'cr':
          if (node.getAttributeNS(W, 'type') === 'page') {
            out.push({ type: 'pageBreak' })
          } else {
            out.push({ type: 'hardBreak' })
          }
          break
        case 'r': {
          const marks = collectMarks(child(node, 'rPr')) ?? inherited
          walk(node, marks)
          break
        }
        case 'hyperlink': {
          const href = node.getAttributeNS(W, 'anchor') || node.getAttribute('r:id') || ''
          const linkMark = href ? [{ type: 'link', attrs: { href } }] : undefined
          walk(node, linkMark ?? inherited)
          break
        }
        case 'drawing': {
          // w:drawing → a:blip[@r:embed] → rels → word/media/*
          const blip = Array.from(node.getElementsByTagNameNS(A, 'blip'))[0]
          const rid = blip?.getAttributeNS(R, 'embed') ?? ''
          const src = rid ? mediaResolver(rid) : null
          if (src) {
            const extent = Array.from(node.getElementsByTagNameNS(W, 'extent'))[0]
            const width = extent ? Math.round(Number(extent.getAttribute('cx') ?? 0) / 9525) : 0
            const height = extent ? Math.round(Number(extent.getAttribute('cy') ?? 0) / 9525) : 0
            out.push({
              type: 'image',
              attrs: {
                src,
                ...(width > 0 ? { width } : {}),
                ...(height > 0 ? { height } : {}),
              },
            })
          } else {
            skipped.add('图片')
          }
          break
        }
        case 'pict':
          skipped.add('图片')
          break
        case 'ins':
        case 'del':
          skipped.add('修订')
          walk(node, inherited)
          break
        case 'fldSimple':
        case 'fldChar':
        case 'instrText':
          skipped.add('域')
          break
        default:
          break
      }
    }
  }
  walk(p)
  return out
}

function parseBody(body: Element, skipped: Set<string>): JSONContent[] {
  const out: JSONContent[] = []
  let pendingList: { type: 'bulletList' | 'orderedList'; items: JSONContent[] } | null = null

  const flushList = (): void => {
    if (!pendingList) return
    out.push({ type: pendingList.type, content: pendingList.items })
    pendingList = null
  }

  for (const node of Array.from(body.children)) {
    if (node.namespaceURI !== W) continue
    switch (node.localName) {
      case 'p': {
        const pPr = child(node, 'pPr')
        const numPr = child(pPr ?? null, 'numPr')
        const ordered = !!numPr && val(child(numPr, 'numFmt')) !== 'bullet'
        const attrs = paragraphAttrs(pPr)
        const content = inlineNodes(node, skipped)
        // docx 的分页符是自成一个段落的 <w:p><w:r><w:br w:type="page"/></w:r></w:p>，
        // 而 pageBreak 在编辑器里是块节点，必须先提升为块，再生成空段落占位。
        if (content.length === 1 && content[0].type === 'pageBreak') {
          flushList()
          out.push({ type: 'pageBreak' })
          out.push({ type: 'paragraph' })
          break
        }
        const paragraph: JSONContent = {
          type: 'paragraph',
          ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
          ...(content.length > 0 ? { content } : {}),
        }
        const block: JSONContent = isHeading(attrs) ? { ...paragraph, type: 'heading' } : paragraph

        if (numPr) {
          const type = ordered ? 'orderedList' : 'bulletList'
          if (!pendingList || pendingList.type !== type) {
            flushList()
            pendingList = { type, items: [] }
          }
          pendingList.items.push({
            type: 'listItem',
            content: [{ ...paragraph, type: 'paragraph', attrs: {} }],
          })
        } else {
          flushList()
          out.push(block)
        }
        break
      }
      case 'tbl': {
        flushList()
        const rows: JSONContent[] = []
        for (const tr of children(node, 'tr')) {
          const cells: JSONContent[] = []
          for (const tc of children(tr, 'tc')) {
            const paragraphs = parseBody(tc, skipped)
            const shading = cellShading(tc)
            cells.push({
              type: 'tableCell',
              ...(shading ? { attrs: { background: shading } } : {}),
              content: paragraphs.length > 0 ? paragraphs : [{ type: 'paragraph' }],
            })
          }
          rows.push({ type: 'tableRow', content: cells })
        }
        if (rows.length > 0) out.push({ type: 'table', content: rows })
        break
      }
      case 'sectPr':
        break
      default:
        break
    }
  }
  flushList()
  return out
}

function parsePageSetup(body: Element): PageSetup {
  const sectPr = child(body, 'sectPr')
  if (!sectPr) return { ...DEFAULT_PAGE_SETUP }
  const pgSz = child(sectPr, 'pgSz')
  const pgMar = child(sectPr, 'pgMar')
  const num = (el: Element | null, attr: string, fallback: number): number => {
    const value = Number.parseInt(el?.getAttributeNS(W, attr) ?? '', 10)
    return Number.isFinite(value) && value > 0 ? value : fallback
  }
  const w = num(pgSz, 'w', DEFAULT_PAGE_SETUP.widthTwips)
  const h = num(pgSz, 'h', DEFAULT_PAGE_SETUP.heightTwips)
  const orientation = pgSz?.getAttributeNS(W, 'orient') === 'landscape' ? 'landscape' : 'portrait'
  return {
    widthTwips: w,
    heightTwips: h,
    marginTop: num(pgMar, 'top', DEFAULT_PAGE_SETUP.marginTop),
    marginRight: num(pgMar, 'right', DEFAULT_PAGE_SETUP.marginRight),
    marginBottom: num(pgMar, 'bottom', DEFAULT_PAGE_SETUP.marginBottom),
    marginLeft: num(pgMar, 'left', DEFAULT_PAGE_SETUP.marginLeft),
    orientation,
  }
}

/** 预加载所有图片为 dataURL，供同步 resolver 使用 */
async function preloadMedia(zip: JSZip): Promise<Map<string, string>> {
  const relsFile = zip.file('word/_rels/document.xml.rels')
  const result = new Map<string, string>()
  if (!relsFile) return result
  const relsDoc = new DOMParser().parseFromString(await relsFile.async('string'), 'application/xml')
  const targets: { id: string; path: string }[] = []
  for (const rel of Array.from(relsDoc.getElementsByTagName('*'))) {
    if (rel.localName !== 'Relationship') continue
    const id = rel.getAttribute('Id')
    const target = rel.getAttribute('Target') ?? ''
    if (id && /^media\//i.test(target)) targets.push({ id, path: `word/${target}` })
  }
  for (const { id, path } of targets) {
    const file = zip.file(path)
    if (!file) continue
    const bytes = await file.async('uint8array')
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    const ext = path.split('.').pop()?.toLowerCase()
    const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext ?? 'png'}`
    result.set(id, `data:${mime};base64,${btoa(binary)}`)
  }
  return result
}

/** 导入 .docx：返回 Tiptap JSON + 页面设置 + 跳过项提示 */
export async function importDocx(file: File | Blob): Promise<ImportResult> {
  const zip = await JSZip.loadAsync(file)
  const xmlFile = zip.file('word/document.xml')
  if (!xmlFile) throw new Error('不是有效的 .docx：缺少 word/document.xml')
  const xml = await xmlFile.async('string')
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const parseError = doc.getElementsByTagName('parsererror')[0]
  if (parseError) throw new Error('document.xml 解析失败')
  const body = child(doc.documentElement, 'body')
  if (!body) throw new Error('document.xml 缺少文档正文')

  // 预加载图片，parseBody 期间通过模块级 resolver 同步取 dataURL
  const media = await preloadMedia(zip)
  mediaResolver = (rid: string) => media.get(rid) ?? null

  const skipped = new Set<string>()
  const content = parseBody(body, skipped)
  if (content.length === 0) content.push({ type: 'paragraph' })
  return {
    content: { type: 'doc', content },
    pageSetup: parsePageSetup(body),
    skipped: [...skipped],
  }
}
