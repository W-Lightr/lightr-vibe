// Word 文档导出：把 Tiptap JSON 转换为真实 .docx。
// why: 编辑器用 Tiptap JSON 作为唯一文档模型；导出层单独维护 OOXML 映射，
// 避免组件里散落 docx 库细节，也便于后续替换为 GenOffice 高保真引擎。
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  LineRuleType,
  Packer,
  PageBreak,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  PageOrientation,
  convertInchesToTwip,
} from 'docx'
import type { JSONContent } from '@tiptap/core'
import type { OfficeDocDraft, PageSetup } from '../types/office'
import { academicStyle } from '../utils/academicStyle.ts'

export const DEFAULT_PAGE_SETUP: PageSetup = {
  /** A4: 210×297mm ≈ 11906×16838 twips */
  widthTwips: 11906,
  heightTwips: 16838,
  /** 1 英寸 = 1440 twips */
  marginTop: 1440,
  marginRight: 1440,
  marginBottom: 1440,
  marginLeft: 1440,
  orientation: 'portrait',
}

/** 每英寸 96 CSS px；twips → px */
export const twipsToPx = (twips: number): number => (twips / 1440) * 96

/** 常见纸张预设（portrait 尺寸，横向时交换宽高） */
export const PAPER_PRESETS: { label: string; width: number; height: number }[] = [
  { label: 'A4', width: 11906, height: 16838 },
  { label: 'A5', width: 8391, height: 11906 },
  { label: 'Letter', width: 12240, height: 15840 },
  { label: 'Legal', width: 12240, height: 20160 },
]

const BULLET_REFERENCE = 'office-bullet-list'
const NUMBER_REFERENCE = 'office-number-list'
const LIST_LEVELS = 4

type InlineChild = TextRun | ExternalHyperlink | ImageRun
type BlockChild = Paragraph | Table

/** dataURL → Uint8Array + docx 图片类型 */
function dataUrlToImage(src: string): { data: Uint8Array; type: 'png' | 'jpg' | 'gif' | 'bmp' } | null {
  const match = /^data:image\/(png|jpeg|jpg|gif|bmp);base64,(.+)$/i.exec(src)
  if (!match) return null
  const kind = match[1].toLowerCase()
  const type = kind === 'jpeg' ? 'jpg' : (kind as 'png' | 'jpg' | 'gif' | 'bmp')
  try {
    const binary = atob(match[2])
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return { data: bytes, type }
  } catch {
    return null
  }
}

interface ListContext {
  reference: string
  level: number
}

/** 引用块每层左缩进（twip） */
const QUOTE_INDENT = convertInchesToTwip(0.4)

function listLevels(format: (typeof LevelFormat)[keyof typeof LevelFormat]): {
  level: number
  format: (typeof LevelFormat)[keyof typeof LevelFormat]
  text: string
  alignment: (typeof AlignmentType)[keyof typeof AlignmentType]
  style: { paragraph: { indent: { left: number; hanging: number } } }
}[] {
  return Array.from({ length: LIST_LEVELS }, (_, level) => ({
    level,
    format,
    text: format === LevelFormat.BULLET ? '•' : `%${level + 1}.`,
    alignment: AlignmentType.LEFT,
    style: {
      paragraph: {
        indent: {
          left: convertInchesToTwip(0.5 * (level + 1)),
          hanging: convertInchesToTwip(0.25),
        },
      },
    },
  }))
}

const NUMBERING_CONFIG = [
  { reference: BULLET_REFERENCE, levels: listLevels(LevelFormat.BULLET) },
  { reference: NUMBER_REFERENCE, levels: listLevels(LevelFormat.DECIMAL) },
]

function alignmentFor(value: unknown): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  switch (value) {
    case 'center':
      return AlignmentType.CENTER
    case 'right':
      return AlignmentType.RIGHT
    case 'justify':
      return AlignmentType.JUSTIFIED
    case 'left':
      return AlignmentType.LEFT
    default:
      return undefined
  }
}

function headingFor(level: unknown): (typeof HeadingLevel)[keyof typeof HeadingLevel] {
  switch (level) {
    case 1:
      return HeadingLevel.HEADING_1
    case 2:
      return HeadingLevel.HEADING_2
    case 3:
      return HeadingLevel.HEADING_3
    default:
      return HeadingLevel.HEADING_1
  }
}

function markTypes(node: JSONContent): Set<string> {
  return new Set((node.marks ?? []).map((mark) => mark.type))
}

function linkFor(node: JSONContent): string | null {
  const link = (node.marks ?? []).find((mark) => mark.type === 'link')
  const href = link?.attrs?.href
  return typeof href === 'string' && href ? href : null
}

