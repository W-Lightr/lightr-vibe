<script setup lang="ts">
import { computed } from 'vue'
import { NDropdown } from 'naive-ui'
import type { OfficeMode } from '../../../types/office'

const props = defineProps<{ kind: OfficeMode; exporting: boolean; canOoxmlExport?: boolean }>()
const emit = defineEmits<{ home: []; import: []; save: []; export: []; exportOoxml: [] }>()
const formats = { doc: 'Word', sheet: 'Excel', slide: 'PPT' }
const options = computed(() => [
  { key: 'home', label: '返回最近文件' },
  { key: 'import', label: '打开本地文件…' },
  { key: 'save', label: '保存草稿' },
  { type: 'divider', key: 'divider' },
  { key: 'export', label: props.exporting ? '导出中…' : '导出 ' + formats[props.kind], disabled: props.exporting },
  ...(props.kind === 'doc' && props.canOoxmlExport
    ? [{ key: 'exportOoxml', label: '导出保真副本（OOXML）', disabled: props.exporting }]
    : []),
])

function choose(key: string) {
  if (key === 'home') emit('home')
  if (key === 'import') emit('import')
  if (key === 'save') emit('save')
  if (key === 'export' && !props.exporting) emit('export')
  if (key === 'exportOoxml' && !props.exporting) emit('exportOoxml')
}
</script>

<template>
  <NDropdown trigger="click" placement="bottom-start" :options="options" @select="choose">
    <button class="mr-1.5 h-7 shrink-0 cursor-pointer rounded bg-[#185abd] px-4 text-body-sm font-semibold text-white hover:bg-[#124a9e]"
      type="button" aria-haspopup="menu" @mousedown.prevent>文件</button>
  </NDropdown>
</template>
