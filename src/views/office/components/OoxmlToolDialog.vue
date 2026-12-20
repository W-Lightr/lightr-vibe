<script setup lang="ts">
// OOXML 文档工具：检查 docx，暂存样式/表格改动，再一次写回 XML 并另存。
// 面向“把全部二级标题改成宋体”“给表格加一行”这类需求；未编辑的内容原样保留。
import { computed, ref, watch } from 'vue'
import { NModal, useMessage } from 'naive-ui'
import { FileText, LoaderCircle, Trash2, Wand2 } from 'lucide-vue-next'
import AppSelect from '../../../components/AppSelect.vue'
import { officeOoxml, type OoxmlCommentParagraph, type OoxmlFormatOp, type OoxmlImage, type OoxmlInspect, type OoxmlNoteParagraph, type OoxmlPartParagraph } from '../../../services/officeOoxml'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const toast = useMessage()

const loading = ref(false)
const applying = ref(false)
const path = ref('')
const inspected = ref<OoxmlInspect | null>(null)
const styleId = ref<string>('')
const font = ref('宋体')
const sizePt = ref<string>('')
const tableIndex = ref<string>('')
const rowInput = ref('1')
const colInput = ref('1')
const mergeRows = ref('2')
const mergeCols = ref('1')
const position = ref<'before' | 'after'>('after')
const pending = ref<Array<{ label: string; op: OoxmlFormatOp }>>([])
const report = ref<{ outputPath: string; summaries: string[] } | null>(null)
const errorText = ref('')

const styleOptions = computed(() =>
  (inspected.value?.styles ?? []).map((style) => ({
    label: `${style.id}${style.name ? ` · ${style.name}` : ''}${style.font ? `（${style.font}）` : ''}`,
    value: style.id,
  })),
)

const tableBlocks = computed(() =>
  (inspected.value?.blocks ?? []).filter((block) => block.kind === 'table'),
)
const tableOptions = computed(() =>
  tableBlocks.value.map((block) => ({
    label: `#${block.index} · ${block.text}`,
    value: String(block.index),
  })),
)
const selectedTable = computed(() => {
  const index = Number.parseInt(tableIndex.value, 10)
  return tableBlocks.value.find((block) => block.index === index) ?? null
})
/** 合并单元格表格的结构改动会破坏布局，直接禁止（提示改用 Word 编辑）。 */
const tableLocked = computed(() => !selectedTable.value || selectedTable.value.merged)

const cellText = ref('')
const cellRow = computed(() => Number.parseInt(rowInput.value, 10) - 1)
const cellCol = computed(() => Number.parseInt(colInput.value, 10) - 1)
/** 当前单元格在原件里的文本（用于回填输入框） */
const currentCellText = computed(() => {
  const cells = selectedTable.value?.cells
  return cells?.[cellRow.value]?.[cellCol.value] ?? ''
})
/** 多段单元格（文本里带换行）整体改文本会丢内容，Rust 侧会拒绝，这里提前禁用。 */
const cellTextWritable = computed(
  () => !!selectedTable.value && !currentCellText.value.includes('\n'),
)

watch([tableIndex, rowInput, colInput, selectedTable], () => {
  cellText.value = currentCellText.value
})

const positionOptions = [
  { label: '前', value: 'before' },
  { label: '后', value: 'after' },
]

// ---------- 修订 ----------
function addRevisionOp(accept: boolean): void {
  const count = inspected.value?.revisions ?? 0
  if (!count) {
    errorText.value = '该文档没有修订'
    return
  }
  stage(
    { op: accept ? 'accept_revisions' : 'reject_revisions' },
    `${accept ? '接受' : '拒绝'}全部修订（${count} 处）`,
  )
  errorText.value = ''
}

// ---------- 页眉 / 页脚 ----------
const headerParagraphs = computed(() => inspected.value?.headerParagraphs ?? [])
const footerParagraphs = computed(() => inspected.value?.footerParagraphs ?? [])
const headerKey = ref('')
const footerKey = ref('')
const headerText = ref('')
const footerText = ref('')

function partOptions(list: OoxmlPartParagraph[]): Array<{ label: string; value: string }> {
  return list.map((item) => ({
    label: `${item.part.replace('word/', '')} · 第 ${item.index + 1} 段 · ${item.text.slice(0, 16) || '（空）'}`,
    value: `${item.part}#${item.index}`,
  }))
}