function textRunFor(node: JSONContent, role?: unknown): InlineChild {
  const preset = academicStyle(role)
  const marks = markTypes(node)
  const href = linkFor(node)
  const textStyle = (node.marks ?? []).find((mark) => mark.type === 'textStyle')?.attrs ?? {}
  const fontFamily =
    typeof textStyle.fontFamily === 'string'
      ? textStyle.fontFamily.split(',')[0].replace(/["']/g, '').trim()
      : ''
  const rawSize =
    typeof textStyle.fontSize === 'string' ? Number.parseFloat(textStyle.fontSize) : Number.NaN
  const fontSize = Number.isFinite(rawSize) && rawSize > 0
    ? rawSize * (/px$/i.test(textStyle.fontSize) ? 0.75 : 1)
    : preset?.size
  const defaultFont = role === 'body' || role === 'table'
    ? { ascii: 'Times New Roman', hAnsi: 'Times New Roman', eastAsia: preset?.font }
    : preset?.font
  const color = typeof textStyle.color === 'string' ? textStyle.color.replace('#', '') : ''
  const background =
    typeof textStyle.backgroundColor === 'string'
      ? textStyle.backgroundColor.replace('#', '')
      : ''
  const run = new TextRun({
    text: node.text ?? '',
    bold: marks.has('bold') || isAcademicHeading(role),
    italics: marks.has('italic'),
    underline: marks.has('underline') ? {} : undefined,
    strike: marks.has('strike'),
    superScript: marks.has('superscript'),
    subScript: marks.has('subscript'),
    font: marks.has('code') ? 'Consolas' : fontFamily || defaultFont,
    // docx 的字号单位是半磅：14pt → 28
    size: fontSize === undefined ? undefined : Math.round(fontSize * 2),
    // 覆盖 Word 内置 Heading 样式的主题蓝，同时尊重显式文字颜色和链接。
    color: color || (preset && !href ? '000000' : undefined),
    characterSpacing: preset ? 0 : undefined,
    shading: background ? { fill: background } : undefined,
    // docx 默认样式里带 Hyperlink 字符样式（蓝色 + 下划线）
    style: href ? 'Hyperlink' : undefined,
  })
  if (!href) return run
  return new ExternalHyperlink({ link: href, children: [run] })
}

function imageRun(node: JSONContent): ImageRun | null {
  const image = dataUrlToImage(node.attrs?.src ?? '')
  if (!image) return null
  const width = Math.min(225400, Math.max(1, Number(node.attrs?.width) || 320))
  const height = Math.min(225400, Math.max(1, Number(node.attrs?.height) || 200))
  return new ImageRun({ ...image, transformation: { width, height } })
}

function inlineChildren(content: JSONContent[] | undefined, role?: unknown): InlineChild[] {
  const out: InlineChild[] = []
  for (const node of content ?? []) {
    if (node.type === 'text') {
      out.push(textRunFor(node, role))
      continue
    }
    if (node.type === 'hardBreak') {
      out.push(new TextRun({ break: 1 }))
      continue
    }
    if (node.type === 'inlineImage' || node.type === 'image') {
      const run = imageRun(node)
      if (run) out.push(run)
      continue
    }
    if (node.content) out.push(...inlineChildren(node.content, role))
  }
  return out
}

function isAcademicHeading(role: unknown): boolean {
  return role === 'title' || role === 'h1' || role === 'h2' || role === 'h3'
}

function paragraphFromNode(node: JSONContent, list?: ListContext, indentTwip = 0, inTable = false): Paragraph {
  const role = node.attrs?.academicRole
  const preset = academicStyle(role)
  const heading = isAcademicHeading(role)
  const alignment = alignmentFor(node.attrs?.textAlign)
    ?? (role === 'title' ? AlignmentType.CENTER : role === 'body' ? AlignmentType.JUSTIFIED : undefined)
  const indentLevel = Number(node.attrs?.indent ?? 0)
  const lineHeight = Number.parseFloat(String(node.attrs?.lineHeight ?? preset?.line ?? ''))
  // 功能区缩进每级 2em（约 24pt = 480 twip）；列表自身已有编号缩进，不再叠加
  const blockIndent = !list && indentLevel > 0 ? indentLevel * 480 : 0
  // Word 以百分之一字符表示首行缩进。保留独立的段落左缩进。
  const em = Number(node.attrs?.firstLineIndent)
  const attrFirstLineChars = Number(node.attrs?.firstLineChars)
  const firstLineChars =
    Number.isFinite(attrFirstLineChars) && attrFirstLineChars > 0
      ? Math.round(attrFirstLineChars)
      : !inTable && !list && node.type === 'paragraph' && role === 'body'
          && Number.isFinite(em) && em > 0
        ? Math.round(em * 100)
        : undefined
  const left = indentTwip + blockIndent || undefined
  // 导入的 Word 行距/段距原值优先（保留 lineRule 与 twips）
  const wordLine = Number(node.attrs?.wordLine)
  const wordRule = String(node.attrs?.wordLineRule ?? 'auto')
  const spaceBefore = Number(node.attrs?.spaceBefore)
  const spaceAfter = Number(node.attrs?.spaceAfter)
  const spacing = Number.isFinite(wordLine) && wordLine > 0
    ? {
        line: Math.round(wordLine),
        lineRule:
          wordRule === 'exact'
            ? LineRuleType.EXACT
            : wordRule === 'atLeast'
              ? LineRuleType.AT_LEAST
              : LineRuleType.AUTO,
        ...(Number.isFinite(spaceBefore) && spaceBefore >= 0
          ? { before: Math.round(spaceBefore) }
          : preset
            ? { before: preset.before * 20 }
            : {}),
        ...(Number.isFinite(spaceAfter) && spaceAfter >= 0
          ? { after: Math.round(spaceAfter) }
          : preset
            ? { after: preset.after * 20 }
            : {}),
      }
    : Number.isFinite(lineHeight) && lineHeight > 0
      ? {
          line: Math.round(lineHeight * 240),
          lineRule: LineRuleType.AUTO,
          ...(preset ? { before: preset.before * 20, after: preset.after * 20 } : {}),
        }
      : undefined
  return new Paragraph({
    children: inlineChildren(node.content, role),
    ...(alignment ? { alignment } : {}),
    heading: role === 'title' ? HeadingLevel.TITLE : node.type === 'heading' ? headingFor(node.attrs?.level) : undefined,
    ...(list ? { numbering: { reference: list.reference, level: list.level } } : {}),
    indent: left || firstLineChars ? { left, firstLineChars } : undefined,
    ...(node.attrs?.keepNext === true || heading ? { keepNext: true } : {}),
    ...(node.attrs?.pageBreakBefore === true ? { pageBreakBefore: true } : {}),
    ...(heading ? { keepLines: true } : {}),
    ...(node.attrs?.widowControl === false || preset ? { widowControl: true } : {}),
    ...(spacing ? { spacing } : {}),
  })
}

function codeBlockParagraph(node: JSONContent): Paragraph {
  const text = (node.content ?? []).map((child) => child.text ?? '').join('')
  // 代码块的换行藏在 text 节点的 \n 里；Word 不认 <w:t> 内的换行，必须拆成带 break 的 run
  const lines = text.split('\n')
  return new Paragraph({
    children: lines.map(
      (line, index) =>
        new TextRun({
          text: line,
          font: 'Consolas',
          size: 20,
          break: index > 0 ? 1 : undefined,
        }),
    ),
    shading: { fill: 'F5F5F5' },
    spacing: { before: 120, after: 120 },
  })
}

function horizontalRuleParagraph(): Paragraph {
  return new Paragraph({
    border: {
      bottom: {
        color: 'CCCCCC',
        space: 1,
        style: BorderStyle.SINGLE,
        size: 6,
      },
    },
  })
}

function listItems(
  node: JSONContent,
  reference: string,
  level: number,
  quoteDepth = 0,
): BlockChild[] {
  const indentTwip = quoteDepth * QUOTE_INDENT
  const out: BlockChild[] = []
  for (const item of node.content ?? []) {
    for (const child of item.content ?? []) {
      if (child.type === 'paragraph') {
        out.push(paragraphFromNode(child, { reference, level }, indentTwip))
        continue
      }
      if (child.type === 'bulletList') {
        out.push(...listItems(child, BULLET_REFERENCE, level + 1, quoteDepth))
        continue
      }
      if (child.type === 'orderedList') {
        out.push(...listItems(child, NUMBER_REFERENCE, level + 1, quoteDepth))
        continue
      }
      // 列表项里也可能出现表格/代码块等块级节点，不能只保留 Paragraph。
      out.push(...blockNodes([child], { reference, level }, quoteDepth))
    }
  }
  return out
}

function tableFromNode(node: JSONContent): Table | null {
  const rows: TableRow[] = []
  for (const row of node.content ?? []) {
    const cells = row.content ?? []
    if (cells.length === 0) continue
    rows.push(
      new TableRow({
        children: cells.map((cell) => {
          const blocks = blockNodes(cell.content ?? [], undefined, 0, true)
          // 单元格必须以段落结尾；空单元格或嵌套表格结尾时补一个空段落
          if (blocks.length === 0) blocks.push(new Paragraph(''))
          else if (blocks[blocks.length - 1] instanceof Table) blocks.push(new Paragraph(''))
          return new TableCell({
            children: blocks,
            width: {
              size: Math.floor(100 / Math.max(1, cells.length)),
              type: WidthType.PERCENTAGE,
            },
            ...(() => {
              const background =
                typeof cell.attrs?.background === 'string'
                  ? cell.attrs.background.replace('#', '').toUpperCase()
                  : ''
              const fill = /^[0-9A-F]{6}$/.test(background)
                ? background
                : cell.type === 'tableHeader'
                  ? 'F5F5F5'
                  : ''
              return fill ? { shading: { fill } } : {}
            })(),
          })
        }),
      }),
    )
  }
  if (rows.length === 0) return null
  return new Table({
    rows,
    width: { size: 100, type: WidthType.PERCENTAGE },
  })
}

function blockNodes(
  content: JSONContent[] | undefined,
  list?: ListContext,
  quoteDepth = 0,
  inTable = false,
): BlockChild[] {
  const indentTwip = quoteDepth * QUOTE_INDENT
  const out: BlockChild[] = []
  for (const node of content ?? []) {
    switch (node.type) {
      case 'paragraph':
        out.push(paragraphFromNode(node, list, indentTwip, inTable))
        break
      case 'heading':
        out.push(paragraphFromNode(node, undefined, indentTwip))
        break
      case 'bulletList':
        out.push(...listItems(node, BULLET_REFERENCE, list ? list.level + 1 : 0, quoteDepth))
        break
      case 'orderedList':
        out.push(...listItems(node, NUMBER_REFERENCE, list ? list.level + 1 : 0, quoteDepth))
        break
      case 'blockquote':
        out.push(...blockNodes(node.content, list, quoteDepth + 1, inTable))
        break
      case 'codeBlock':
        out.push(codeBlockParagraph(node))
        break
      case 'horizontalRule':
        out.push(horizontalRuleParagraph())
        break
      case 'table': {
        const table = tableFromNode(node)
        if (table) out.push(table)
        break
      }
      case 'pageBreak':
        out.push(new Paragraph({ children: [new PageBreak()] }))
        break
      case 'image': {
        const image = imageRun(node)
        if (image) {
          const align = node.attrs?.align
          const alignment =
            align === 'center'
              ? AlignmentType.CENTER
              : align === 'right'
                ? AlignmentType.RIGHT
                : align === 'left'
                  ? AlignmentType.LEFT
                  : undefined
          out.push(
            new Paragraph({
              alignment,
              children: [image],
            }),
          )
        }
        break
      }
      default:
        if (node.content) out.push(...blockNodes(node.content, list, quoteDepth, inTable))
        break
    }
  }
  return out
}

/** 把 Tiptap 文档转换为 .docx Blob（浏览器可用） */
export async function buildDocxBlob(doc: OfficeDocDraft, setup: PageSetup = DEFAULT_PAGE_SETUP): Promise<Blob> {
  const title = doc.title.trim() || '未命名文档'
  const blocks = doc.content.content ?? []
  const children = blockNodes(blocks)
  if (!blocks.some(node => node.attrs?.academicRole === 'title')) {
    const academic = blocks.some(node => academicStyle(node.attrs?.academicRole))
    children.unshift(academic
      ? paragraphFromNode({
          type: 'heading',
          attrs: { academicRole: 'title', textAlign: 'center' },
          content: [{ type: 'text', text: title }],
        })
      : new Paragraph({ text: title, heading: HeadingLevel.TITLE }))
  }
  const docxDocument = new Document({
    numbering: { config: NUMBERING_CONFIG },
    sections: [
      {
        ...(doc.headerText?.trim()
          ? {
              headers: {
                default: new Header({
                  children: doc.headerText
                    .split('\n')
                    .map((line) => new Paragraph({ text: line, alignment: AlignmentType.CENTER })),
                }),
              },
            }
          : {}),
        ...(doc.footerText?.trim()
          ? {
              footers: {
                default: new Footer({
                  children: doc.footerText
                    .split('\n')
                    .map((line) => new Paragraph({ text: line, alignment: AlignmentType.CENTER })),
                }),
              },
            }
          : {}),
        properties: {
          page: {
            size: {
              orientation:
                setup.orientation === 'landscape'
                  ? PageOrientation.LANDSCAPE
                  : PageOrientation.PORTRAIT,
              // PageSetup 已按方向存储实际宽高，docx 在横向时会自行交换一次。
              width: setup.orientation === 'landscape' ? setup.heightTwips : setup.widthTwips,
              height: setup.orientation === 'landscape' ? setup.widthTwips : setup.heightTwips,
            },
            margin: {
              top: setup.marginTop,
              right: setup.marginRight,
              bottom: setup.marginBottom,
              left: setup.marginLeft,
            },
          },
        },
        children,
      },
    ],
  })
  return Packer.toBlob(docxDocument)
}

/** 浏览器端下载 Blob；调用方负责传入已清洗的文件名 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 从文档标题生成安全的 .docx 文件名 */
export function docxFilename(title: string): string {
  const safe = (title.trim() || '未命名文档').replace(/[\\/:*?"<>|]/g, '_')
  return `${safe}.docx`
}
