import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import type { JSONContent } from '@tiptap/core'
import { isTauri } from '../utils/isTauri'
import type { OoxmlInspect } from './officeOoxml'
import { DEFAULT_PAGE_SETUP } from './officeDocx'
import type { importDocx } from './officeDocxImport'
import type { ImportedSheet } from './officeSheetImport'
import type { ImportedSlides } from './officeSlideImport'

export type ImportedDocx = Awaited<ReturnType<typeof importDocx>> & {
  title: string
  /** 原始文件绝对路径（桌面端）；后续 OOXML 补丁保存用 */
  sourcePath?: string
  inspectionError?: string
  /** 导入时的块文本（按顶层段落/标题顺序），用于判断是否只有格式改动 */
  blockTexts?: string[]
  /** 导入时每块的生效字体/字号，用于判断格式是否被改过 */
  blockFormats?: Array<{ font: string | null; sizePt: number | null }>
  /** 导入时文档里的表格块下标（检测表格被删除等结构改动） */
  blockTables?: number[]
  /** 页眉/页脚文本与段落定位（编辑器实时显示、保真补丁用） */
  headerText?: string
  footerText?: string
  headerParagraphs?: Array<{ part: string; index: number; text: string }>
  footerParagraphs?: Array<{ part: string; index: number; text: string }>
  /** 待写入源文件的 docx 级补丁（脚注/批注/修订） */
  sourceOps?: import('./officeOoxml').OoxmlFormatOp[]
  /** 只读预览：脚注/尾注、批注 */
  notePreview?: Array<{ kind: string; id: string; index: number; text: string }>
  commentPreview?: Array<{ id: string; author: string | null; index: number; text: string }>
  /** docProps/app.xml 里 Word 保存时记录的页数（校验分页用） */
  expectedPages?: number
}
export type ImportedOfficeFile =
  | { kind: 'doc'; title: string; data: ImportedDocx }
  | { kind: 'sheet'; title: string; data: ImportedSheet }
  | { kind: 'slide'; title: string; data: ImportedSlides }

const docs = ['docx', 'docm', 'dotx', 'dotm']
const sheets = ['xlsx', 'xls', 'xlsm', 'xlsb', 'xlt', 'xltx', 'xltm', 'ods', 'ots', 'fods', 'csv', 'tsv', 'et', 'ett']
const slides = ['pptx', 'pptm', 'potx', 'potm', 'ppsx', 'ppsm']
const textFiles = ['txt', 'md', 'markdown']
const legacyDocs = ['doc', 'dot', 'odt', 'ott', 'rtf', 'wps', 'wpt', 'pdf', 'epub']
const legacySlides = ['ppt', 'pot', 'pps', 'odp', 'otp', 'dps', 'dpt']
const filters = [
  { name: '文档', extensions: [...docs, ...legacyDocs, ...textFiles] },
  { name: '工作簿', extensions: sheets },
  { name: '演示文稿', extensions: [...slides, ...legacySlides] },
]
const extensions = filters.flatMap(group => group.extensions)

function readText(bytes: ArrayBuffer): string {
  const bom = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 2))
  if (bom[0] === 255 && bom[1] === 254) return new TextDecoder('utf-16le').decode(bytes)
  if (bom[0] === 254 && bom[1] === 255) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}

/** 仅解析文字和标题，避免将外部文档里的 HTML、远程资源或脚本直接加载到编辑器。 */
function textDocument(title: string, text: string, markdown: boolean): ImportedOfficeFile {
  if (!text.trim() || text.includes('\0')) throw new Error('未找到可编辑的文本内容')
  const content: JSONContent[] = text.split(/\r\n?|\n/).map(line => {
    const heading = markdown && /^(#{1,6})\s+(.+)$/.exec(line)
    return {
      ...(heading ? { type: 'heading', attrs: { level: Math.min(3, heading[1].length) } } : { type: 'paragraph' }),
      content: line ? [{ type: 'text', text: heading ? heading[2] : line }] : [],
    }
  })
  return { kind: 'doc', title, data: {
    title, pageSetup: { ...DEFAULT_PAGE_SETUP }, content: { type: 'doc', content }, skipped: [],
  } }
}

function pickInBrowser(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = [...docs, ...sheets, ...slides, ...textFiles].map(ext => '.' + ext).join(',')
    input.hidden = true
    const finish = (file: File | null) => {
      input.remove()
      resolve(file)
    }
    input.onchange = () => finish(input.files?.[0] ?? null)
    input.oncancel = () => finish(null)
    document.body.appendChild(input)
    input.click()
  })
}