function findPart(list: OoxmlPartParagraph[], key: string): OoxmlPartParagraph | null {
  const [part, index] = key.split('#')
  const parsed = Number.parseInt(index ?? '', 10)
  return list.find((item) => item.part === part && item.index === parsed) ?? null
}

watch([headerKey, headerParagraphs], () => {
  headerText.value = findPart(headerParagraphs.value, headerKey.value)?.text ?? ''
})
watch([footerKey, footerParagraphs], () => {
  footerText.value = findPart(footerParagraphs.value, footerKey.value)?.text ?? ''
})

// ---------- 脚注 / 尾注 ----------
const notes = computed(() => inspected.value?.notes ?? [])
const noteKey = ref('')
const noteText = ref('')

function noteOptions(list: OoxmlNoteParagraph[]): Array<{ label: string; value: string }> {
  return list.map((item) => ({
    label: `${item.kind === 'endnote' ? '尾注' : '脚注'} ${item.id} · 第 ${item.index + 1} 段 · ${
      item.text.trim().slice(0, 16) || '（空）'
    }`,
    value: `${item.kind}#${item.id}#${item.index}`,
  }))
}

function findNote(key: string): OoxmlNoteParagraph | null {
  const [kind, id, index] = key.split('#')
  const parsed = Number.parseInt(index ?? '', 10)
  return notes.value.find(
    (item) => item.kind === kind && item.id === id && item.index === parsed,
  ) ?? null
}

watch([noteKey, notes], () => {
  noteText.value = findNote(noteKey.value)?.text ?? ''
})

function addNoteText(): void {
  const target = findNote(noteKey.value)
  if (!target) {
    errorText.value = '请先选择要修改的脚注/尾注段落'
    return
  }
  const preview = noteText.value.replace(/\s+/g, ' ').slice(0, 20)
  stage(
    {
      op: 'set_note_text',
      noteKind: target.kind === 'endnote' ? 'endnote' : 'footnote',
      noteId: target.id,
      index: target.index,
      text: noteText.value,
    },
    `${target.kind === 'endnote' ? '尾注' : '脚注'} ${target.id}：第 ${target.index + 1} 段 → ${
      preview || '（空）'
    }`,
  )
  errorText.value = ''
}

// ---------- 批注 ----------
const commentParagraphs = computed(() => inspected.value?.commentParagraphs ?? [])
const commentKey = ref('')
const commentText = ref('')

function commentOptions(list: OoxmlCommentParagraph[]): Array<{ label: string; value: string }> {
  return list.map((item) => ({
    label: `批注 ${item.id}${item.author ? ` · ${item.author}` : ''} · 第 ${item.index + 1} 段 · ${
      item.text.trim().slice(0, 16) || '（空）'
    }`,
    value: `${item.id}#${item.index}`,
  }))
}

function findComment(key: string): OoxmlCommentParagraph | null {
  const [id, index] = key.split('#')
  const parsed = Number.parseInt(index ?? '', 10)
  return commentParagraphs.value.find(
    (item) => item.id === id && item.index === parsed,
  ) ?? null
}

watch([commentKey, commentParagraphs], () => {
  commentText.value = findComment(commentKey.value)?.text ?? ''
})

function addCommentText(): void {
  const target = findComment(commentKey.value)
  if (!target) {
    errorText.value = '请先选择要修改的批注段落'
    return
  }
  const preview = commentText.value.replace(/\s+/g, ' ').slice(0, 20)
  stage(
    {
      op: 'set_note_text',
      noteKind: 'comment',
      noteId: target.id,
      index: target.index,
      text: commentText.value,
    },
    `批注 ${target.id}：第 ${target.index + 1} 段 → ${preview || '（空）'}`,
  )
  errorText.value = ''
}

