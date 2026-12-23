<script setup lang="ts">
// Univer Sheets 表格编辑器 + WPS 风格功能区 + 左侧 AI 面板。
// 功能区按钮走 Univer Facade；AI 任务交给同一个 OfficeAiPanel（mode=sheet）。
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppearance } from '../../../composables/useAppearance'
import { useMessage } from 'naive-ui'
import { createUniver, LocaleType, mergeLocales } from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import UniverPresetSheetsCoreZhCN from '@univerjs/preset-sheets-core/locales/zh-CN'
import '@univerjs/preset-sheets-core/lib/index.css'
import type { IWorkbookData } from '@univerjs/presets'
import { exportSheetData, type ImportedSheet } from '../../../services/officeSheetImport'
import { saveBlob } from '../../../services/fileSave'
import {
  onSheetUpdated,
  registerSheetSnapshot,
  updateSheetSnapshot,
} from '../../../services/officeService'
import type { SheetSnapshot } from '../../../types/office'
import { touchRecent } from '../../../services/officeRecent'
import { officeDraftKey } from '../../../services/officeDrafts'
import OfficeAiPanel from './OfficeAiPanel.vue'
import SheetFormulaBar from './SheetFormulaBar.vue'
import SheetRibbon from './SheetRibbon.vue'
import { isOfficeAgentBusy } from '../../../composables/useOfficeAgent'

const props = defineProps<{ docId: string; active: boolean; title: string; initialImport?: ImportedSheet }>()
const emit = defineEmits<{ home: []; import: [] }>()
const CONTAINER_ID = `univer-sheet-${props.docId}`
const SHEET_ID = `office-sheet-${props.docId}`
const SHEET_DRAFT_KEY = officeDraftKey('sheet', props.docId)
const SHEET_TITLE = props.title

interface LegacySheetDraft {
  version: 1
  values: unknown[][]
  updatedAt: number
}

interface WorkbookDraft {
  version: 2
  workbook: IWorkbookData
  updatedAt: number
}

interface SheetAiPanelExpose {
  runSheetAction: (instruction: string) => Promise<void>
  focusPrompt: () => void
}

