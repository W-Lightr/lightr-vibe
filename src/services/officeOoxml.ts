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
}

export interface OoxmlStyle {
  id: string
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
    | 'merge_table_cells'
    | 'split_table_cell'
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

  async patch(path: string, ops: OoxmlFormatOp[], outPath?: string): Promise<OoxmlPatchReport> {
    if (!isTauri()) throw new Error('OOXML 工具需要在桌面端使用')
    return invoke<OoxmlPatchReport>('ooxml_patch_format', {
      path,
      ops,
      outPath: outPath ?? null,
    })
  },
}