// ---------- 图片 ----------
const images = computed(() => inspected.value?.images ?? [])

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(size / 1024))} KB`
}

async function replaceImage(image: OoxmlImage): Promise<void> {
  errorText.value = ''
  try {
    const selected = await officeOoxml.pickImage(image.extension)
    if (!selected) return
    const dataBase64 = await officeOoxml.readBase64(selected)
    const name = selected.split(/[\\/]/).pop() ?? selected
    stage(
      { op: 'replace_image', part: image.part, dataBase64 },
      `图片 ${image.part.replace('word/media/', '')} → ${name}`,
    )
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  }
}

async function insertImage(): Promise<void> {
  errorText.value = ''
  try {
    const selected = await officeOoxml.pickImageFile()
    if (!selected) return
    const name = selected.split(/[\\/]/).pop() ?? selected
    const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
    if (!extension) {
      errorText.value = '无法识别图片格式（缺少扩展名）'
      return
    }
    const dataBase64 = await officeOoxml.readBase64(selected)
    stage(
      { op: 'insert_image', dataBase64, extension },
      `插入图片 ${name}（文末）`,
    )
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  }
}

function deleteImage(image: OoxmlImage): void {
  stage(
    { op: 'delete_image', part: image.part },
    `删除图片 ${image.part.replace('word/media/', '')}`,
  )
  errorText.value = ''
}

const imageWidthCm = ref('')
const imageHeightCm = ref('')

function resizeImage(image: OoxmlImage): void {
  const width = Number.parseFloat(imageWidthCm.value)
  const height = Number.parseFloat(imageHeightCm.value)
  const widthEmu = Number.isFinite(width) && width > 0 ? Math.round(width * 360000) : undefined
  const heightEmu = Number.isFinite(height) && height > 0 ? Math.round(height * 360000) : undefined
  if (!widthEmu && !heightEmu) {
    errorText.value = '请填写宽度或高度（cm），留空的一项按比例缩放'
    return
  }
  stage(
    {
      op: 'set_image_size',
      part: image.part,
      ...(widthEmu ? { widthEmu } : {}),
      ...(heightEmu ? { heightEmu } : {}),
    },
    `图片 ${image.part.replace('word/media/', '')} 尺寸 → ${widthEmu ? imageWidthCm.value : '按比例'} × ${
      heightEmu ? imageHeightCm.value : '按比例'
    } cm`,
  )
  errorText.value = ''
}

function addPartText(
  list: OoxmlPartParagraph[],
  key: string,
  text: string,
  label: '页眉' | '页脚',
): void {
  const target = findPart(list, key)
  if (!target) {
    errorText.value = `请先选择要修改的${label}段落`
    return
  }
  const preview = text.replace(/\s+/g, ' ').slice(0, 20)
  stage(
    { op: 'set_part_text', part: target.part, index: target.index, text },
    `${label} ${target.part.replace('word/', '')}：第 ${target.index + 1} 段 → ${preview || '（空）'}`,
  )
  errorText.value = ''
}

const summary = computed(() => {
  const info = inspected.value
  if (!info) return ''
  return `${info.blocks.length} 块 · ${info.styles.length} 样式 · ${tableBlocks.value.length} 张表格 · 页眉 ${
    info.hasHeader ? '有' : '无'
  } · 页脚 ${info.hasFooter ? '有' : '无'} · 批注 ${info.comments} · 修订 ${info.revisions} · 节 ${info.sections}`
})

/** 输出名固定为「原名.ooxml.docx」：多次应用覆盖同一文件，不产生一串副本。 */
const outPath = computed(() => {
  const source = path.value
  if (!source) return undefined
  const dot = source.lastIndexOf('.')
  return `${dot > 0 ? source.slice(0, dot) : source}.ooxml.docx`
})

watch(
  () => props.open,
  (open) => {
    if (!open) return
    path.value = ''
    inspected.value = null
    styleId.value = ''
    font.value = '宋体'
    sizePt.value = ''
    tableIndex.value = ''
    rowInput.value = '1'
    colInput.value = '1'
    mergeRows.value = '2'
    mergeCols.value = '1'
    headerKey.value = ''
    footerKey.value = ''
    headerText.value = ''
    footerText.value = ''
    noteKey.value = ''
    noteText.value = ''
    commentKey.value = ''
    commentText.value = ''
    imageWidthCm.value = ''
    imageHeightCm.value = ''
    position.value = 'after'
    pending.value = []
    report.value = null
    errorText.value = ''
  },
)

async function pick(): Promise<void> {
  errorText.value = ''
  try {
    const selected = await officeOoxml.pickDocx()
    if (!selected) return
    loading.value = true
    path.value = selected
    pending.value = []
    report.value = null
    inspected.value = await officeOoxml.inspect(selected)
    const firstHeading = inspected.value.blocks.find((block) => block.headingLevel !== null)
    styleId.value = firstHeading?.styleId ?? inspected.value.styles[0]?.id ?? ''
    font.value = firstHeading?.font ?? '宋体'
    tableIndex.value = tableOptions.value[0]?.value ?? ''
    headerKey.value = partOptions(headerParagraphs.value)[0]?.value ?? ''
    footerKey.value = partOptions(footerParagraphs.value)[0]?.value ?? ''
    noteKey.value = noteOptions(notes.value)[0]?.value ?? ''
    commentKey.value = commentOptions(commentParagraphs.value)[0]?.value ?? ''
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  } finally {
    loading.value = false
  }
}

function stage(op: OoxmlFormatOp, label: string): void {
  pending.value.push({ op, label })
}

function addStyleChange(): void {
  if (!styleId.value) return
  const size = Number.parseFloat(sizePt.value)
  const name = font.value.trim()
  const sizeText = Number.isFinite(size) && size > 0 ? ` / ${size}pt` : ''
  stage(
    {
      op: 'set_style_font',
      styleId: styleId.value,
      font: name || undefined,
      sizePt: Number.isFinite(size) && size > 0 ? size : undefined,
      includeDirect: true,
    },
    `样式 ${styleId.value}：字体 ${name || '不变'}${sizeText}`,
  )
  errorText.value = ''
}

function tableTarget(): { index: number; rows: number; cols: number } | null {
  const table = selectedTable.value
  if (!table) {
    errorText.value = '请先选择表格'
    return null
  }
  if (table.merged) {
    errorText.value = '该表格含合并单元格，暂不支持结构补丁；请改用 Word 编辑'
    return null
  }
  return { index: table.index, rows: table.rows ?? 0, cols: table.cols ?? 0 }
}

function tableOp(kind: 'row' | 'col', action: 'insert' | 'delete'): void {
  const target = tableTarget()
  if (!target) return
  const isRow = kind === 'row'
  const raw = Number.parseInt(isRow ? rowInput.value : colInput.value, 10)
  const total = isRow ? target.rows : target.cols
  if (!Number.isFinite(raw) || raw < 1 || raw > total) {
    errorText.value = `请填写 1 到 ${total} 之间的${isRow ? '行' : '列'}号`
    return
  }
  const at = raw - 1
  if (action === 'delete' && total <= 1) {
    errorText.value = `表格只剩一${isRow ? '行' : '列'}，不能删除`
    return
  }
  const where = isRow ? '行' : '列'
  const offset = isRow ? { row: at } : { col: at }
  if (action === 'insert') {
    stage(
      {
        op: isRow ? 'insert_table_row' : 'insert_table_column',
        index: target.index,
        position: position.value,
        ...offset,
      },
      `表格 #${target.index}：第 ${raw} ${where}${position.value === 'before' ? '前' : '后'}插入一${where}`,
    )
  } else {
    stage(
      {
        op: isRow ? 'delete_table_row' : 'delete_table_column',
        index: target.index,
        ...offset,
      },
      `表格 #${target.index}：删除第 ${raw} ${where}`,
    )
  }
  errorText.value = ''
}

