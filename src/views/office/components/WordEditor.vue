<script setup lang="ts">
// Word 编辑器：Office 风格功能区 + A4 纸张画布 + 左侧 AI 起草面板。
// why: Tiptap JSON 是唯一内容模型；功能区只暴露真实可用的命令，
// 纸张/缩放/页码只是视图层，不改文档数据。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { Placeholder } from '@tiptap/extensions'
import TextAlign from '@tiptap/extension-text-align'
import { TableKit } from '@tiptap/extension-table'
import { TextStyleKit } from '@tiptap/extension-text-style'
import Superscript from '@tiptap/extension-superscript'
import Subscript from '@tiptap/extension-subscript'
import { NodeSelection } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'
import { BlockImage, InlineImage, imageBaseline, imagePatches, normalizeImages } from '../editor/WordImages'
import { useAppearance } from '../../../composables/useAppearance'
import { Moon, Sun, ZoomIn, ZoomOut, MessageSquareText } from 'lucide-vue-next'
import type { JSONContent, Editor } from '@tiptap/core'
import { buildDocxBlob, docxFilename, DEFAULT_PAGE_SETUP, twipsToPx } from '../../../services/officeDocx'
import { officeOoxml, type OoxmlFormatOp } from '../../../services/officeOoxml'
import { saveBlob } from '../../../services/fileSave'
import type { ImportedDocx } from '../../../services/openOfficeFile'
import { openImage } from '../../../services/openImage'
import {
  onOfficeDocumentUpdated,
  registerOfficeDocument,
  updateOfficeDocument,
  type OfficeDocumentSnapshot,
} from '../../../services/officeService'
import type { OfficeDocDraft, PageSetup } from '../../../types/office'
import { isListed, touchRecent } from '../../../services/officeRecent'
import { writeWordDraft } from '../../../services/officeDrafts'
import { Indent } from '../editor/Indent'
import { AcademicFormat } from '../editor/AcademicFormat'
import { BlockLineHeight } from '../editor/LineHeight'
import { PageBreak } from '../editor/PageBreak'
import { EditorShortcuts } from '../editor/EditorShortcuts'
import { FindHighlight } from '../editor/FindHighlight'
import { PagedLayout } from '../editor/PagedLayout'
import WordRibbon from './WordRibbon.vue'
import WordNotesPanel from './WordNotesPanel.vue'
import WordFindPanel from './WordFindPanel.vue'
import WordRuler from './WordRuler.vue'
import WordPageSetup from './WordPageSetup.vue'
import OfficeAiPanel from './OfficeAiPanel.vue'
import WordSelectionBubble from './WordSelectionBubble.vue'
import { applySelectionResult, type SelectionEditRequest } from './selectionEdit'

type SaveState = 'idle' | 'saving' | 'saved'

const title = defineModel<string>('title', { default: '未命名文档' })
const emit = defineEmits<{ home: []; import: [] }>()
/** 首页「打开本地文件」导入的结果：挂载时消费一次，避免重复导入 */
const { isDark } = useAppearance()
const whitePaper = ref(false)
const paperLabel = computed(() => whitePaper.value ? '切换到深色纸张' : '切换到白色纸张')

const props = defineProps<{ docId: string; active: boolean; draft?: OfficeDocDraft; initialImport?: ImportedDocx | null }>()

/** Agent 用文档 id 定位当前文档，多文档下必须逐文档区分 */
const OFFICE_DOC_ID = `office-doc-${props.docId}`

const message = useMessage()
const initialDraft = props.draft
if (initialDraft) title.value = initialDraft.title
else if (!title.value) title.value = '未命名文档'
if (props.initialImport) title.value = props.initialImport.title

/** 页面几何由 setup 推导；旧草稿没有 setup 时用 A4 默认值 */
const pageSetup = ref<PageSetup>({
  ...DEFAULT_PAGE_SETUP,
  ...(props.initialImport?.pageSetup ?? initialDraft?.pageSetup ?? {}),
})
const pageSetupOpen = ref(false)
/** v2 草稿：docx 来源与导入基线；重新打开后仍能做补丁导出 */
const ooxmlSourcePath = ref(props.initialImport?.sourcePath ?? initialDraft?.sourcePath ?? '')
const ooxmlBlockTexts = ref<string[] | undefined>(
  props.initialImport?.blockTexts ?? initialDraft?.blockTexts,
)
const ooxmlBlockFormats = ref<Array<{ font: string | null; sizePt: number | null }> | undefined>(
  props.initialImport?.blockFormats ?? initialDraft?.blockFormats,
)
/** 导入时文档里的表格块下标：用来判断“表格被删掉” */
const ooxmlBlockTables = ref<number[] | undefined>(
  props.initialImport?.blockTables ?? initialDraft?.blockTables,
)
/** 页眉/页脚文本：来自导入的 docx，可由 AI 修改并实时渲染 */
const headerText = ref(props.initialImport?.headerText ?? initialDraft?.headerText ?? '')
const footerText = ref(props.initialImport?.footerText ?? initialDraft?.footerText ?? '')
const headerBaseline = ref(props.initialImport?.headerText ?? initialDraft?.headerText ?? '')
const footerBaseline = ref(props.initialImport?.footerText ?? initialDraft?.footerText ?? '')
const headerParagraphs = ref(
  props.initialImport?.headerParagraphs ?? initialDraft?.headerParagraphs ?? [],
)
const footerParagraphs = ref(
  props.initialImport?.footerParagraphs ?? initialDraft?.footerParagraphs ?? [],
)
/** 待写入源 docx 的补丁（脚注/批注/修订/页眉页脚 part），导出保真副本时统一应用 */
const sourceOps = ref<OoxmlFormatOp[]>(
  props.initialImport?.sourceOps ?? initialDraft?.sourceOps ?? [],
)
/** 脚注/批注只读预览 */
const notePreview = ref(props.initialImport?.notePreview ?? initialDraft?.notePreview ?? [])
const commentPreview = ref(
  props.initialImport?.commentPreview ?? initialDraft?.commentPreview ?? [],
)
const showNotes = ref(false)
/** Word 原稿记录的页数（docProps/app.xml），用于校验我们的分页 */
const expectedPages = ref<number | undefined>(
  props.initialImport?.expectedPages ?? initialDraft?.expectedPages,
)

const paperWidthPx = computed(() => twipsToPx(pageSetup.value.widthTwips))
const paperHeightPx = computed(() => twipsToPx(pageSetup.value.heightTwips))
const pagePadding = computed(() => {
  const { marginTop, marginRight, marginBottom, marginLeft } = pageSetup.value
  return [marginTop, marginRight, marginBottom, marginLeft].map(twipsToPx).map(px => `${px}px`).join(' ')
})
const contentHeightPx = computed(() =>
  Math.max(400, paperHeightPx.value - twipsToPx(pageSetup.value.marginTop + pageSetup.value.marginBottom)),
)
/** 页间分割线厚度（像素）：页卡片之间露出的画布底色 */
const PAGE_DIVIDER_PX = 16
/** 页间隔 = 上页边距 + 下页边距 + 分割线：保证每页都有自己的页边距 */
const pageGapPx = computed(
  () => twipsToPx(pageSetup.value.marginTop + pageSetup.value.marginBottom) + PAGE_DIVIDER_PX,
)
const currentIndent = computed(() => {
  void transactionTick.value
  return Number(editor.value?.getAttributes('paragraph')?.indent ?? 0)
})

