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

const CONTAINER_ID = 'univer-sheet-container'

type UniverInstance = ReturnType<typeof createUniver>['univer']
type UniverApi = ReturnType<typeof createUniver>['univerAPI']

const toast = useMessage()
const exporting = ref(false)
let univer: UniverInstance | null = null
let univerAPI: UniverApi | null = null

onMounted(() => {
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
  const workbook = univerAPI.createWorkbook({ name: '工作簿' })
  const sheet = workbook.getActiveSheet()
  if (sheet) {
    sheet.getRange('A1:C1').setValues([['项目', '金额', '备注']])
    sheet.getRange('A2:C2').setValues([['示例数据', 100, '可直接编辑']])
  }
})

onBeforeUnmount(() => {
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
