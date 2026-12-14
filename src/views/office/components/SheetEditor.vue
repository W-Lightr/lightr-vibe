<script setup lang="ts">
// Univer Sheets 表格编辑器 + WPS 风格功能区 + 左侧 AI 面板。
// 功能区按钮走 Univer Facade；AI 任务交给同一个 OfficeAiPanel（mode=sheet）。
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { createUniver, LocaleType, mergeLocales } from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import UniverPresetSheetsCoreZhCN from '@univerjs/preset-sheets-core/locales/zh-CN'
import '@univerjs/preset-sheets-core/lib/index.css'
import * as XLSX from 'xlsx'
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

const CONTAINER_ID = 'univer-sheet-container'
const props = defineProps<{ docId: string }>()
const SHEET_ID = `office-sheet-${props.docId}`
const SHEET_DRAFT_KEY = officeDraftKey('sheet', props.docId)
const SHEET_TITLE = '工作簿'

interface SheetDraft {
  version: 1
  values: unknown[][]
  updatedAt: number
}

interface SheetAiPanelExpose {
  runSheetAction: (instruction: string) => Promise<void>
  focusPrompt: () => void
}

function loadSheetDraft(): SheetDraft | null {
  try {
    const raw = localStorage.getItem(SHEET_DRAFT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SheetDraft>
    if (parsed.version !== 1 || !Array.isArray(parsed.values)) return null
    return parsed as SheetDraft
  } catch {
    return null
  }
}

function persistSheetDraft(values: unknown[][]): void {
  try {
    localStorage.setItem(
      SHEET_DRAFT_KEY,
      JSON.stringify({ version: 1, values, updatedAt: Date.now() } satisfies SheetDraft),
    )
  } catch {
    // 配额 / 隐私模式：不阻塞编辑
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
let syncTimer: ReturnType<typeof setTimeout> | null = null
let unlistenSheet: (() => void) | null = null
let commandDisposables: { dispose: () => void }[] = []
let applyingRemote = false

function currentSheet() {
  return univerAPI?.getActiveWorkbook()?.getActiveSheet() ?? null
}

function syncSheet(): void {
  if (applyingRemote) return
  const sheet = currentSheet()
  if (!sheet) return
  const values = sheet.getDataRange().getValues() as unknown[][]
  void updateSheetSnapshot(SHEET_ID, sheet.getSheetName(), values).catch(() => undefined)
  persistSheetDraft(values)
  touchRecent('sheet', SHEET_TITLE, props.docId)
}

function scheduleSync(): void {
  if (applyingRemote) return
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(syncSheet, 400)
}

function applyRemoteSheet(snapshot: SheetSnapshot): void {
  if (snapshot.sheetId !== SHEET_ID) return
  const sheet = currentSheet()
  if (!sheet) return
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
  persistSheetDraft(snapshot.values)
  touchRecent('sheet', SHEET_TITLE, props.docId)
}

function handleAiRequest(instruction: string): void {
  void aiPanelRef.value?.runSheetAction(instruction)
}

function openAiPanel(): void {
  aiPanelRef.value?.focusPrompt()
}

onMounted(async () => {
  const created = createUniver({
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
  const workbook = univerAPI.createWorkbook({ name: SHEET_TITLE })
  const sheet = workbook.getActiveSheet()
  if (sheet) {
    const draft = loadSheetDraft()
    if (draft && draft.values.length > 0) {
      const rows = draft.values.length
      const cols = Math.max(1, ...draft.values.map((row) => row.length))
      // 草稿里的空单元格是 null，Univer setValues 需要 '' 才按空单元格处理
      const values = draft.values.map((row) =>
        row.map((cell) => (cell === null || cell === undefined ? '' : cell)),
      ) as (string | number | boolean)[][]
      sheet.getRange(0, 0, rows, cols).setValues(values)
    } else {
      sheet.getRange('A1:C1').setValues([['项目', '金额', '备注']])
      sheet.getRange('A2:C2').setValues([['示例数据', 100, '可直接编辑']])
    }
    await registerSheetSnapshot(
      SHEET_ID,
      sheet.getSheetName(),
      sheet.getDataRange().getValues() as unknown[][],
    ).catch(() => undefined)
    touchRecent('sheet', SHEET_TITLE, props.docId)
    // 首次打开也落一份草稿：之后 AI 修改 / 撤销都有基线可恢复
    persistSheetDraft(sheet.getDataRange().getValues() as unknown[][])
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
})

onBeforeUnmount(() => {
  // 卸载前的最后一次编辑可能还在防抖窗口里，先补一次同步再销毁实例
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = null
    syncSheet()
  }
  commandDisposables.forEach((item) => item.dispose())
  commandDisposables = []
  unlistenSheet?.()
  unlistenSheet = null
  univer?.dispose()
  univer = null
  univerAPI = null
})

async function exportXlsx(): Promise<void> {
  if (exporting.value) return
  const workbook = univerAPI?.getActiveWorkbook()
  const sheet = workbook?.getActiveSheet()
  if (!sheet) {
    toast.warning('没有可导出的工作表')
    return
  }
  exporting.value = true
  try {
    const values = sheet.getDataRange().getValues()
    const worksheet = XLSX.utils.aoa_to_sheet(values)
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, worksheet, sheet.getSheetName() || 'Sheet1')
    const data = XLSX.write(book, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer
    const blob = new Blob([data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    const saved = await saveBlob(blob, '工作簿.xlsx')
    if (saved) toast.success('已导出 Excel 工作簿')
  } catch (error) {
    toast.error(`导出失败：${error instanceof Error ? error.message : String(error)}`)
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
      @ai-request="handleAiRequest"
      @open-ai="openAiPanel"
    />

    <div class="flex min-h-0 flex-1">
      <OfficeAiPanel ref="aiPanelRef" mode="sheet" side="left" />
      <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
        <SheetFormulaBar :api="univerAPI" :tick="sheetTick" />
        <div :id="CONTAINER_ID" class="min-h-0 flex-1 overflow-hidden" />
      </div>
    </div>
  </section>
</template>
