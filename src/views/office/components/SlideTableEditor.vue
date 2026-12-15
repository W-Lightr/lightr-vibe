<script setup lang="ts">
// 表格内容编辑：用 TSV 文本快速改单元格，避免在 Konva 上做逐格输入。
import { ref } from 'vue'
import type { SlideTableElement } from '../../../types/office'

const props = defineProps<{ table: SlideTableElement }>()
const emit = defineEmits<{ save: [cells: string[][], header: boolean]; cancel: [] }>()

const text = ref(props.table.cells.map((row) => row.join('\t')).join('\n'))
const header = ref(props.table.header ?? true)

function parse(): string[][] {
  const rows = text.value
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line, index, all) => line.length > 0 || index < all.length - 1)
  const cols = Math.max(1, ...rows.map((line) => line.split('\t').length))
  const cells = rows.slice(0, 12).map((line) => {
    const parts = line.split('\t').slice(0, 8)
    while (parts.length < cols) parts.push('')
    return parts
  })
  while (cells.length < 2) cells.push(Array.from({ length: cols }, () => ''))
  return cells
}

function save(): void {
  emit('save', parse(), header.value)
}
</script>

<template>
  <div class="table-modal" @click.self="emit('cancel')">
    <div class="table-card">
      <div class="table-head">
        <span class="table-title">编辑表格</span>
        <span class="table-hint">每行一行，单元格用 Tab 分隔（最多 8 列 × 12 行）</span>
      </div>

      <textarea v-model="text" class="table-text" spellcheck="false" />

      <label class="table-check">
        <input v-model="header" type="checkbox" />
        首行作为表头
      </label>

      <div class="table-actions">
        <button class="table-cancel" @click="emit('cancel')">取消</button>
        <button class="table-save" @click="save">保存</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.table-modal {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(0 0 0 / 32%);
}

.table-card {
  width: 520px;
  max-width: calc(100vw - 48px);
  border: 1px solid #e3e6ea;
  border-radius: 12px;
  background: #fff;
  padding: 14px;
  box-shadow: 0 18px 48px rgb(0 0 0 / 18%);
}

.table-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-bottom: 8px;
}

.table-title {
  font-size: 13px;
  font-weight: 600;
  color: #232528;
}

.table-hint {
  font-size: 11px;
  color: #8a8f99;
}

.table-text {
  width: 100%;
  min-height: 180px;
  resize: vertical;
  border: 1px solid #e3e6ea;
  border-radius: 8px;
  padding: 8px 10px;
  font-family: Consolas, 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.6;
  color: #232528;
  outline: none;
}

.table-text:focus {
  border-color: #185abd;
  box-shadow: 0 0 0 2px rgb(24 90 189 / 12%);
}

.table-check {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  font-size: 12px;
  color: #4b5057;
  cursor: pointer;
}

.table-check input {
  accent-color: #185abd;
}

.table-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}

.table-cancel,
.table-save {
  height: 30px;
  border-radius: 6px;
  padding: 0 14px;
  font-size: 12px;
  cursor: pointer;
}

.table-cancel {
  border: 1px solid #e3e6ea;
  background: #fff;
  color: #4b5057;
}

.table-save {
  border: none;
  background: #185abd;
  color: #fff;
  font-weight: 500;
}

.table-save:hover {
  background: #124a9e;
}
</style>