const saveState = ref<SaveState>('idle')
const exporting = ref(false)
/** 导入状态：避免重复弹对话框 */
/** 自动保存开关：关闭后只标记未保存，由快速访问区的保存按钮手动落盘 */
const autosave = ref(true)
const showMarks = ref(false)
/** 标尺与页面设置 */
const showRuler = ref(true)
/** 查找面板：Ctrl+F 打开，Esc 关闭；与 AI 面板互不干扰 */
const findOpen = ref(false)
/** Tiptap 事务计数：功能区激活态与字数需要在每次选区/文档变化后重新渲染 */
const transactionTick = ref(0)
const zoom = ref(100)
const sheetRef = ref<HTMLElement | null>(null)
const totalPages = ref(1)
const currentPage = ref(1)
const canvasRef = ref<HTMLDivElement | null>(null)
let saveTimer: ReturnType<typeof setTimeout> | null = null
let dirty = false
const fileChanged = ref(false)
let disposed = false
let unlistenDocument: (() => void) | null = null

// 卸载钩子按注册顺序执行：先补写草稿，useEditor 内部钩子随后销毁编辑器实例，
// 否则 flushDraft 拿到的已是销毁后的 editor。
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('beforeunload', flushDraft)
  window.removeEventListener('keydown', onGlobalKeydown)
  unlistenDocument?.()
  unlistenDocument = null
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  flushDraft()
})

const initialContent = props.initialImport?.content ?? initialDraft?.content
const originalImages = props.initialImport ? imageBaseline(props.initialImport.content)
  : initialDraft?.imageBaseline ?? (initialContent ? imageBaseline(initialContent) : [])
const editor = useEditor({
  content: initialContent ? normalizeImages(initialContent) : '',
  extensions: [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      // 编辑态下点击链接不应跳转（Tauri 窗口里会直接导航走）
      link: { openOnClick: false },
    }),
    Placeholder.configure({ placeholder: '开始写作，或让 Lightr Agent 帮你起草…' }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    TableKit.configure({ table: { resizable: true } }),
    // 字体 / 字号 / 文字颜色 / 高亮挂在 textStyle mark 上；
    // 行距改用下面的 BlockLineHeight（内置实现只作用于行内 span）。
    TextStyleKit.configure({
      lineHeight: false,
    }),
    Superscript,
    Subscript,
    BlockImage,
    InlineImage,
    Indent,
    AcademicFormat,
    BlockLineHeight,
    PageBreak,
    EditorShortcuts,
    FindHighlight,
    PagedLayout,
  ],
  editorProps: {
    attributes: {
      class: 'doc-editor min-h-[560px] text-body text-neutral-800 outline-none',
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': '文档正文',
      spellcheck: 'false',
    },
  },
  onCreate: ({ editor: created }) => {
    // 编辑器就绪即注册，保证 Office AI 面板首次发送时 session/new 能注入 office MCP。
    void registerOfficeDocument(OFFICE_DOC_ID, title.value, created.getJSON(), { ...pageSetup.value }, headerText.value, footerText.value, sourceOps.value).catch(
      () => undefined,
    )
    // 草稿带补丁栈时，优先按原文件重放（恢复成 docx 真相）
    void replayDraftStack(created)
    created.commands.updatePageLayout({ pageHeight: contentHeightPx.value, gap: pageGapPx.value })
  },
  onTransaction: () => {
    transactionTick.value += 1
  },
  onUpdate: () => {
    scheduleSave()
  },
})

const wordCount = computed(() => {
  // getText() 不是响应式的，依赖事务计数才能在输入后重新计算
  void transactionTick.value
  const text = editor.value?.getText() ?? ''
  return text.replace(/\s/g, '').length
})

const saveLabel = computed(() => {
  if (props.initialImport) return fileChanged.value ? '未保存' : '本地文件'
  if (saveState.value === 'saving') return '保存中…'
  if (saveState.value === 'saved') return isListed(props.docId) ? '已保存' : '已暂存草稿'
  return dirty ? '未保存' : '本地草稿'
})

/** 按纸张内容高度估算页数；缩放只影响视觉，量测时换算回布局像素 */
function measurePages(): void {
  const dom = editor.value?.view.dom
  if (!dom) return
  // 页数 = 页间隔（PagedLayout 插入的 widget）数量 + 1
  const pages = Math.max(1, dom.querySelectorAll('.page-gap:not(.parallel-gap)').length + 1)
  totalPages.value = pages
  if (currentPage.value > totalPages.value) currentPage.value = totalPages.value
}

function handleCanvasScroll(): void {
  const el = canvasRef.value
  if (!el) return
  const pageHeight = (contentHeightPx.value + pageGapPx.value) * (zoom.value / 100)
  const page = 1 + Math.floor(el.scrollTop / pageHeight)
  currentPage.value = Math.min(Math.max(1, page), totalPages.value)
}

async function handleCanvasWheel(event: WheelEvent): Promise<void> {
  const canvas = canvasRef.value
  const sheet = sheetRef.value
  if (!canvas || !sheet || !event.deltaY) return
  const next = Math.min(200, Math.max(50, zoom.value + (event.deltaY < 0 ? 10 : -10)))
  if (next === zoom.value) return

  // 以纸张为参照，缩放后补偿居中边距变化，让鼠标指向的内容保持原位。
  const before = sheet.getBoundingClientRect()
  const ratio = next / zoom.value
  zoom.value = next
  await nextTick()
  const after = sheet.getBoundingClientRect()
  canvas.scrollLeft += after.left + (event.clientX - before.left) * ratio - event.clientX
  canvas.scrollTop += after.top + (event.clientY - before.top) * ratio - event.clientY
  handleCanvasScroll()
}

watch(zoom, async () => {
  await nextTick()
  measurePages()
})

watch([transactionTick, pageSetup], async () => {
  await nextTick()
  measurePages()
})

watch([contentHeightPx, pageGapPx], ([height, gap]) => {
  editor.value?.commands.updatePageLayout({ pageHeight: height, gap })
})

