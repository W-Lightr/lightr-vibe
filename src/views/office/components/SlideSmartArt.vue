<script setup lang="ts">
// SmartArt Konva 渲染：几何来自 smartartModel。
import { computed } from 'vue'
import { Group, Rect, Line, Text as KonvaText } from 'vue-konva/core'
import 'konva/lib/shapes/Rect'
import 'konva/lib/shapes/Line'
import 'konva/lib/shapes/Text'
import 'konva/lib/Group'
import { smartartLayout, type SmartArtText } from './smartartModel'
import type { SlideSmartArtElement } from '../../../types/office'

const props = defineProps<{ element: SlideSmartArtElement }>()
const emit = defineEmits<{ select: []; edit: []; dragend: [event: unknown] }>()

const layout = computed(() => smartartLayout(props.element))
const groupConfig = computed(() => ({
  x: props.element.x,
  y: props.element.y,
  draggable: true,
}))

function textConfig(text: SmartArtText): Record<string, unknown> {
  return {
    x: text.x,
    y: text.y,
    width: text.width,
    height: text.height,
    text: text.text,
    fontSize: text.fontSize,
    fill: text.fill,
    align: text.align ?? 'left',
    fontStyle: text.bold ? 'bold' : 'normal',
    fontFamily: 'Arial, "Noto Sans SC", sans-serif',
    lineHeight: 1.2,
    verticalAlign: 'middle',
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
    <Rect
      v-for="(rect, index) in layout.rects"
      :key="`rect-${index}`"
      :config="{
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        fill: rect.fill,
        cornerRadius: rect.radius,
        stroke: rect.stroke,
        strokeWidth: rect.strokeWidth,
        listening: false,
      }"
    />
    <Line
      v-for="(line, index) in layout.lines"
      :key="`line-${index}`"
      :config="{
        points: line.points,
        stroke: line.stroke,
        strokeWidth: line.strokeWidth,
        dash: line.dash,
        lineCap: 'round',
        lineJoin: 'round',
        listening: false,
      }"
    />
    <KonvaText
      v-for="(text, index) in layout.texts"
      :key="`text-${index}`"
      :config="textConfig(text)"
    />
  </Group>
</template>
