<script setup lang="ts">
// 图表数据编辑：TSV（第一行 = 分类 + 系列名），类型/标题/图例一并修改。
import { ref } from 'vue'
import type { SlideChartElement, SlideChartSeries } from '../../../types/office'

const props = defineProps<{ chart: SlideChartElement }>()
const emit = defineEmits<{
  save: [
    payload: {
      kind: SlideChartElement['kind']
      title: string
      legend: boolean
      stacked: boolean
      showValues: boolean
      categories: string[]
      series: SlideChartSeries[]
    },
  ]
  cancel: []
}>()

const kind = ref<SlideChartElement['kind']>(props.chart.kind)
const title = ref(props.chart.title ?? '')
const legend = ref(props.chart.legend !== false)
const stacked = ref(props.chart.stacked === true)
const showValues = ref(props.chart.showValues === true)
const text = ref(
  [
    ['分类', ...props.chart.series.map((series) => series.name)].join('\t'),
    ...props.chart.categories.map((category, index) =>
      [category, ...props.chart.series.map((series) => String(series.values[index] ?? 0))].join('\t'),
    ),
  ].join('\n'),
)

const kinds: { value: SlideChartElement['kind']; label: string }[] = [
  { value: 'bar', label: '柱状图' },
  { value: 'line', label: '折线图' },
  { value: 'pie', label: '饼图' },
]

function parse(): { categories: string[]; series: SlideChartSeries[] } {
  const rows = text.value
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line, index, all) => line.length > 0 || index < all.length - 1)
  const header = (rows[0] ?? '').split('\t')
  const names = header
    .slice(1)
    .map((name, index) => name.trim() || `系列 ${index + 1}`)
  const dataRows = rows.slice(1)
  const categories = dataRows.map(
    (line, index) => line.split('\t')[0]?.trim() || `分类 ${index + 1}`,
  )
  const safeCategories = categories.length > 0 ? categories : ['分类 1']
  const series = names.map((name, seriesIndex) => ({
    name,
    values: safeCategories.map((_, rowIndex) => {
      const cell = dataRows[rowIndex]?.split('\t')[seriesIndex + 1] ?? '0'
      const value = Number(cell)
      return Number.isFinite(value) ? value : 0
    }),
  }))
  return { categories: safeCategories, series }
}

function save(): void {
  const parsed = parse()
  emit('save', {
    kind: kind.value,
    title: title.value.trim(),
    legend: legend.value,
    stacked: stacked.value,
    showValues: showValues.value,
    categories: parsed.categories,
    series: parsed.series,
  })
}
</script>

<template>
  <div class="chart-modal" @click.self="emit('cancel')">
    <div class="chart-card">
      <div class="chart-head">
        <span class="chart-title">编辑图表</span>
        <span class="chart-hint">第一行是分类 + 系列名；每行一个分类，单元格用 Tab 分隔</span>
      </div>

      <div class="chart-row">
        <div class="chart-kinds">
          <button
            v-for="option in kinds"
            :key="option.value"
            class="chart-kind"
            :class="{ active: kind === option.value }"
            @click="kind = option.value"
          >
            {{ option.label }}
          </button>
        </div>
        <input v-model="title" class="chart-title-input" placeholder="图表标题（可选）" />
      </div>

      <textarea v-model="text" class="chart-text" spellcheck="false" />

      <label class="chart-check">
        <input v-model="legend" type="checkbox" />
        显示图例
      </label>
      <label class="chart-check">
        <input v-model="showValues" type="checkbox" />
        显示数值
      </label>
      <label v-if="kind === 'bar'" class="chart-check">
        <input v-model="stacked" type="checkbox" />
        堆叠柱
      </label>

      <div class="chart-actions">
        <button class="chart-cancel" @click="emit('cancel')">取消</button>
        <button class="chart-save" @click="save">保存</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chart-modal {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(0 0 0 / 32%);
}

.chart-card {
  width: 560px;
  max-width: calc(100vw - 48px);
  border: 1px solid #e3e6ea;
  border-radius: 12px;
  background: #fff;
  padding: 14px;
  box-shadow: 0 18px 48px rgb(0 0 0 / 18%);
}

.chart-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-bottom: 8px;
}

.chart-title {
  font-size: 13px;
  font-weight: 600;
  color: #232528;
}

.chart-hint {
  font-size: 11px;
  color: #8a8f99;
}

.chart-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.chart-kinds {
  display: flex;
  gap: 4px;
}

.chart-kind {
  height: 26px;
  border: 1px solid #e3e6ea;
  border-radius: 6px;
  background: #fff;
  padding: 0 10px;
  font-size: 11.5px;
  color: #4b5057;
  cursor: pointer;
}

.chart-kind.active {
  border-color: #185abd;
  background: #eef4fd;
  color: #185abd;
}

.chart-title-input {
  flex: 1;
  min-width: 0;
  height: 26px;
  border: 1px solid #e3e6ea;
  border-radius: 6px;
  padding: 0 8px;
  font-size: 12px;
  color: #232528;
  outline: none;
}

.chart-title-input:focus {
  border-color: #185abd;
  box-shadow: 0 0 0 2px rgb(24 90 189 / 12%);
}

.chart-text {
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

.chart-text:focus {
  border-color: #185abd;
  box-shadow: 0 0 0 2px rgb(24 90 189 / 12%);
}

.chart-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 8px 16px 0 0;
  font-size: 12px;
  color: #4b5057;
  cursor: pointer;
}

.chart-check input {
  accent-color: #185abd;
}

.chart-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}

.chart-cancel,
.chart-save {
  height: 30px;
  border-radius: 6px;
  padding: 0 14px;
  font-size: 12px;
  cursor: pointer;
}

.chart-cancel {
  border: 1px solid #e3e6ea;
  background: #fff;
  color: #4b5057;
}

.chart-save {
  border: none;
  background: #185abd;
  color: #fff;
  font-weight: 500;
}

.chart-save:hover {
  background: #124a9e;
}
</style>