let revision = 0
async function persistDraft(): Promise<boolean> {
  const current = editor.value
  if (!current) return false
  if (props.initialImport) {
    void updateOfficeDocument(OFFICE_DOC_ID, title.value, current.getJSON(), { ...pageSetup.value }, headerText.value, footerText.value, sourceOps.value).catch(() => undefined)
    return true
  }
  // v3：把“相对原文件的补丁栈”一起存下来，重开时优先按原文件重放
  const diff = collectOoxmlOps()
  const draft: OfficeDocDraft = {
    version: 3,
    title: title.value.trim() || '未命名文档',
    content: current.getJSON(),
    updatedAt: Date.now(),
    pageSetup: { ...pageSetup.value },
    ...(ooxmlSourcePath.value ? { sourcePath: ooxmlSourcePath.value } : {}),
    ...(ooxmlBlockTexts.value ? { blockTexts: ooxmlBlockTexts.value } : {}),
    ...(ooxmlBlockFormats.value ? { blockFormats: ooxmlBlockFormats.value } : {}),
    ...(ooxmlBlockTables.value ? { blockTables: ooxmlBlockTables.value } : {}),
    ...(originalImages.length ? { imageBaseline: originalImages } : {}),
    ...(headerText.value ? { headerText: headerText.value } : {}),
    ...(footerText.value ? { footerText: footerText.value } : {}),
    ...(headerParagraphs.value.length ? { headerParagraphs: headerParagraphs.value } : {}),
    ...(footerParagraphs.value.length ? { footerParagraphs: footerParagraphs.value } : {}),
    ...(sourceOps.value.length ? { sourceOps: sourceOps.value } : {}),
    ...(notePreview.value.length ? { notePreview: notePreview.value } : {}),
    ...(commentPreview.value.length ? { commentPreview: commentPreview.value } : {}),
    ...(expectedPages.value ? { expectedPages: expectedPages.value } : {}),
    ...(diff.ops.length && !diff.error ? { ops: diff.ops } : {}),
  }
  const writing = ++revision
  dirty = true
  saveState.value = 'saving'
  // 同步给主进程：Lightr Agent 的 office_get_document / office_apply_ops 读这份快照。
  void updateOfficeDocument(OFFICE_DOC_ID, draft.title, draft.content, { ...pageSetup.value }, headerText.value, footerText.value, sourceOps.value).catch(() => undefined)
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  try {
    writeWordDraft(props.docId, JSON.stringify(draft))
    if (writing === revision) {
      saveState.value = 'saved'
      dirty = false
      touchRecent('doc', draft.title, props.docId)
    }
    return true
  } catch {
    if (writing === revision) saveState.value = 'idle'
    return false
  }
}

function scheduleSave(): void {
  revision++
  if (props.initialImport) {
    fileChanged.value = true
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(persistDraft, 400)
    return
  }
  dirty = true
  if (!autosave.value) {
    saveState.value = 'idle'
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    return
  }
  saveState.value = 'saving'
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(persistDraft, 400)
}

function onSetupChange(next: PageSetup): void {
  pageSetup.value = next
  if (props.initialImport || autosave.value) scheduleSave()
}

async function saveNow(exported = false): Promise<boolean> {
  if (props.initialImport) return exportWord()
  const saved = await persistDraft() && touchRecent('doc', title.value, props.docId, true)
  if (saved) message.success(exported ? '已导出 Word 文档' : '文档已保存')
  else message.error('保存失败，请检查本地空间或导出文件')
  return saved
}
defineExpose({ saveNow, flushDraft, hasChanges: () => props.initialImport ? fileChanged.value : dirty || (!isListed(props.docId) && saveState.value === 'saved') })

watch(autosave, (enabled) => {
  // 重新打开自动保存时，把关闭期间积压的改动补存一次
  if (enabled && dirty) scheduleSave()
})

async function flushDraft(): Promise<boolean> {
  return !dirty || persistDraft()
}

async function exportWord(): Promise<boolean> {
  const current = editor.value
  if (!current || exporting.value) return false
  const exportingRevision = revision
  exporting.value = true
  try {
    const blob = await buildDocxBlob(
      {
        version: 1,
        title: title.value.trim() || '未命名文档',
        content: current.getJSON(),
        updatedAt: Date.now(),
      },
      pageSetup.value,
    )
    const saved = await saveBlob(blob, docxFilename(title.value))
    if (!saved) return false
    if (!props.initialImport) return saveNow(true)
    message.success('已导出 Word 文档')
    if (revision === exportingRevision) fileChanged.value = false
    return !fileChanged.value
  } catch (e) {
    message.error(`导出失败：${e instanceof Error ? e.message : String(e)}`)
    return false
  } finally {
    exporting.value = false
  }
}

/** 从本地 docx 打开、且只改了格式时，可走 OOXML 补丁另存（未编辑内容原样保留）。 */
const canOoxmlExport = computed(() => !!ooxmlSourcePath.value)

function textOfNode(node: JSONContent): string {
  if (typeof node.text === 'string') return node.text
  return (node.content ?? []).map(textOfNode).join('')
}

/** 比较单元格/文本时忽略空白差异：docx 与 Tiptap 对列表、换行的拆分方式不完全一致。 */
function withoutSpace(value: string): string {
  return value.replace(/\s+/g, '')
}

/** 单元格文本：格内各段用换行连接（与 Rust 的 `cell_text_of` 对齐）。 */
function cellText(cell: JSONContent): string {
  return (cell.content ?? []).map(textOfNode).join('\n')
}

/** 底纹归一化：`#f5f5f5` → `F5F5F5`；空/非法 → 空串。 */
function normalizeFill(value: unknown): string {
  if (typeof value !== 'string') return ''
  const text = value.trim().replace('#', '').toUpperCase()
  return /^[0-9A-F]{6}$/.test(text) ? text : ''
}

/** 收集表格的单元格文本/底纹改动；结构改动（增删行/列/表格）返回错误提示。 */
function collectTableOps(content: JSONContent): { ops: OoxmlFormatOp[]; error: string | null } {
  const ops: OoxmlFormatOp[] = []
  const tables = (content.content ?? []).filter((node) => node.type === 'table')
  const baselineIndices = ooxmlBlockTables.value
  if (tables.length && !baselineIndices) {
    return { ops, error: '文档缺少表格基线信息，无法补丁保存；请重新打开该 docx' }
  }
  const seen: number[] = []
  for (const table of tables) {
    const attrs = (table.attrs ?? {}) as Record<string, unknown>
    const index = attrs.ooxmlBlockIndex
    const baseline = attrs.ooxmlCells
    if (typeof index !== 'number' || !Array.isArray(baseline)) {
      return { ops, error: '文档里有表格缺少 OOXML 映射（可能是新建或合并过的表格）：请改用「导出 Word」' }
    }
    seen.push(index)
    const rows = table.content ?? []
    const baselineRows = baseline as string[][]
    const baselineFills = Array.isArray(attrs.ooxmlCellFills)
      ? (attrs.ooxmlCellFills as Array<Array<string | null>>)
      : null
    if (rows.length !== baselineRows.length) {
      return { ops, error: '表格结构有改动（增删行/列）：补丁保存暂不支持，请改用「导出 Word」' }
    }
    rows.forEach((row, rowIndex) => {
      const cells = row.content ?? []
      const baselineCells = baselineRows[rowIndex] ?? []
      if (cells.length !== baselineCells.length) {
        return // 行内单元格数不一致由下面的列数检查统一处理
      }
      cells.forEach((cell, colIndex) => {
        const current = cellText(cell)
        const before = baselineCells[colIndex] ?? ''
        if (withoutSpace(current) !== withoutSpace(before)) {
          ops.push({ op: 'set_cell_text', index, row: rowIndex, col: colIndex, text: current })
        }
        if (baselineFills) {
          const fill = normalizeFill((cell.attrs ?? {}).background)
          const beforeFill = normalizeFill(baselineFills[rowIndex]?.[colIndex] ?? '')
          if (fill !== beforeFill) {
            ops.push({ op: 'set_cell_shading', index, row: rowIndex, col: colIndex, fill })
          }
        }
      })
    })
    const colCounts = rows.map((row) => (row.content ?? []).length)
    const baselineCols = baselineRows.map((row) => row.length)
    if (colCounts.join(',') !== baselineCols.join(',')) {
      return { ops, error: '表格结构有改动（增删行/列）：补丁保存暂不支持，请改用「导出 Word」' }
    }
  }
  if (baselineIndices) {
    const missing = baselineIndices.filter((index) => !seen.includes(index))
    if (missing.length) {
      return { ops, error: '表格被删除或替换：补丁保存暂不支持，请改用「导出 Word」' }
    }
  }
  return { ops, error: null }
}

