// OOXML 文档工具服务：inspect / patch 的唯一 invoke 入口。
// 浏览器 dev 没有 Tauri，返回明确的不可用错误（该工具依赖本地 docx 文件路径）。
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { isTauri } from '../utils/isTauri'

export interface OoxmlBlock {
  index: number
  kind: 'paragraph' | 'heading' | 'table' | 'other' | string
  styleId: string | null
  text: string
  font: string | null
  sizePt: number | null
  bold: boolean
  headingLevel: number | null
  /** 表格块：行数/列数；是否含合并单元格（合并表格暂不支持结构补丁） */
  rows: number | null
  cols: number | null
  merged: boolean
  /** 表格块：单元格文本矩阵（与行列一一对应） */
  cells?: string[][] | null
  /** 表格块：单元格底纹（RRGGBB，无则 null） */
  cellFills?: Array<Array<string | null>> | null
  /** 段落布局（样式继承解析后）：Word 原始行距/段距/首行缩进/分页控制 */
  wordLine?: number | null
  wordLineRule?: string | null
  spaceBefore?: number | null
  spaceAfter?: number | null
  firstLineChars?: number | null
  firstLineTwips?: number | null
  keepNext?: boolean | null
  pageBreakBefore?: boolean | null
  widowControl?: boolean | null
}

/** 页眉/页脚里的顶层段落（可直接改文字） */
export interface OoxmlPartParagraph {
  /** part 名，例如 word/header1.xml */
  part: string
  /** 该 part 根元素下第几个块（与 set_part_text 的 index 一致） */
  index: number
  text: string
}

/** 包内图片 part（可直接整体替换） */
export interface OoxmlImage {
  part: string
  size: number
  extension: string
  /** 正文里是否还有 drawing 引用它 */
  used: boolean
}

/** 批注段落（可直接改文字） */
export interface OoxmlCommentParagraph {
  id: string
  author: string | null
  index: number
  text: string
}

/** 脚注/尾注段落（可直接改文字） */
export interface OoxmlNoteParagraph {
  kind: 'footnote' | 'endnote' | string
  /** Word 脚注 id */
  id: string
  index: number
  text: string
}

export interface OoxmlStyle {  id: string
  name: string | null
  basedOn: string | null
  font: string | null
  sizePt: number | null
  themeFont: boolean
}

export interface OoxmlInspect {
  blocks: OoxmlBlock[]
  styles: OoxmlStyle[]
  defaultFont: string | null
  defaultSizePt: number | null
  hasHeader: boolean
  hasFooter: boolean
  comments: number
  revisions: number
  sections: number
  /** 页眉/页脚里的顶层段落 */
  headerParagraphs: OoxmlPartParagraph[]
  footerParagraphs: OoxmlPartParagraph[]
  /** 脚注/尾注段落（不含分隔符） */
  notes: OoxmlNoteParagraph[]
  /** 批注段落（word/comments.xml） */
  commentParagraphs: OoxmlCommentParagraph[]
  /** 包内图片（word/media/*） */
  images: OoxmlImage[]
  /** docProps/app.xml 中 Word 保存时记录的页数（校验分页用） */
  expectedPages?: number | null
  preservedParts: string[]
}

export interface OoxmlPatchReport {
  outputPath: string
  changedParts: string[]
  summaries: string[]
}