function addCellText(): void {
  const table = selectedTable.value
  if (!table) {
    errorText.value = '请先选择表格'
    return
  }
  if (!cellTextWritable.value) {
    errorText.value = '该单元格有多个段落，暂不支持整体改文本；请用 Word 编辑'
    return
  }
  const row = cellRow.value
  const col = cellCol.value
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) {
    errorText.value = '请填写有效的行号和列号'
    return
  }
  const text = cellText.value
  const preview = text.replace(/\s+/g, ' ').slice(0, 20)
  stage(
    { op: 'set_cell_text', index: table.index, row, col, text },
    `表格 #${table.index}：第 ${row + 1} 行第 ${col + 1} 列文本 → ${preview || '（空）'}`,
  )
  errorText.value = ''
}

function mergeCells(): void {
  const table = selectedTable.value
  if (!table) {
    errorText.value = '请先选择表格'
    return
  }
  const row = Number.parseInt(rowInput.value, 10) - 1
  const col = Number.parseInt(colInput.value, 10) - 1
  const rows = Number.parseInt(mergeRows.value, 10)
  const cols = Number.parseInt(mergeCols.value, 10)
  if (![row, col].every(Number.isInteger) || row < 0 || col < 0) {
    errorText.value = '请填写有效的行号和列号'
    return
  }
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || cols < 1) {
    errorText.value = '合并的行数/列数必须大于 0'
    return
  }
  if (rows === 1 && cols === 1) {
    errorText.value = '合并区域至少要有 2 个单元格'
    return
  }
  stage(
    {
      op: 'merge_table_cells',
      index: table.index,
      row,
      col,
      rows,
      cols,
    },
    `表格 #${table.index}：合并第 ${row + 1} 行第 ${col + 1} 列起 ${rows}×${cols} 区域`,
  )
  errorText.value = ''
}