/** 草稿 v3：用“原文件 + 补丁栈”重建视图，确保重开看到的是 docx 真相。 */
async function replayDraftStack(current: Editor): Promise<void> {
  const draft = initialDraft
  const sourcePath = ooxmlSourcePath.value
  if (!draft || draft.version !== 3 || !draft.ops?.length || !sourcePath) return
  // Keep the edited image nodes and their original media bindings across reopening.
  if (draft.ops.some(op => ['replace_image', 'delete_image', 'set_image_size'].includes(op.op))) return
  try {
    const bytes = await officeOoxml.patchBytes(sourcePath, draft.ops)
    const [{ importDocx }, { annotateContentWithOoxml }] = await Promise.all([
      import('../../../services/officeDocxImport'),
      import('../../../services/officeOoxmlImport'),
    ])
    const parsed = await importDocx(new Blob([new Uint8Array(bytes)]))
    const inspect = await officeOoxml.inspectBytes(bytes)
    const annotation = annotateContentWithOoxml(parsed.content, inspect)
    current.commands.setContent(parsed.content, { emitUpdate: false })
    // 基线切到“已应用补丁”的文档，后续 diff 从新基线算起
    ooxmlBlockTexts.value = annotation.texts
    ooxmlBlockFormats.value = annotation.formats
    ooxmlBlockTables.value = annotation.tables
    if (parsed.pageSetup) pageSetup.value = { ...pageSetup.value, ...parsed.pageSetup }
    // onCreate 时 editor.value 还没赋值，等一拍再落草稿（此时 ops 已清空）
    void nextTick(() => persistDraft())
  } catch (error) {
    // 源文件被移动/删除或补丁失效：退回缓存内容，不打断编辑
    message.warning(
      `草稿补丁重放失败，已按缓存内容恢复：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** 把当前编辑状态和导入基线做 diff，得到要写回源文档的补丁列表。 */
function collectOoxmlOps(): { ops: OoxmlFormatOp[]; error: string | null } {
  const current = editor.value
  if (!current) return { ops: [], error: '编辑器未就绪' }
  const json = current.getJSON()
  const blocks = (json.content ?? []).filter(
    (node) => node.type === 'paragraph' || node.type === 'heading',
  )
  const baselineTexts = ooxmlBlockTexts.value
  const baselineFormats = ooxmlBlockFormats.value
  if (!baselineTexts || blocks.length !== baselineTexts.length) {
    return {
      ops: [],
      error: '文档结构有改动（增删段落/表格）：补丁保存暂不支持，请改用「导出 Word」',
    }
  }

  const ops = imagePatches(json, originalImages)
  if (!ops) return { ops: [], error: '图片有新增、共享或格式变化，请使用「导出 Word」保存全部修改' }
  for (let i = 0; i < blocks.length; i += 1) {
    const node = blocks[i]
    const attrs = (node.attrs ?? {}) as Record<string, unknown>
    const index = attrs.ooxmlBlockIndex
    if (typeof index !== 'number') {
      return { ops: [], error: '段落与原件无法一一对应，无法补丁保存，请改用「导出 Word」' }
    }
    const text = textOfNode(node).trim()
    if (text !== baselineTexts[i]) {
      ops.push({ op: 'set_paragraph_text', index, text })
    }
    const family = typeof attrs.fontFamily === 'string'
      ? attrs.fontFamily.split(',')[0]?.replace(/["']/g, '').trim() ?? ''
      : ''
    const rawSize = typeof attrs.fontSize === 'string' ? Number.parseFloat(attrs.fontSize) : Number.NaN
    const baseline = baselineFormats?.[i]
    const fontChanged = !!family && family !== (baseline?.font ?? '')
    const sizeChanged =
      Number.isFinite(rawSize) &&
      rawSize > 0 &&
      Math.abs(rawSize - (baseline?.sizePt ?? 0)) > 0.01
    if (fontChanged || sizeChanged) {
      ops.push({
        op: 'set_paragraph_font',
        index,
        ...(family ? { font: family } : {}),
        ...(sizeChanged ? { sizePt: rawSize } : {}),
      })
    }
  }

  // 表格只支持“改单元格文字”，结构变化明确拒绝
  const table = collectTableOps(json)
  if (table.error) return { ops: [], error: table.error }
  ops.push(...table.ops)

  // 页眉/页脚：编辑器里改动后，保真导出只支持“原件只有一个段落”的直接换文字
  const chrome: Array<{ label: string; current: string; baseline: string; paragraphs: Array<{ part: string; index: number }> }> = [
    { label: '页眉', current: headerText.value.trim(), baseline: headerBaseline.value.trim(), paragraphs: headerParagraphs.value },
    { label: '页脚', current: footerText.value.trim(), baseline: footerBaseline.value.trim(), paragraphs: footerParagraphs.value },
  ]
  for (const item of chrome) {
    if (item.current === item.baseline) continue
    if (item.paragraphs.length === 1) {
      ops.push({ op: 'set_part_text', part: item.paragraphs[0].part, index: item.paragraphs[0].index, text: item.current })
      continue
    }
    if (item.paragraphs.length > 1) {
      return { ops: [], error: `${item.label}有多个段落，保真导出暂不支持写入；请改用「导出 Word」` }
    }
    return { ops: [], error: `原件没有${item.label}，保真导出暂不支持新增；请改用「导出 Word」` }
  }
  return { ops, error: null }
}

async function exportOoxmlCopy(): Promise<void> {
  const sourcePath = ooxmlSourcePath.value
  if (!sourcePath || exporting.value) return
  const { ops, error } = collectOoxmlOps()
  if (error) {
    message.warning(error)
    return
  }
  if (!ops.length && !sourceOps.value.length) {
    message.info('没有需要写入的改动')
    return
  }
  exporting.value = true
  try {
    const pending = sourceOps.value
    const allOps = pending.length ? [...ops, ...pending] : ops
    const report = await officeOoxml.patch(sourcePath, allOps)
    if (pending.length) {
      sourceOps.value = []
      persistDraft()
    }
    message.success(`已生成保真副本：${report.outputPath}`)
  } catch (e) {
    message.error(`保真导出失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    exporting.value = false
  }
}



/** Agent 通过 lightr-office 修改文档后，主进程把新快照发回当前窗口 */
function applyRemoteSnapshot(snapshot: OfficeDocumentSnapshot): void {
  if (snapshot.docId !== OFFICE_DOC_ID) return
  if (snapshot.title !== title.value) title.value = snapshot.title
  const current = editor.value
  if (!current) return
  let pageChanged = false
  if (snapshot.pageSetup) {
    const next = snapshot.pageSetup
    const merged = {
      ...pageSetup.value,
      ...(Number.isFinite(next.widthTwips) ? { widthTwips: next.widthTwips } : {}),
      ...(Number.isFinite(next.heightTwips) ? { heightTwips: next.heightTwips } : {}),
      ...(Number.isFinite(next.marginTop) ? { marginTop: next.marginTop } : {}),
      ...(Number.isFinite(next.marginRight) ? { marginRight: next.marginRight } : {}),
      ...(Number.isFinite(next.marginBottom) ? { marginBottom: next.marginBottom } : {}),
      ...(Number.isFinite(next.marginLeft) ? { marginLeft: next.marginLeft } : {}),
      ...(next.orientation === 'portrait' || next.orientation === 'landscape'
        ? { orientation: next.orientation }
        : {}),
    }
    if (JSON.stringify(merged) !== JSON.stringify(pageSetup.value)) {
      pageSetup.value = merged
      pageChanged = true
    }
  }
  const nextHeader = typeof snapshot.headerText === 'string' ? snapshot.headerText : ''
  const nextFooter = typeof snapshot.footerText === 'string' ? snapshot.footerText : ''
  let chromeChanged = false
  if (nextHeader !== headerText.value) {
    headerText.value = nextHeader
    chromeChanged = true
  }
  if (nextFooter !== footerText.value) {
    footerText.value = nextFooter
    chromeChanged = true
  }
  if (Array.isArray(snapshot.sourceOps)) {
    const next = snapshot.sourceOps as OoxmlFormatOp[]
    if (JSON.stringify(next) !== JSON.stringify(sourceOps.value)) {
      sourceOps.value = next
      chromeChanged = true
    }
  }
  if (JSON.stringify(current.getJSON()) === JSON.stringify(snapshot.content)) {
    if (pageChanged || chromeChanged) scheduleSave()
    return
  }
  current.commands.setContent(normalizeImages(snapshot.content), { emitUpdate: false })
  if (props.initialImport) scheduleSave()
  else persistDraft()
}
/** 格式刷：两步式（复制 → 应用），存 marks + 段落 attrs */
interface FormatBrush {
  marks: NonNullable<JSONContent['marks']>
  paragraphAttrs: Record<string, unknown>
}
const formatBrush = ref<FormatBrush | null>(null)

/** OfficeAiPanel 暴露的选区 AI 修改入口 */
interface AiPanelExpose {
  sendSelectionEdit: (request: SelectionEditRequest, apply: (parts: string[]) => (() => boolean) | null) => Promise<void>
}
const aiPanelRef = ref<AiPanelExpose | null>(null)

function handleSelectionEdit(request: SelectionEditRequest): void {
  const panel = aiPanelRef.value
  const current = editor.value
  if (!panel || !current) return
  void panel.sendSelectionEdit(request, parts => {
    if (current !== editor.value) throw new Error('文档已切换，请重新选择文字')
    return applySelectionResult(current, request, parts)
  })
}

function copyFormat(): void {
  const current = editor.value
  if (!current) return
  const { from, to, empty } = current.state.selection
  if (empty) {
    message.info('请先选中要复制格式的文字')
    return
  }
  const marks: NonNullable<JSONContent['marks']> = []
  current.state.doc.nodesBetween(from, to, (node) => {
    if (node.isText && node.marks.length > 0 && marks.length === 0) {
      marks.push(...node.marks.map((mark) => ({ type: mark.type.name, attrs: { ...mark.attrs } })))
    }
  })
  formatBrush.value = {
    marks,
    paragraphAttrs: { ...current.getAttributes('paragraph') },
  }
  message.success('已复制格式，选中目标文字后再点格式刷应用')
}

function applyFormat(): void {
  const current = editor.value
  const brush = formatBrush.value
  if (!current || !brush) return
  if (current.state.selection.empty) {
    message.info('请先选中要应用格式的文字')
    return
  }
  const chain = current.chain().focus().unsetAllMarks()
  for (const mark of brush.marks) {
    chain.setMark(mark.type, mark.attrs ?? {})
  }
  const attrs = brush.paragraphAttrs
  if (Object.keys(attrs).length > 0) chain.updateAttributes('paragraph', attrs)
  chain.run()
  formatBrush.value = null
  message.success('已应用格式')
}

function toggleFormatBrush(): void {
  if (formatBrush.value) applyFormat()
  else copyFormat()
}

const selectedImage = computed(() => {
  void transactionTick.value
  const selection = editor.value?.state.selection
  if (!(selection instanceof NodeSelection) || !['image', 'inlineImage'].includes(selection.node.type.name)) return null
  return selection.node
})

function deleteImage(): void {
  const current = editor.value
  if (!current || !selectedImage.value) return
  current.view.dispatch(closeHistory(current.state.tr).deleteSelection())
  current.commands.focus()
}

async function insertImage(replace = false): Promise<void> {
  const current = editor.value
  if (!current) return
  const target = replace ? selectedImage.value : null
  const selection = current.state.selection
  try {
    const image = await openImage()
    if (!image) return
    // 读取图片真实尺寸，导出 docx 才能按正确比例放置
    const size = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      const img = new window.Image()
      img.onload = () => {
        // The DOCX writer supports PNG but not WebP.
        if (image.dataUrl.startsWith('data:image/webp;')) {
          const canvas = document.createElement('canvas')
          canvas.width = img.naturalWidth
          canvas.height = img.naturalHeight
          const context = canvas.getContext('2d')
          if (!context) return reject(new Error('无法转换 WebP 图片'))
          context.drawImage(img, 0, 0)
          image.dataUrl = canvas.toDataURL('image/png')
        }
        const limit = twipsToPx(pageSetup.value.widthTwips - pageSetup.value.marginLeft - pageSetup.value.marginRight)
        const ratio = Math.min((Number(target?.attrs.width) || Math.min(limit, img.naturalWidth)) / img.naturalWidth,
          limit / img.naturalWidth, contentHeightPx.value / img.naturalHeight)
        resolve({ width: Math.max(1, Math.round(img.naturalWidth * ratio)), height: Math.max(1, Math.round(img.naturalHeight * ratio)) })
      }
      img.onerror = () => reject(new Error('无法读取图片，请检查文件格式'))
      img.src = image.dataUrl
    })
    if (current.isDestroyed || !props.active) return
    if (replace) {
      if (!target || target !== selectedImage.value || !selection.eq(current.state.selection)) {
        message.warning('选中的图片已变化，请重新选择')
        return
      }
      current.view.dispatch(closeHistory(current.state.tr))
      current.chain().focus().updateAttributes(target.type.name, {
        src: image.dataUrl, alt: image.name, replaced: true, ...size,
      }).run()
      return
    }
    current
      .chain()
      .focus()
      .setImage({ src: image.dataUrl, alt: image.name, ...size })
      .run()
  } catch (error) {
    message.error(`${replace ? '替换' : '插入'}图片失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

watch(() => props.active, active => {
  if (active) void nextTick(measurePages)
})

function onGlobalKeydown(event: KeyboardEvent): void {
  if (!props.active) return
  if (event.key === 'Escape') {
    findOpen.value = false
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    findOpen.value = !findOpen.value
    return
  }
}

onMounted(async () => {
  // 关闭独立窗口时 Vue 卸载钩子不保证执行，补一层 beforeunload 落盘
  window.addEventListener('beforeunload', flushDraft)
  window.addEventListener('keydown', onGlobalKeydown)
  await nextTick()
  const current = editor.value
  if (current) {
    await registerOfficeDocument(OFFICE_DOC_ID, title.value, current.getJSON(), { ...pageSetup.value }, headerText.value, footerText.value, sourceOps.value).catch(
      () => undefined,
    )
  }
  if (props.initialImport) {
    const { skipped, inspectionError } = props.initialImport
    if (inspectionError) message.warning(inspectionError)
    if (skipped.length) message.warning(`文档已打开，以下内容可能未完整显示：${skipped.join('、')}`)
  } else touchRecent('doc', title.value, props.docId)
  measurePages()
  unlistenDocument = await onOfficeDocumentUpdated(applyRemoteSnapshot)
  if (disposed) unlistenDocument?.()
})
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col bg-surface-app">
    <WordRibbon
      :editor="editor ?? null"
      :brush-active="!!formatBrush"
      :tick="transactionTick"
      :zoom="zoom"
      :exporting="exporting"
      :autosave="initialImport ? null : autosave"
      :show-marks="showMarks"
      :show-ruler="showRuler"
      :setup="pageSetup"
      :can-ooxml-export="canOoxmlExport"
      @update:zoom="zoom = $event"
      @update:autosave="autosave = $event"
      @update:show-marks="showMarks = $event"
      @update:show-ruler="showRuler = $event"
      @update:setup="onSetupChange"
      @page-setup="pageSetupOpen = true"
      @home="emit('home')"
      @save="saveNow"
      @export="exportWord"
      @export-ooxml="exportOoxmlCopy"
      @import="emit('import')"
      @format-brush="toggleFormatBrush"
      @page-break="editor?.chain().focus().setPageBreak().run()"
      @image="insertImage()"
      @find="findOpen = true"
    />

    <div class="relative flex min-h-0 flex-1">
      <WordFindPanel v-if="findOpen" :editor="editor ?? null" @close="findOpen = false" />
      <!-- 左侧 AI 起草面板：仿 GenOffice 文档窗口的排版 -->
      <OfficeAiPanel ref="aiPanelRef" :resource-id="OFFICE_DOC_ID" :active="active" mode="doc" side="left" />

      <!-- 画布区：标尺 + 纸张滚动区 -->
      <div class="flex min-w-0 flex-1 flex-col">
        <div v-if="selectedImage" role="toolbar" aria-label="图片编辑"
          class="flex shrink-0 items-center gap-3 border-b border-line bg-surface-raised px-4 py-1.5 text-caption text-neutral-700"
          @mousedown.prevent>
          <strong>图片</strong>
          <span v-if="selectedImage.attrs.width" class="tnum">{{ Math.round(selectedImage.attrs.width) }} × {{ Math.round(selectedImage.attrs.height) }} px</span>
          <span class="text-neutral-500">拖动四角等比缩放</span>
          <button class="cursor-pointer hover:underline" @click="insertImage(true)">替换图片</button>
          <button class="cursor-pointer text-red-600 hover:underline" @click="deleteImage">删除图片</button>
        </div>
        <WordRuler
          v-if="showRuler"
          :setup="pageSetup"
          :indent="currentIndent"
          @update:setup="onSetupChange"
        />

        <div
          ref="canvasRef"
          class="relative min-h-0 flex-1 overflow-auto bg-[light-dark(#e6e6e6,var(--color-surface-panel))] px-6 pt-[26px] pb-[140px]"
          @scroll="handleCanvasScroll"
          @wheel.ctrl.exact.prevent="handleCanvasWheel"
        >
          <div class="mx-auto" :style="{ width: `${paperWidthPx}px`, zoom: zoom / 100 }">
            <div
              ref="sheetRef"
              class="page-sheet"
              :class="{ 'show-marks': showMarks, 'dark-paper': isDark && !whitePaper }"
              :style="{
                minHeight: `${totalPages * paperHeightPx + (totalPages - 1) * PAGE_DIVIDER_PX}px`,
                padding: pagePadding,
                '--page-pad-x': `${twipsToPx(pageSetup.marginLeft)}px`,
                '--page-content-h': `${contentHeightPx}px`,
                '--page-bottom-margin': `${twipsToPx(pageSetup.marginBottom)}px`,
                '--page-top-margin': `${twipsToPx(pageSetup.marginTop)}px`,
                '--page-divider': `${PAGE_DIVIDER_PX}px`,
                '--page-gap': `${pageGapPx}px`,
              }"
            >
              <div class="pointer-events-none absolute" :style="{ inset: pagePadding }" aria-hidden="true">
                <span class="page-mark -top-2 -left-2 border-t border-l" />
                <span class="page-mark -top-2 -right-2 border-t border-r" />
                <span class="page-mark -bottom-2 -left-2 border-b border-l" />
                <span class="page-mark -right-2 -bottom-2 border-r border-b" />
              </div>
              <!-- 分页纸张：每页一张白纸卡片，间隔 G = 上/下页边距 + 分割线，和正文流对齐 -->
              <div
                v-for="page in totalPages"
                :key="page"
                class="page-card"
                :style="{
                  top: `${(page - 1) * (contentHeightPx + pageGapPx)}px`,
                  height: `${paperHeightPx}px`,
                }"
                aria-hidden="true"
              />
              <EditorContent :editor="editor" />
            </div>
          </div>
        </div>
      </div>
      <WordNotesPanel
        v-if="showNotes"
        :notes="notePreview"
        :comments="commentPreview"
        :pending="sourceOps"
        @close="showNotes = false"
      />
    </div>

    <footer
      class="flex h-6 shrink-0 items-center justify-between border-t border-line bg-surface-panel px-3 text-[11.5px] text-neutral-600"
    >
      <div class="flex min-w-0 items-center overflow-hidden whitespace-nowrap">
        <span
          class="tnum mr-3.5"
          :class="expectedPages && expectedPages !== totalPages ? 'text-amber-600' : ''"
          :title="
            expectedPages
              ? expectedPages === totalPages
                ? '与 Word 原稿页数一致'
                : `Word 原稿 ${expectedPages} 页，当前排版 ${totalPages} 页（字体/换行差异可能导致偏差）`
              : undefined
          "
        >
          第 {{ currentPage }} 页 共 {{ totalPages }} 页<template v-if="expectedPages && expectedPages !== totalPages">
            （Word {{ expectedPages }} 页）</template
          >
        </span>
        <span class="tnum mr-3.5">{{ wordCount }} 字</span>
        <span v-if="sourceOps.length" class="mr-3.5 text-amber-600" title="导出保真副本时写入源 docx">
          待写入源文件 {{ sourceOps.length }} 项
        </span>
        <button
          v-if="notePreview.length || commentPreview.length || sourceOps.length"
          class="mr-3.5 flex h-5 cursor-pointer items-center gap-1 rounded px-1 hover:bg-surface-hover"
          :class="showNotes ? 'text-blue-600' : ''"
          :title="showNotes ? '关闭注释预览' : '查看脚注/批注（只读）'"
          @click="showNotes = !showNotes"
        >
          <MessageSquareText class="h-3.5 w-3.5" />
          注释 {{ notePreview.length + commentPreview.length }}
        </button>
        <span class="truncate opacity-85">{{ saveLabel }}</span>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <button
          v-if="isDark"
          class="mr-2 flex h-5 cursor-pointer items-center gap-1 rounded px-1 hover:bg-surface-hover"
          :title="paperLabel"
          :aria-label="paperLabel"
          @click="whitePaper = !whitePaper"
        >
          <Moon v-if="whitePaper" class="size-3.5" />
          <Sun v-else class="size-3.5" />
          {{ whitePaper ? '深色纸张' : '白色纸张' }}
        </button>
        <button
          class="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-neutral-600 hover:bg-surface-hover"
          title="缩小"
          @click="zoom = Math.max(50, zoom - 10)"
        >
          <ZoomOut class="h-3.5 w-3.5" />
        </button>
        <input
          v-model.number="zoom"
          type="range"
          min="50"
          max="200"
          step="10"
          class="h-[3px] w-[110px] cursor-pointer accent-[#8a8886]"
          aria-label="缩放比例"
          title="按住 Ctrl 滚动鼠标滚轮可缩放文档"
        />
        <button
          class="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-neutral-600 hover:bg-surface-hover"
          title="放大"
          @click="zoom = Math.min(200, zoom + 10)"
        >
          <ZoomIn class="h-3.5 w-3.5" />
        </button>
        <span class="tnum min-w-[38px] text-right">{{ zoom }}%</span>
      </div>
    </footer>
    <WordPageSetup
      v-if="pageSetupOpen"
      :setup="pageSetup"
      @apply="(next) => { onSetupChange(next); pageSetupOpen = false }"
      @close="pageSetupOpen = false"
    />
    <WordSelectionBubble :editor="editor ?? null" @ai-edit="handleSelectionEdit" />
  </section>
</template>

<style scoped>
.page-sheet.dark-paper {
  color: var(--color-neutral-800);
  background: transparent;
}



.page-sheet.dark-paper :deep(span[style*="color: rgb(0, 0, 0)"]:not([style*="background-color"])) {
  color: var(--color-neutral-800) !important;
}

.page-sheet:not(.dark-paper) {
  /* 白纸预览独立于应用主题，不改动文档数据。 */
  color-scheme: light;
  color: #262626;
  --color-neutral-400: #a3a3a3;
  --color-neutral-600: #525252;
  --color-neutral-800: #262626;
  --color-neutral-900: #171717;
  --color-surface-raised: #fff;
  --color-surface-panel: #f1f1f4;
  --color-surface-active: rgb(17 24 39 / 8.5%);
  --color-line: rgb(17 24 39 / 10%);
  --color-line-strong: rgb(17 24 39 / 16%);
  background-color: transparent;
}

/* 分页纸张：每页一张卡片（白纸/深色纸），铺满纸张宽度；页间露出画布底色形成分隔 */
.page-card {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 0;
  border-radius: 2px;
  background: #fff;
  outline: 1px solid rgba(0, 0, 0, 0.08);
  box-shadow:
    0 1px 3px rgb(0 0 0 / 28%),
    0 4px 16px rgb(0 0 0 / 10%);
  pointer-events: none;
}

.page-sheet.dark-paper .page-card {
  background: var(--color-surface-raised);
}

/* 正文层压在纸张卡片之上 */
.page-sheet > :not(.page-card):not(.pointer-events-none) {
  position: relative;
  z-index: 1;
}

/* 分页间隔：由 PagedLayout 在块边界插入，占位 = 上下页边距 + 分割线 */
:deep(.page-gap) {
  display: block;
  margin-left: calc(-1 * var(--page-pad-x, 0px));
  margin-right: calc(-1 * var(--page-pad-x, 0px));
  background: transparent;
  pointer-events: none;
  user-select: none;
}

/* 测量分页时临时隐藏页间隔，拿到纯正文流位置（避免反馈抖动） */
:deep(.doc-editor.paged-measuring .page-gap) {
  display: none !important;
}

:deep(.doc-editor tr.page-gap) {
  display: table-row;
}

:deep(.doc-editor .dot-tab-line) {
  display: flex;
  align-items: baseline;
  text-indent: 0 !important;
  padding-left: 2em;
}

:deep(.doc-editor [data-number-label]) {
  text-indent: 0 !important;
  font-weight: 600;
}

:deep(.doc-editor [data-number-label]::before) {
  content: attr(data-number-label);
  display: inline-block;
  min-width: 1.5em;
  font-weight: 400;
}

:deep(.doc-editor .dot-tab-line :is(a, span, strong, em):not(.dot-tab)) {
  display: contents;
}

:deep(.doc-editor .dot-tab) {
  flex: 1 1 auto;
  min-width: 0;
  margin-inline: 0.25em;
  color: transparent;
  background: radial-gradient(circle, var(--color-neutral-700) 0.7px, transparent 1px)
    left calc(50% + 0.32em) / 0.5em 2px repeat-x;
}

/* 文档流改成纵向 flex：块间 margin 不折叠，插入/移除页间隔时位移严格等于间隔高度 */
:deep(.doc-editor) {
  display: flex;
  flex-direction: column;
}

.page-sheet {
  position: relative;  /* 尺寸与内边距由页面设置内联 style 提供 */
  background: transparent;
  outline: none;
  box-shadow: none;
}

.page-mark {
  position: absolute;
  width: 10px;
  height: 10px;
  color: #b4b4b4;
  pointer-events: none;
}

.page-sheet.show-marks :deep(.doc-editor p)::after,
.page-sheet.show-marks :deep(.doc-editor h1)::after,
.page-sheet.show-marks :deep(.doc-editor h2)::after,
.page-sheet.show-marks :deep(.doc-editor h3)::after {
  content: '¶';
  margin-left: 2px;
  color: #b4b4b4;
  font-weight: 400;
}

:deep(.doc-editor) {
  min-height: 560px;
  outline: none;
}

:deep(.doc-editor .find-hit) {
  background: #ffe28a;
  border-radius: 2px;
}

:deep(.doc-editor .find-hit-active) {
  background: #ff9632;
  color: #fff;
}

:deep(.doc-editor p.is-editor-empty:first-child::before) {
  content: attr(data-placeholder);
  float: left;
  height: 0;
  color: var(--color-neutral-400);
  pointer-events: none;
}

:deep(.doc-editor .page-break-node) {
  position: relative;
  height: 0;
  margin: 0;
  border: none;
}

.page-sheet.show-marks :deep(.doc-editor .page-break-node) {
  text-align: center;
}

.page-sheet.show-marks :deep(.doc-editor .page-break-node::before) {
  content: '';
  position: absolute;
  inset: 0;
  border-top: 1px dashed var(--color-line-strong);
}

.page-sheet.show-marks :deep(.doc-editor .page-break-node::after) {
  content: '分页符';
  position: relative;
  top: -0.8em;
  background: var(--color-surface-raised);
  padding: 0 0.5em;
  font-size: 11px;
  color: var(--color-neutral-400);
}

:deep(.doc-editor h1) {
  margin: 1.2em 0 0.5em;
  font-size: 28px;
  line-height: 1.35;
  font-weight: 600;
  color: var(--color-neutral-900);
}

:deep(.doc-editor h2) {
  margin: 1em 0 0.45em;
  font-size: 22px;
  line-height: 1.4;
  font-weight: 600;
  color: var(--color-neutral-900);
}

:deep(.doc-editor h3) {
  margin: 0.9em 0 0.4em;
  font-size: 18px;
  line-height: 1.45;
  font-weight: 600;
  color: var(--color-neutral-900);
}

:deep(.doc-editor p) {
  margin: 0.55em 0;
  line-height: 1.8;
}

.page-sheet:not(.dark-paper) :deep(.doc-editor [data-academic-role]) {
  color: #000;
}

:deep(.doc-editor ul),
:deep(.doc-editor ol) {
  margin: 0.6em 0;
  padding-left: 1.6em;
}

:deep(.doc-editor li) {
  margin: 0.25em 0;
  line-height: 1.8;
}

:deep(.doc-editor blockquote) {
  margin: 0.8em 0;
  border-left: 3px solid var(--color-line-strong);
  padding-left: 1em;
  color: var(--color-neutral-600);
}

:deep(.doc-editor pre) {
  margin: 0.8em 0;
  overflow-x: auto;
  border-radius: 8px;
  background: var(--color-surface-panel);
  padding: 0.8em 1em;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.65;
}

:deep(.doc-editor code) {
  border-radius: 4px;
  background: var(--color-surface-panel);
  padding: 0.1em 0.3em;
  font-family: var(--font-mono);
  font-size: 0.92em;
}

:deep(.doc-editor pre code) {
  background: transparent;
  padding: 0;
}

:deep(.doc-editor hr) {
  margin: 1.4em 0;
  border: 0;
  border-top: 1px solid var(--color-line);
}

:deep(.doc-editor table) {
  width: 100%;
  margin: 0.9em 0;
  border-collapse: collapse;
  table-layout: fixed;
}

:deep(.doc-editor .tableWrapper) {
  overflow-x: auto;
}

:deep(.doc-editor .tableWrapper:has([data-cell-vertical]) table) {
  margin-block: 0;
}

:deep(.doc-editor .tableWrapper:has([data-cell-vertical])) {
  margin-inline: -0.5em;
}

:deep(.doc-editor td[data-cell-vertical]) {
  padding: 0 0.4em;
  border-color: currentColor;
}

:deep(.doc-editor td[data-cell-vertical="center"]) {
  vertical-align: middle;
}

:deep(.doc-editor td[data-cell-vertical="bottom"]) {
  vertical-align: bottom;
}

/* ProseMirror inserts caret helpers around images. Keep them off separate lines. */
:deep(.doc-editor .image-paragraph) {
  line-height: 0 !important;
  text-indent: 0 !important;
}

:deep(.doc-editor [data-resize-container]) {
  vertical-align: middle;
  max-width: 100%;
}
:deep(.doc-editor [data-resize-wrapper]) {
  max-width: 100%;
  cursor: pointer;
}
:deep(.doc-editor .ProseMirror-selectednode [data-resize-wrapper]) {
  outline: 2px solid #3182ed;
}
:deep(.doc-editor [data-resize-handle]) {
  display: none;
  width: 10px;
  height: 10px;
  border: 1px solid #3182ed;
  background: white;
  border-radius: 50%;
}
:deep(.doc-editor .ProseMirror-selectednode [data-resize-handle]) { display: block; }
:deep(.doc-editor [data-resize-handle^="top"]) { top: -5px; }
:deep(.doc-editor [data-resize-handle^="bottom"]) { bottom: -5px; }
:deep(.doc-editor [data-resize-handle$="left"]) { left: -5px; cursor: nesw-resize; }
:deep(.doc-editor [data-resize-handle$="right"]) { right: -5px; cursor: nwse-resize; }
:deep(.doc-editor [data-resize-handle="top-left"]) { cursor: nwse-resize; }
:deep(.doc-editor [data-resize-handle="top-right"]) { cursor: nesw-resize; }

:deep(.doc-editor p > img.ProseMirror-separator) {
  display: inline;
  height: 0;
}

:deep(.doc-editor .column-resize-handle) {
  position: absolute;
  top: 0;
  bottom: -2px;
  width: 2px;
  background-color: var(--color-line-strong);
  pointer-events: none;
}

:deep(.doc-editor.resize-cursor) {
  cursor: col-resize;
}

:deep(.doc-editor .selectedCell::after) {
  position: absolute;
  inset: 0;
  z-index: 2;
  background: var(--color-surface-active);
  content: '';
  pointer-events: none;
}

:deep(.doc-editor th),
:deep(.doc-editor td) {
  position: relative;
  min-width: 1em;
  border: 1px solid var(--color-line);
  padding: 0.4em 0.6em;
  vertical-align: top;
}

:deep(.doc-editor th) {
  background: var(--color-surface-panel);
  font-weight: 600;
  text-align: left;
}

:deep(.doc-editor a) {
  color: var(--color-blue-600);
  text-decoration: underline;
}
</style>
