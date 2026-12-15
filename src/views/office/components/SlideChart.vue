<script setup lang="ts">
// 图表 Konva 渲染：复用 chartModel 的几何，不处理缩放（由 Stage 统一缩放）。
import { computed } from 'vue'
import { Group, Rect, Line, Circle, Wedge, Text as KonvaText } from 'vue-konva/core'
import 'konva/lib/shapes/Rect'
import 'konva/lib/shapes/Line'
import 'konva/lib/shapes/Circle'
import 'konva/lib/shapes/Wedge'
import 'konva/lib/shapes/Text'
import 'konva/lib/Group'
import { chartLayout, type ChartLine, type ChartText } from './chartModel'
import type { SlideChartElement } from '../../../types/office'

const props = defineProps<{ chart: SlideChartElement }>()
const emit = defineEmits<{ select: []; edit: []; dragend: [event: unknown] }>()

const layout = computed(() => chartLayout(props.chart))

const groupConfig = computed(() => ({
  x: props.chart.x,
  y: props.chart.y,
  draggable: true,
}))

function lineConfig(line: ChartLine): Record<string, unknown> {
  return {
    points: line.points,
    stroke: line.stroke,
    strokeWidth: line.strokeWidth,
    dash: line.dash,
    lineCap: 'round',
    lineJoin: 'round',
    listening: false,
  }
}

function textConfig(text: ChartText): Record<string, unknown> {
  return {
    x: text.x,
    y: text.y,
    width: text.width,
    text: text.text,
    fontSize: text.fontSize,
    fill: text.fill,
    align: text.align ?? 'left',
    fontStyle: text.bold ? 'bold' : 'normal',
    fontFamily: 'Arial, "Noto Sans SC", sans-serif',
    lineHeight: 1.2,
    listening: false,
  }
}

function wedgeConfig(wedge: { x: number; y: number; radius: number; angle: number; rotation: number; fill: string }) {
  return {
    x: wedge.x,
    y: wedge.y,
    radius: wedge.radius,
    angle: wedge.angle,
    rotation: wedge.rotation,
    fill: wedge.fill,
    stroke: '#ffffff',
    strokeWidth: 1,
    listening: false,
  }
}
</script>

<template>
  <Group
    :config="groupConfig"
    @click="emit('select')"
    @dblclick="emit('edit')"
    @dragend="emit('dragend', $event)"
  >
    <Rect :config="layout.background" />
    <Line v-for="(line, index) in layout.grid" :key="`grid-${index}`" :config="lineConfig(line)" />
    <Rect v-for="(bar, index) in layout.bars" :key="`bar-${index}`" :config="bar" />
    <Line
      v-for="(line, index) in layout.seriesLines"
      :key="`line-${index}`"
      :config="lineConfig(line)"
    />
    <Circle
      v-for="(dot, index) in layout.dots"
      :key="`dot-${index}`"
      :config="{ x: dot.x, y: dot.y, radius: dot.radius, fill: dot.fill, listening: false }"
    />
    <Wedge
      v-for="(wedge, index) in layout.wedges"
      :key="`wedge-${index}`"
      :config="wedgeConfig(wedge)"
    />
    <KonvaText
      v-for="(text, index) in layout.texts"
      :key="`text-${index}`"
      :config="textConfig(text)"
    />
    <Rect
      v-for="(swatch, index) in layout.legendSwatches"
      :key="`swatch-${index}`"
      :config="swatch"
    />
  </Group>
</template>
