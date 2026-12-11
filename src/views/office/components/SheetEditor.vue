<script setup lang="ts">
// Univer Sheets 表格编辑器：可视化编辑 + 导出当前工作表为 .xlsx。
// why: 表格模式先打通「可编辑 + 可导出」，不引入 Univer 商业 exchange。
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { FileDown } from 'lucide-vue-next'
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

const CONTAINER_ID = 'univer-sheet-container'
const SHEET_ID = 'office-sheet'
const SHEET_DRAFT_KEY = 'lightr.office.sheetDraft.v1'
const SHEET_TITLE = '工作簿'

interface SheetDraft {
  version: 1
  values: unknown[][]
  updatedAt: number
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
let univer: UniverInstance | null = null
let univerAPI: UniverApi | null = null
let syncTimer: ReturnType<typeof setTimeout> | null = null
let unlistenSheet: (() => void) | null = null
let commandDisposable: { dispose: () => void } | null = null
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
  touchRecent('sheet', SHEET_TITLE)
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
  touchRecent('sheet', SHEET_TITLE)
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
    touchRecent('sheet', SHEET_TITLE)
    // 首次打开也落一份草稿：之后 AI 修改 / 撤销都有基线可恢复
    persistSheetDraft(sheet.getDataRange().getValues() as unknown[][])
  }
  commandDisposable = univerAPI.addEvent(univerAPI.Event.CommandExecuted, () => {
    scheduleSync()
  })
  unlistenSheet = await onSheetUpdated(applyRemoteSheet)
})

onBeforeUnmount(() => {
  // 卸载前的最后一次编辑可能还在防抖窗口里，先补一次同步再销毁实例
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = null
    syncSheet()
  }
  commandDisposable?.dispose()
  commandDisposable = null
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
    <div class="flex h-12 shrink-0 items-center gap-3 border-b border-line-subtle bg-surface-raised px-4">
      <span class="text-title font-semibold text-neutral-900">表格</span>
      <span class="text-caption text-neutral-500">Univer Sheets</span>
      <span class="flex-1" />
      <button
        class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-surface-raised px-2.5 py-1.5 text-caption font-medium text-neutral-700 transition-colors hover:bg-surface-hover hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="exporting"
        @click="exportXlsx"
      >
        <FileDown class="h-3.5 w-3.5" />
        {{ exporting ? '导出中…' : '导出 Excel' }}
      </button>
    </div>

    <div :id="CONTAINER_ID" class="min-h-0 flex-1 overflow-hidden" />

    <footer class="flex h-8 shrink-0 items-center justify-between border-t border-line-subtle bg-surface-raised px-4 text-caption text-neutral-500">
      <span>表格模式 · 支持单元格编辑、公式与格式</span>
      <span>导出当前工作表</span>
    </footer>
  </section>
</template>
