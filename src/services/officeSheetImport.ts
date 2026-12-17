import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/presets'
import * as XLSX from 'xlsx'

export interface ImportedSheet {
  workbook: Pick<IWorkbookData, 'sheets' | 'sheetOrder'>
  skipped?: string[]
}

function delimitedText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}

function readCell(cell: XLSX.CellObject): ICellData {
  const result: ICellData = {}
  if (cell.f) result.f = '=' + cell.f
  if (cell.t === 'e') result.v = cell.w || '#ERROR!'
  else if (cell.v != null) result.v = cell.v instanceof Date ? cell.v.toISOString() : cell.v
  if (cell.z && cell.z !== 'General') result.s = { n: { pattern: String(cell.z) } }
  return result
}

export async function importSheet(file: Blob, extension: string): Promise<ImportedSheet> {
  const ext = extension.toLowerCase().replace(/^\./, '')
  const text = ext === 'csv' || ext === 'tsv'
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!bytes.length) throw new Error('表格文件为空')
  // SheetJS 会把损坏的二进制文件当作 CSV，先校验容器特征。
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b
  const compound = bytes[0] === 0xd0 && bytes[1] === 0xcf
  const legacy = ['xls', 'xlt', 'et', 'ett', 'fods'].includes(ext)
  if (!text && !zip && !compound && !(legacy && (bytes[0] === 9 || /^\s*</.test(delimitedText(bytes.slice(0, 256)))))) {
    throw new Error('无法识别工作簿格式，文件可能损坏或加密')
  }
  const source = text
    ? XLSX.read(delimitedText(bytes), { type: 'string', raw: true, FS: ext === 'tsv' ? '\t' : undefined })
    : XLSX.read(bytes, { type: 'array', cellFormula: true, cellNF: true })
  if (!source.SheetNames.length) throw new Error('文件中没有可读取的工作表')
  const sheets: IWorkbookData['sheets'] = {}
  const sheetOrder: string[] = []
  for (const [index, name] of source.SheetNames.entries()) {
    const sourceSheet = source.Sheets[name]
    if (!sourceSheet) throw new Error('无法读取工作表：' + name)
    const id = 'sheet-' + index
    const cellData: IWorksheetData['cellData'] = {}
    let rows = 1
    let cols = 1
    for (const address of Object.keys(sourceSheet)) {
      if (!/^[A-Z]+[1-9]\d*$/.test(address)) continue
      const { r, c } = XLSX.utils.decode_cell(address)
      const value = sourceSheet[address]
      if (value.v == null && !value.f) continue
      rows = Math.max(rows, r + 1)
      cols = Math.max(cols, c + 1)
      // Office Agent 同步需要稠密二维矩阵，不能按极远的孤立单元格分配内存。
      if (rows * cols > 2_000_000 || cols > 16384) {
        throw new Error('工作表“' + name + '”的数据范围过大，请拆分后重新打开')
      }
      cellData[r] ??= {}
      cellData[r][c] = readCell(value)
    }
    const mergeData = (sourceSheet['!merges'] ?? []).map(({ s, e }) => ({
      startRow: s.r, startColumn: s.c, endRow: e.r, endColumn: e.c,
    }))
    sheets[id] = {
      id, name, cellData, mergeData,
      hidden: source.Workbook?.Sheets?.[index]?.Hidden ?? 0,
      rowCount: Math.max(1000, rows),
      columnCount: Math.max(26, cols),
    }
    sheetOrder.push(id)
  }
  return {
    workbook: { sheets, sheetOrder },
    skipped: text ? [] : ['复杂样式、图表及宏不会保留，请另存为新文件'],
  }
}

/** 从工作簿快照逐表导出，保留公式和稀疏单元格的原始位置。 */
export function exportSheetData(book: IWorkbookData): ArrayBuffer {
  const output = XLSX.utils.book_new()
  for (const id of book.sheetOrder) {
    const sheet = book.sheets[id]
    const target: XLSX.WorkSheet = {}
    const end = { r: 0, c: 0 }
    for (const [row, cells] of Object.entries(sheet.cellData ?? {})) {
      for (const [col, cell] of Object.entries<ICellData>(cells)) {
        if (cell.v == null && !cell.f && !cell.p) continue
        const value = cell.v ?? cell.p?.body?.dataStream?.trimEnd()
        const style = typeof cell.s === 'string' ? book.styles[cell.s] : cell.s
        const address = { r: Number(row), c: Number(col) }
        end.r = Math.max(end.r, address.r)
        end.c = Math.max(end.c, address.c)
        target[XLSX.utils.encode_cell(address)] = {
          t: typeof value === 'number' || value == null ? 'n' : typeof value === 'boolean' ? 'b' : 's',
          v: value,
          f: cell.f?.replace(/^=/, ''),
          z: style?.n?.pattern,
        }
      }
    }
    target['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: end })
    target['!merges'] = sheet.mergeData?.map(range => ({
      s: { r: range.startRow, c: range.startColumn },
      e: { r: range.endRow, c: range.endColumn },
    }))
    XLSX.utils.book_append_sheet(output, target, sheet.name)
    if (sheet.hidden) XLSX.utils.book_set_sheet_visibility(output, output.SheetNames.length - 1, sheet.hidden)
  }
  return XLSX.write(output, { bookType: 'xlsx', type: 'array' })
}