function loadSheetDraft(): LegacySheetDraft | WorkbookDraft | null {
  try {
    const raw = localStorage.getItem(SHEET_DRAFT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as LegacySheetDraft | WorkbookDraft
    if (parsed.version === 2 && Array.isArray(parsed.workbook?.sheetOrder)) return parsed
    return parsed.version === 1 && Array.isArray(parsed.values) ? parsed : null
  } catch {
    return null
  }
}

function persistSheetDraft(): boolean {
  if (props.initialImport) return false
  try {
    const workbook = univerAPI?.getActiveWorkbook()?.save()
    if (!workbook) return false
    localStorage.setItem(
      SHEET_DRAFT_KEY,
      JSON.stringify({ version: 2, workbook, updatedAt: Date.now() } satisfies WorkbookDraft),
    )
    return true
  } catch {
    return false
  }
}

type UniverInstance = ReturnType<typeof createUniver>['univer']
type UniverApi = ReturnType<typeof createUniver>['univerAPI']

const toast = useMessage()
const exporting = ref(false)
/** 选区 / 命令计数：驱动 SheetRibbon 的 active state */
const sheetTick = ref(0)
const aiPanelRef = ref<SheetAiPanelExpose | null>(null)
let univer: UniverInstance | null = null
let univerAPI: UniverApi | null = null
const { isDark } = useAppearance()
watch(isDark, (dark) => univerAPI?.toggleDarkMode(dark))
let syncTimer: ReturnType<typeof setTimeout> | null = null
let unlistenSheet: (() => void) | null = null
let commandDisposables: { dispose: () => void }[] = []
let applyingRemote = false
let targetSheetId: string | undefined
let disposed = false

async function prepareSheet() {
  const sheet = currentSheet()
  if (!sheet) throw new Error('请等待工作表加载完成')
  targetSheetId = sheet.getSheetId()
  await updateSheetSnapshot(SHEET_ID, sheet.getSheetName(), sheet.getDataRange().getValues() as unknown[][])
}

function currentSheet() {
  return univerAPI?.getActiveWorkbook()?.getActiveSheet() ?? null
}

function fileSnapshot(): string {
  return JSON.stringify(univerAPI?.getActiveWorkbook()?.save())
}
let fileBaseline = ''

function saveNow(exported = false): boolean | Promise<boolean> {
  if (props.initialImport) return exportXlsx()
  const saved = persistSheetDraft()
    && touchRecent('sheet', SHEET_TITLE, props.docId, true)
  if (saved) toast.success(exported ? '已导出 Excel 工作簿' : '工作簿已保存')
  else toast.error('保存失败，请检查本地空间或导出文件')
  return saved
}
defineExpose({ saveNow, hasChanges: () => props.initialImport ? !!fileBaseline && fileBaseline !== fileSnapshot() : !!syncTimer })

function syncSheet(): void {
  if (applyingRemote) return
  const sheet = currentSheet()
  if (!sheet) return
  const values = sheet.getDataRange().getValues() as unknown[][]
  if (!isOfficeAgentBusy(SHEET_ID) || sheet.getSheetId() === targetSheetId) {
    void updateSheetSnapshot(SHEET_ID, sheet.getSheetName(), values).catch(() => undefined)
  }
  if (persistSheetDraft()) touchRecent('sheet', SHEET_TITLE, props.docId)
}

function scheduleSync(): void {
  if (applyingRemote) return
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(syncSheet, 400)
}

function applyRemoteSheet(snapshot: SheetSnapshot): void {
  if (snapshot.sheetId !== SHEET_ID) return
  const sheet = targetSheetId ? univerAPI?.getActiveWorkbook()?.getSheetBySheetId(targetSheetId) : currentSheet()
  if (!sheet || sheet.getSheetName() !== snapshot.sheetName) {
    toast.warning('目标工作表已变更，未写入 AI 结果。请检查工作表后重试。')
    return
  }
  const current = sheet.getDataRange().getValues() as unknown[][]
  const rows = snapshot.values.length
  const cols = Math.max(1, ...snapshot.values.map((row) => row.length))
  const oldRows = Math.max(1, current.length)
  const oldCols = Math.max(1, ...current.map((row) => row.length))
  applyingRemote = true
  try {
    const values = snapshot.values.map((row) =>
      row.map((cell) => (cell === null ? '' : cell)),
    ) as (string | number | boolean)[][]
    // 多清一段缓冲，确保撤销后旧行/列不残留。
    sheet
      .getRange(0, 0, Math.max(rows, oldRows) + 20, Math.max(cols, oldCols) + 5)
      .clearContent()
    sheet.getRange(0, 0, rows, cols).setValues(values)
  } finally {
    applyingRemote = false
  }
  // AI 修改 / 撤销后同样落草稿，否则回到首页再进来会读到旧数据
  if (persistSheetDraft()) touchRecent('sheet', SHEET_TITLE, props.docId)
}

function handleAiRequest(instruction: string): void {
  void aiPanelRef.value?.runSheetAction(instruction)
}

function openAiPanel(): void {
  aiPanelRef.value?.focusPrompt()
}

onMounted(async () => {
  const created = createUniver({
    darkMode: isDark.value,
    locale: LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: mergeLocales(UniverPresetSheetsCoreZhCN),
    },
    presets: [
      UniverSheetsCorePreset({
        container: CONTAINER_ID,
        // 用我们自己的功能区 / 标题栏；保留 Univer 的公式栏与底部工作表栏
        header: false,
        toolbar: false,
        menu: {},
      }),
    ],
  })
  univer = created.univer
  univerAPI = created.univerAPI
  const draft = props.initialImport ? null : loadSheetDraft()
  const initial = props.initialImport?.workbook ?? (draft?.version === 2 ? draft.workbook : undefined)
  const workbook = univerAPI.createWorkbook({ ...initial, name: SHEET_TITLE })
  const sheet = workbook.getActiveSheet()
  if (sheet) {
    if (draft?.version === 1 && draft.values.length > 0) {
      const rows = draft.values.length
      const cols = Math.max(1, ...draft.values.map((row) => row.length))
      // 草稿里的空单元格是 null，Univer setValues 需要 '' 才按空单元格处理
      const values = draft.values.map((row) =>
        row.map((cell) => (cell === null || cell === undefined ? '' : cell)),
      ) as (string | number | boolean)[][]
      sheet.getRange(0, 0, rows, cols).setValues(values)
    } else if (!initial) {
      sheet.getRange('A1:C1').setValues([['项目', '金额', '备注']])
      sheet.getRange('A2:C2').setValues([['示例数据', 100, '可直接编辑']])
    }
    await registerSheetSnapshot(
      SHEET_ID,
      sheet.getSheetName(),
      sheet.getDataRange().getValues() as unknown[][],
    ).catch(() => undefined)
    if (disposed) return
    if (props.initialImport) fileBaseline = fileSnapshot()
    else touchRecent('sheet', SHEET_TITLE, props.docId)
  }

  const active = univerAPI.getActiveWorkbook()
  if (active) {
    commandDisposables = [
      active.onSelectionChange(() => {
        sheetTick.value += 1
      }),
      active.onCommandExecuted(() => {
        sheetTick.value += 1
        scheduleSync()
      }),
    ]
  }
  unlistenSheet = await onSheetUpdated(applyRemoteSheet)
  if (disposed) unlistenSheet?.()
  else window.addEventListener('beforeunload', flushSheet)
})

function flushSheet() {
  // 卸载前的最后一次编辑可能还在防抖窗口里，先补一次同步再销毁实例
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = null
    syncSheet()
  }
}

onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('beforeunload', flushSheet)
  flushSheet()
  commandDisposables.forEach((item) => item.dispose())
  commandDisposables = []
  unlistenSheet?.()
  unlistenSheet = null
  univer?.dispose()
  univer = null
  univerAPI = null
})

async function exportXlsx(): Promise<boolean> {
  if (exporting.value) return false
  const workbook = univerAPI?.getActiveWorkbook()
  if (!workbook) {
    toast.warning('没有可导出的工作表')
    return false
  }
  const snapshot = props.initialImport ? fileSnapshot() : ''
  exporting.value = true
  try {
    const data = exportSheetData(workbook.save())
    const blob = new Blob([data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    const saved = await saveBlob(blob, `${SHEET_TITLE}.xlsx`)
    if (!saved) return false
    if (!props.initialImport) return saveNow(true)
    fileBaseline = snapshot
    toast.success('已导出 Excel 工作簿')
    return fileBaseline === fileSnapshot()
  } catch (error) {
    toast.error(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    return false
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col bg-surface-app">
    <SheetRibbon
      :api="univerAPI"
      :tick="sheetTick"
      :exporting="exporting"
      @export="exportXlsx"
      @save="saveNow()"
      @home="emit('home')"
      @import="emit('import')"
      @ai-request="handleAiRequest"
      @open-ai="openAiPanel"
    />

    <div class="flex min-h-0 flex-1">
      <OfficeAiPanel ref="aiPanelRef" :active="active" :resource-id="SHEET_ID" :prepare-sheet="prepareSheet" mode="sheet" side="left" />
      <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
        <SheetFormulaBar :api="univerAPI" :tick="sheetTick" />
        <div :id="CONTAINER_ID" class="min-h-0 flex-1 overflow-hidden" />
      </div>
    </div>
  </section>
</template>