export async function openOfficeFile(path?: string): Promise<(ImportedOfficeFile & { path?: string }) | null> {
  if (path && !isTauri()) throw new Error('请在桌面端打开本地路径')
  const selected = path ?? (isTauri()
    ? await open({ multiple: false, filters: [{ name: '所有支持的文件', extensions }, ...filters] })
    : await pickInBrowser())
  if (!selected) return null
  const loaded = await parseOfficeFile(selected)
  return typeof selected === 'string' ? { ...loaded, path: selected } : loaded
}

async function parseOfficeFile(selected: string | File): Promise<ImportedOfficeFile> {
  const name = typeof selected === 'string' ? selected.split(/[\\/]/).pop() ?? '' : selected.name
  const dot = name.lastIndexOf('.')
  const ext = name.slice(dot + 1).toLowerCase()
  if (dot < 0 || !extensions.includes(ext)) throw new Error('不支持此文件格式')
  const title = name.slice(0, dot) || '导入文件'

  // 旧版二进制文件只由桌面端本地转换器处理，不交给系统关联程序。
  if (legacyDocs.includes(ext) || legacySlides.includes(ext)) {
    if (typeof selected !== 'string') throw new Error('该格式需在桌面版中导入')
    const text = await invoke<string>('office_extract_text', { path: selected })
    if (legacySlides.includes(ext)) {
      const { slidesFromText } = await import('./officeSlideImport')
      return { kind: 'slide', title, data: slidesFromText(text) }
    }
    const doc = textDocument(title, text, true)
    doc.data.skipped = ['原始版式与非文字内容']
    return doc
  }

  const file = typeof selected === 'string'
    ? new Blob([new Uint8Array(await invoke<number[]>('fs_read_binary', { path: selected }))])
    : selected
  if (!file.size) throw new Error('文件为空')
  if (textFiles.includes(ext)) return textDocument(title, readText(await file.arrayBuffer()), ext !== 'txt')
  if (sheets.includes(ext)) {
    const { importSheet } = await import('./officeSheetImport')
    return { kind: 'sheet', title, data: await importSheet(file, ext) }
  }
  if (slides.includes(ext)) {
    const { importSlides } = await import('./officeSlideImport')
    return { kind: 'slide', title, data: await importSlides(file) }
  }
  const { importDocx } = await import('./officeDocxImport')
  const parsed = await importDocx(file)
  if (ext.endsWith('m')) parsed.skipped.push('宏')
  // 桌面端：用 OOXML 检查结果标注块（原件字体/样式/块下标），并保留原路径。
  let inspectionError: string | undefined
  if (isTauri() && typeof selected === 'string') {
    try {
      const { annotateContentWithOoxml } = await import('./officeOoxmlImport')
      const inspect = await invoke<OoxmlInspect>('ooxml_inspect', { path: selected })
      const annotation = annotateContentWithOoxml(parsed.content, inspect)
      const headerParagraphs = inspect.headerParagraphs ?? []
      const footerParagraphs = inspect.footerParagraphs ?? []
      return {
        kind: 'doc',
        title,
        data: {
          title,
          ...parsed,
          sourcePath: selected,
          blockTexts: annotation.texts,
          blockFormats: annotation.formats,
          blockTables: annotation.tables,
          headerParagraphs,
          footerParagraphs,
          headerText: headerParagraphs.map((item) => item.text).join('\n'),
          footerText: footerParagraphs.map((item) => item.text).join('\n'),
          expectedPages: inspect.expectedPages ?? undefined,
          notePreview: (inspect.notes ?? []).map((item) => ({
            kind: item.kind,
            id: item.id,
            index: item.index,
            text: item.text,
          })),
          commentPreview: (inspect.commentParagraphs ?? []).map((item) => ({
            id: item.id,
            author: item.author,
            index: item.index,
            text: item.text,
          })),
        },
      }
    } catch (error) {
      // OOXML 检查是增强路径：失败时退回旧导入，不阻断打开。
      inspectionError = `OOXML 信息读取失败：${error instanceof Error ? error.message : String(error)}`
    }
  }
  return {
    kind: 'doc',
    title,
    data: { title, ...parsed, inspectionError, sourcePath: typeof selected === 'string' ? selected : undefined },
  }
}