export interface OoxmlFormatOp {
  op:
    | 'set_style_font'
    | 'set_paragraph_font'
    | 'set_paragraph_text'
    | 'insert_table_row'
    | 'delete_table_row'
    | 'insert_table_column'
    | 'delete_table_column'
    | 'set_cell_text'
    | 'set_cell_shading'
    | 'merge_table_cells'
    | 'split_table_cell'
    | 'set_part_text'
    | 'set_note_text'
    | 'replace_image'
    | 'insert_image'
    | 'delete_image'
    | 'set_image_size'
    | 'accept_revisions'
    | 'reject_revisions'
  styleId?: string
  index?: number
  font?: string
  sizePt?: number
  text?: string
  includeDirect?: boolean
  /** 表格操作：行/列下标（从 0 开始） */
  row?: number
  col?: number
  /** merge_table_cells：合并区域的行数/列数 */
  rows?: number
  cols?: number
  /** 插入位置，默认 after */
  position?: 'before' | 'after'
  /** set_part_text：页眉/页脚 part 名 */
  part?: string
  /** set_note_text：footnote | endnote | comment */
  noteKind?: 'footnote' | 'endnote' | 'comment'
  /** set_note_text：Word 脚注 id */
  noteId?: string
  /** replace_image：新图片的 base64（与 part 扩展名一致） */
  dataBase64?: string
  /** insert_image：扩展名与可选显示尺寸（EMU） */
  extension?: string
  widthEmu?: number
  heightEmu?: number
  /** set_cell_shading：底纹 RRGGBB；空字符串表示清除 */
  fill?: string
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

export const officeOoxml = {
  /** 选择一个本地 docx（桌面端）；取消返回 null。 */
  async pickDocx(): Promise<string | null> {
    if (!isTauri()) throw new Error('OOXML 工具需要在桌面端使用')
    const selected = await open({
      multiple: false,
      filters: [{ name: 'Word 文档', extensions: ['docx', 'docm', 'dotx'] }],
    })
    return typeof selected === 'string' ? selected : null
  },

  async inspect(path: string): Promise<OoxmlInspect> {
    if (!isTauri()) throw new Error('OOXML 工具需要在桌面端使用')
    return invoke<OoxmlInspect>('ooxml_inspect', { path })
  },

  /** 解析内存里的 docx（草稿重放补丁用）。 */
  async inspectBytes(bytes: Uint8Array): Promise<OoxmlInspect> {
    if (!isTauri()) throw new Error('OOXML 工具需要在桌面端使用')
    return invoke<OoxmlInspect>('ooxml_inspect_bytes', { bytes: Array.from(bytes) })
  },

  /** 把补丁应用到源文件，直接返回新 docx 字节（不落盘）。 */
  async patchBytes(path: string, ops: OoxmlFormatOp[]): Promise<Uint8Array> {
    if (!isTauri()) throw new Error('OOXML 工具需要在桌面端使用')
    const data = await invoke<number[]>('ooxml_patch_bytes', { path, ops })
    return new Uint8Array(data)
  },

  /** 选一张同格式图片（取消返回 null）。 */
  async pickImage(extension: string): Promise<string | null> {
    if (!isTauri()) throw new Error('OOXML 工具需要在桌面端使用')
    const ext = extension.toLowerCase() === 'jpeg' ? 'jpg' : extension.toLowerCase()
    const selected = await open({
      multiple: false,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    })
    return typeof selected === 'string' ? selected : null
  },

  /** 选任意支持的图片（插入图片用；取消返回 null）。 */
  async pickImageFile(): Promise<string | null> {
    if (!isTauri()) throw new Error('OOXML 工具需要在桌面端使用')
    const selected = await open({
      multiple: false,
      filters: [
        {
          name: '图片',
          extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'tif', 'tiff', 'svg', 'webp', 'emf', 'wmf'],
        },
      ],
    })
    return typeof selected === 'string' ? selected : null
  },

  /** 读本地文件并编码成 base64（图片替换用）。 */
  async readBase64(path: string): Promise<string> {
    if (!isTauri()) throw new Error('OOXML 工具需要在桌面端使用')
    const bytes = await invoke<number[]>('fs_read_binary', { path })
    return bytesToBase64(new Uint8Array(bytes))
  },

  async patch(path: string, ops: OoxmlFormatOp[], outPath?: string): Promise<OoxmlPatchReport> {
    if (!isTauri()) throw new Error('OOXML 工具需要在桌面端使用')
    return invoke<OoxmlPatchReport>('ooxml_patch_format', {
      path,
      ops,
      outPath: outPath ?? null,
    })
  },
}