function splitCell(): void {
  const table = selectedTable.value
  if (!table) {
    errorText.value = '请先选择表格'
    return
  }
  const row = Number.parseInt(rowInput.value, 10) - 1
  const col = Number.parseInt(colInput.value, 10) - 1
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) {
    errorText.value = '请填写有效的行号和列号'
    return
  }
  stage(
    { op: 'split_table_cell', index: table.index, row, col },
    `表格 #${table.index}：拆分第 ${row + 1} 行第 ${col + 1} 列的合并单元格`,
  )
  errorText.value = ''
}

function removePending(index: number): void {
  pending.value.splice(index, 1)
}

async function apply(): Promise<void> {
  if (!path.value || !pending.value.length) return
  applying.value = true
  errorText.value = ''
  try {
    report.value = await officeOoxml.patch(
      path.value,
      pending.value.map((item) => item.op),
      outPath.value,
    )
    pending.value = []
    toast.success('已生成新文件，原文件未改动')
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  } finally {
    applying.value = false
  }
}

async function copyPath(): Promise<void> {
  if (!report.value) return
  try {
    await navigator.clipboard.writeText(report.value.outputPath)
    toast.success('已复制输出路径')
  } catch {
    toast.error('复制失败')
  }
}

function close(): void {
  if (loading.value || applying.value) return
  emit('close')
}
</script>

