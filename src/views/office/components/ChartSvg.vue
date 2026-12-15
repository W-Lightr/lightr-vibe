<script setup lang="ts">
// 图表 SVG 渲染：缩略图和放映复用 chartModel，避免再创建 Konva 实例。
import { computed } from 'vue'
import { chartLayout, type ChartLine, type ChartText, type ChartWedge } from './chartModel'
import type { SlideChartElement } from '../../../types/office'

const props = defineProps<{ chart: SlideChartElement }>()
const layout = computed(() => chartLayout(props.chart))

function polylinePoints(points: number[]): string {
  const parts: string[] = []
  for (let index = 0; index + 1 < points.length; index += 2) {
    parts.push(`${points[index]},${points[index + 1]}`)
  }
  return parts.join(' ')
}

function dashArray(line: ChartLine): string {
  return line.dash && line.dash.length > 0 ? line.dash.join(' ') : ''
}

function wedgePath(wedge: ChartWedge): string {
  const start = (wedge.rotation * Math.PI) / 180
  const end = ((wedge.rotation + wedge.angle) * Math.PI) / 180
  const x1 = wedge.x + wedge.radius * Math.cos(start)
  const y1 = wedge.y + wedge.radius * Math.sin(start)
  const x2 = wedge.x + wedge.radius * Math.cos(end)
  const y2 = wedge.y + wedge.radius * Math.sin(end)
  const large = wedge.angle > 180 ? 1 : 0
  return `M ${wedge.x} ${wedge.y} L ${x1} ${y1} A ${wedge.radius} ${wedge.radius} 0 ${large} 1 ${x2} ${y2} Z`
}

function textAnchor(text: ChartText): string {
  if (text.align === 'center') return 'middle'
  if (text.align === 'right') return 'end'
  return 'start'
}

function textX(text: ChartText): number {
  if (text.align === 'center' && text.width) return text.x + text.width / 2
  if (text.align === 'right' && text.width) return text.x + text.width
  return text.x
}
</script>

<template>
  <svg
    :viewBox="`0 0 ${layout.width} ${layout.height}`"
    preserveAspectRatio="none"
    class="chart-svg"
  >
    <rect :width="layout.width" :height="layout.height" :fill="layout.background.fill" />
    <line
      v-for="(line, index) in layout.grid"
      :key="`grid-${index}`"
      :x1="line.points[0]"
      :y1="line.points[1]"
      :x2="line.points[2]"
      :y2="line.points[3]"
      :stroke="line.stroke"
      :stroke-width="line.strokeWidth"
      :stroke-dasharray="dashArray(line)"
    />
    <rect
      v-for="(bar, index) in layout.bars"
      :key="`bar-${index}`"
      :x="bar.x"
      :y="bar.y"
      :width="bar.width"
      :height="bar.height"
      :fill="bar.fill"
    />
    <polyline
      v-for="(line, index) in layout.seriesLines"
      :key="`line-${index}`"
      :points="polylinePoints(line.points)"
      :stroke="line.stroke"
      :stroke-width="line.strokeWidth"
      fill="none"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <circle
      v-for="(dot, index) in layout.dots"
      :key="`dot-${index}`"
      :cx="dot.x"
      :cy="dot.y"
      :r="dot.radius"
      :fill="dot.fill"
    />
    <path
      v-for="(wedge, index) in layout.wedges"
      :key="`wedge-${index}`"
      :d="wedgePath(wedge)"
      :fill="wedge.fill"
      stroke="#ffffff"
      stroke-width="1"
    />
    <rect
      v-for="(swatch, index) in layout.legendSwatches"
      :key="`swatch-${index}`"
      :x="swatch.x"
      :y="swatch.y"
      :width="swatch.width"
      :height="swatch.height"
      :fill="swatch.fill"
    />
    <text
      v-for="(text, index) in layout.texts"
      :key="`text-${index}`"
      :x="textX(text)"
      :y="text.y + text.fontSize"
      :font-size="text.fontSize"
      :fill="text.fill"
      :font-weight="text.bold ? 700 : 400"
      :text-anchor="textAnchor(text)"
      font-family="Arial, 'Noto Sans SC', sans-serif"
    >
      {{ text.text }}
    </text>
  </svg>
</template>

<style scoped>
.chart-svg {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