<template>
  <NModal
    :show="props.open"
    preset="card"
    :style="{ width: '660px', maxWidth: '92vw' }"
    :bordered="false"
    title="Word 文档工具（OOXML）"
    @update:show="(value: boolean) => !value && close()"
  >
    <div class="flex flex-col gap-3 text-body-sm">
      <p class="text-caption leading-relaxed text-neutral-500">
        直接修改 docx 的 XML：样式、表格结构改动只落在目标 part，未编辑的内容（页眉页脚、批注、域、图表等）保持原样。
      </p>

      <div class="flex items-center gap-2">
        <button
          class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-hover"
          :disabled="loading || applying"
          @click="pick"
        >
          <FileText class="h-3.5 w-3.5" />
          选择 docx
        </button>
        <span class="min-w-0 flex-1 truncate text-caption text-neutral-500" :title="path">
          {{ path || '未选择文件' }}
        </span>
      </div>

      <p v-if="loading" class="flex items-center gap-1.5 text-caption text-neutral-500">
        <LoaderCircle class="h-3.5 w-3.5 animate-spin" /> 正在解析…
      </p>
      <p v-if="summary" class="rounded-lg border border-line bg-surface-raised px-3 py-2 text-caption text-neutral-600">
        {{ summary }}
      </p>

      <template v-if="inspected">
        <div class="grid gap-2 rounded-lg border border-line bg-white p-3">
          <p class="text-caption font-medium text-neutral-700">样式字体</p>
          <label class="grid gap-1 text-caption text-neutral-500">
            样式
            <AppSelect
              block
              :model-value="styleId"
              :options="styleOptions"
              aria-label="要修改的样式"
              @update:model-value="(value: string | number) => (styleId = String(value))"
            />
          </label>
          <div class="grid grid-cols-2 gap-2">
            <label class="grid gap-1 text-caption text-neutral-500">
              字体
              <input
                v-model="font"
                class="field-focus h-8 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                placeholder="如：宋体 / SimSun"
              />
            </label>
            <label class="grid gap-1 text-caption text-neutral-500">
              字号（可选，pt）
              <input
                v-model="sizePt"
                inputmode="decimal"
                class="field-focus h-8 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                placeholder="如：14"
              />
            </label>
          </div>
          <p class="text-micro text-neutral-400">
            会同时刷新使用该样式的段落里已有的直接格式（Word 中直接格式优先，只改样式可能看不到变化）。
          </p>
          <button
            class="mt-1 flex w-fit cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
            :disabled="applying || !styleId"
            @click="addStyleChange"
          >
            <Wand2 class="h-3.5 w-3.5" />
            加入改动
          </button>
        </div>

        <div v-if="inspected.revisions" class="grid gap-2 rounded-lg border border-line bg-white p-3">
          <p class="text-caption font-medium text-neutral-700">修订（{{ inspected.revisions }} 处）</p>
          <div class="flex flex-wrap gap-2">
            <button
              class="cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
              :disabled="applying"
              @click="addRevisionOp(true)"
            >
              接受全部修订
            </button>
            <button
              class="cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
              :disabled="applying"
              @click="addRevisionOp(false)"
            >
              拒绝全部修订
            </button>
          </div>
          <p class="text-micro text-neutral-400">
            接受会保留新增内容、删掉被删内容；拒绝反之。会重写 document.xml，建议单独应用（不要和按块下标的改动一起排队）。
          </p>
        </div>

        <div
          v-if="headerParagraphs.length || footerParagraphs.length"
          class="grid gap-2 rounded-lg border border-line bg-white p-3"
        >
          <p class="text-caption font-medium text-neutral-700">页眉 / 页脚</p>
          <template v-if="headerParagraphs.length">
            <label class="grid gap-1 text-caption text-neutral-500">
              页眉段落
              <AppSelect
                block
                :model-value="headerKey"
                :options="partOptions(headerParagraphs)"
                aria-label="要修改的页眉段落"
                @update:model-value="(value: string | number) => (headerKey = String(value))"
              />
            </label>
            <div class="flex items-end gap-2">
              <label class="grid flex-1 gap-1 text-caption text-neutral-500">
                页眉文字
                <input
                  v-model="headerText"
                  class="field-focus h-8 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                />
              </label>
              <button
                class="h-8 cursor-pointer rounded-lg border border-line bg-white px-2.5 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                :disabled="applying || !headerKey"
                @click="addPartText(headerParagraphs, headerKey, headerText, '页眉')"
              >
                加入改动
              </button>
            </div>
          </template>
          <template v-if="footerParagraphs.length">
            <label class="grid gap-1 text-caption text-neutral-500">
              页脚段落
              <AppSelect
                block
                :model-value="footerKey"
                :options="partOptions(footerParagraphs)"
                aria-label="要修改的页脚段落"
                @update:model-value="(value: string | number) => (footerKey = String(value))"
              />
            </label>
            <div class="flex items-end gap-2">
              <label class="grid flex-1 gap-1 text-caption text-neutral-500">
                页脚文字
                <input
                  v-model="footerText"
                  class="field-focus h-8 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                />
              </label>
              <button
                class="h-8 cursor-pointer rounded-lg border border-line bg-white px-2.5 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                :disabled="applying || !footerKey"
                @click="addPartText(footerParagraphs, footerKey, footerText, '页脚')"
              >
                加入改动
              </button>
            </div>
          </template>
          <p class="text-micro text-neutral-400">
            只替换选中段落的文字，页眉页脚里的表格、页码域、图片原样保留；多 run 不同格式或含域/超链接的段落会拒绝。
          </p>
        </div>

        <div v-if="notes.length" class="grid gap-2 rounded-lg border border-line bg-white p-3">
          <p class="text-caption font-medium text-neutral-700">脚注 / 尾注</p>
          <label class="grid gap-1 text-caption text-neutral-500">
            注释段落
            <AppSelect
              block
              :model-value="noteKey"
              :options="noteOptions(notes)"
              aria-label="要修改的脚注或尾注段落"
              @update:model-value="(value: string | number) => (noteKey = String(value))"
            />
          </label>
          <div class="flex items-end gap-2">
            <label class="grid flex-1 gap-1 text-caption text-neutral-500">
              注释文字
              <input
                v-model="noteText"
                class="field-focus h-8 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
              />
            </label>
            <button
              class="h-8 cursor-pointer rounded-lg border border-line bg-white px-2.5 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
              :disabled="applying || !noteKey"
              @click="addNoteText"
            >
              加入改动
            </button>
          </div>
          <p class="text-micro text-neutral-400">
            只替换选中段落的文字；脚注编号标记（footnoteRef）、脚注里的表格与格式原样保留。
          </p>
        </div>

        <div v-if="commentParagraphs.length" class="grid gap-2 rounded-lg border border-line bg-white p-3">
          <p class="text-caption font-medium text-neutral-700">批注</p>
          <label class="grid gap-1 text-caption text-neutral-500">
            批注段落
            <AppSelect
              block
              :model-value="commentKey"
              :options="commentOptions(commentParagraphs)"
              aria-label="要修改的批注段落"
              @update:model-value="(value: string | number) => (commentKey = String(value))"
            />
          </label>
          <div class="flex items-end gap-2">
            <label class="grid flex-1 gap-1 text-caption text-neutral-500">
              批注文字
              <input
                v-model="commentText"
                class="field-focus h-8 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
              />
            </label>
            <button
              class="h-8 cursor-pointer rounded-lg border border-line bg-white px-2.5 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
              :disabled="applying || !commentKey"
              @click="addCommentText"
            >
              加入改动
            </button>
          </div>
          <p class="text-micro text-neutral-400">
            只替换批注文字，作者、日期和正文里的批注范围标记原样保留。
          </p>
        </div>

        <div class="grid gap-2 rounded-lg border border-line bg-white p-3">
          <div class="flex items-center justify-between">
            <p class="text-caption font-medium text-neutral-700">图片（{{ images.length }}）</p>
            <button
              class="cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
              :disabled="applying"
              @click="insertImage"
            >
              插入图片（文末）
            </button>
          </div>
          <p v-if="!images.length" class="text-caption text-neutral-400">
            该文档还没有图片。
          </p>
          <div v-if="images.length" class="flex flex-wrap items-end gap-2">
            <label class="grid gap-1 text-caption text-neutral-500">
              宽（cm）
              <input
                v-model="imageWidthCm"
                inputmode="decimal"
                class="field-focus h-8 w-24 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                placeholder="留空按比例"
              />
            </label>
            <label class="grid gap-1 text-caption text-neutral-500">
              高（cm）
              <input
                v-model="imageHeightCm"
                inputmode="decimal"
                class="field-focus h-8 w-24 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                placeholder="留空按比例"
              />
            </label>
            <span class="pb-1.5 text-micro text-neutral-400">填好后点图片行的「尺寸」</span>
          </div>
          <ul v-else class="grid gap-1.5">
            <li
              v-for="image in images"
              :key="image.part"
              class="flex items-center justify-between gap-2 rounded-lg border border-line px-2.5 py-1.5"
            >
              <div class="min-w-0">
                <p class="truncate text-caption text-neutral-700" :title="image.part">
                  {{ image.part.replace('word/media/', '') }}
                  <span v-if="!image.used" class="ml-1 text-micro text-neutral-400">未引用</span>
                </p>
                <p class="text-micro text-neutral-400">
                  {{ image.extension.toUpperCase() }} · {{ formatBytes(image.size) }}
                </p>
              </div>
              <div class="flex shrink-0 gap-1.5">
                <button
                  class="cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                  :disabled="applying"
                  @click="replaceImage(image)"
                >
                  替换
                </button>
                <button
                  class="cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                  :disabled="applying || !image.used"
                  @click="resizeImage(image)"
                >
                  尺寸
                </button>
                <button
                  class="cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                  :disabled="applying || !image.used"
                  @click="deleteImage(image)"
                >
                  删除
                </button>
              </div>
            </li>
          </ul>
          <p class="text-micro text-neutral-400">
            替换只换图片内容，位置、尺寸、环绕方式都保留；插入会新建媒介文件、关系和内容类型，尺寸按原图像素自动换算。
            删除只移除正文引用，媒介文件会保留在包里（Word 会忽略未引用的图）。
          </p>
        </div>

        <div class="grid gap-2 rounded-lg border border-line bg-white p-3">
          <p class="text-caption font-medium text-neutral-700">表格结构</p>
          <p v-if="!tableBlocks.length" class="text-caption text-neutral-400">
            该文档没有可识别的表格。
          </p>
          <template v-else>
            <label class="grid gap-1 text-caption text-neutral-500">
              表格
              <AppSelect
                block
                :model-value="tableIndex"
                :options="tableOptions"
                aria-label="要修改的表格"
                @update:model-value="(value: string | number) => (tableIndex = String(value))"
              />
            </label>
            <div class="grid grid-cols-3 gap-2">
              <label class="grid gap-1 text-caption text-neutral-500">
                行号（从 1 开始）
                <input
                  v-model="rowInput"
                  inputmode="numeric"
                  class="field-focus h-8 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                />
              </label>
              <label class="grid gap-1 text-caption text-neutral-500">
                列号（从 1 开始）
                <input
                  v-model="colInput"
                  inputmode="numeric"
                  class="field-focus h-8 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                />
              </label>
              <label class="grid gap-1 text-caption text-neutral-500">
                插入位置
                <AppSelect
                  block
                  :model-value="position"
                  :options="positionOptions"
                  aria-label="插入位置"
                  @update:model-value="(value: string | number) => (position = value === 'before' ? 'before' : 'after')"
                />
              </label>
            </div>
            <div class="flex flex-wrap gap-2">
              <button
                class="cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                :disabled="applying || tableLocked"
                @click="tableOp('row', 'insert')"
              >
                插入行
              </button>
              <button
                class="cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                :disabled="applying || tableLocked"
                @click="tableOp('row', 'delete')"
              >
                删除行
              </button>
              <button
                class="cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                :disabled="applying || tableLocked"
                @click="tableOp('col', 'insert')"
              >
                插入列
              </button>
              <button
                class="cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                :disabled="applying || tableLocked"
                @click="tableOp('col', 'delete')"
              >
                删除列
              </button>
            </div>
            <p v-if="selectedTable?.merged" class="text-micro text-amber-600">
              该表格含合并单元格：增删行/列暂不支持（可先用「拆分单元格」拆开）；单元格文本仍可修改。
            </p>
            <p v-else class="text-micro text-neutral-400">
              新插入的行/列沿用相邻单元格的格式，文本为空。
            </p>

            <div class="mt-1 grid gap-1 border-t border-line pt-2">
              <div class="flex flex-wrap items-end gap-2">
                <label class="grid gap-1 text-caption text-neutral-500">
                  合并行数
                  <input
                    v-model="mergeRows"
                    inputmode="numeric"
                    class="field-focus h-8 w-20 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                  />
                </label>
                <label class="grid gap-1 text-caption text-neutral-500">
                  合并列数
                  <input
                    v-model="mergeCols"
                    inputmode="numeric"
                    class="field-focus h-8 w-20 rounded-lg border border-line px-2.5 text-body-sm text-neutral-800 outline-none"
                  />
                </label>
                <button
                  class="h-8 cursor-pointer rounded-lg border border-line bg-white px-2.5 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                  :disabled="applying || !selectedTable"
                  @click="mergeCells"
                >
                  合并单元格
                </button>
                <button
                  class="h-8 cursor-pointer rounded-lg border border-line bg-white px-2.5 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                  :disabled="applying || !selectedTable"
                  @click="splitCell"
                >
                  拆分单元格
                </button>
              </div>
              <p class="text-micro text-neutral-400">
                合并/拆分的起点用上面的行号与列号；区域里已有合并单元格会拒绝，拆分时指向合并区域任意一格都可以。
              </p>
            </div>

            <div class="mt-1 grid gap-1 border-t border-line pt-2">
              <label class="grid gap-1 text-caption text-neutral-500">
                单元格文本（第 {{ rowInput || '?' }} 行第 {{ colInput || '?' }} 列）
                <textarea
                  v-model="cellText"
                  rows="2"
                  class="field-focus resize-none rounded-lg border border-line px-2.5 py-1.5 text-body-sm text-neutral-800 outline-none"
                  :disabled="applying || !cellTextWritable"
                  placeholder="单元格内容"
                />
              </label>
              <p v-if="!cellTextWritable" class="text-micro text-amber-600">
                该单元格有多个段落，暂不支持整体改文本；请用 Word 编辑。
              </p>
              <button
                class="flex w-fit cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:text-neutral-300"
                :disabled="applying || !cellTextWritable"
                @click="addCellText"
              >
                写入单元格文本
              </button>
            </div>
          </template>
        </div>

        <div v-if="pending.length" class="rounded-lg border border-line bg-surface-raised p-3">
          <div class="flex items-center justify-between">
            <p class="text-caption font-medium text-neutral-700">待应用（{{ pending.length }}）</p>
            <button class="cursor-pointer text-caption text-neutral-500 hover:text-neutral-800" @click="pending = []">
              清空
            </button>
          </div>
          <ul class="mt-1 grid gap-1">
            <li
              v-for="(item, index) in pending"
              :key="`${item.label}-${index}`"
              class="flex items-center justify-between gap-2 text-caption text-neutral-600"
            >
              <span class="min-w-0 truncate">{{ item.label }}</span>
              <button
                class="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-neutral-400 hover:bg-surface-hover hover:text-neutral-700"
                title="移除"
                @click="removePending(index)"
              >
                <Trash2 class="h-3 w-3" />
              </button>
            </li>
          </ul>
          <button
            class="mt-2 flex w-fit cursor-pointer items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-body-sm font-medium text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-300"
            :disabled="applying"
            @click="apply"
          >
            <LoaderCircle v-if="applying" class="h-3.5 w-3.5 animate-spin" />
            <Wand2 v-else class="h-3.5 w-3.5" />
            应用并另存
          </button>
        </div>
      </template>

      <div v-if="report" class="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-caption text-emerald-800">
        <p class="font-medium">已生成：{{ report.outputPath }}</p>
        <p v-for="line in report.summaries" :key="line" class="mt-0.5">{{ line }}</p>
        <button class="mt-1 cursor-pointer text-emerald-700 underline" @click="copyPath">复制路径</button>
      </div>

      <p v-if="errorText" class="text-caption text-red-600">{{ errorText }}</p>
    </div>
  </NModal>
</template>
