<script setup lang="ts">
// SmartArt SVG 渲染：缩略图和放映复用同一套几何。
import { computed } from 'vue'
import { smartartLayout, type SmartArtText } from './smartartModel'
import type { SlideSmartArtElement } from '../../../types/office'

const props = defineProps<{ element: SlideSmartArtElement }>()
const layout = computed(() => smartartLayout(props.element))

function textX(text: SmartArtText): number {
  if (text.align === 'center') return text.x + text.width / 2
  if (text.align === 'right') return text.x + text.width
  return text.x
}

function textAnchor(text: SmartArtText): string {
  if (text.align === 'center') return 'middle'
  if (text.align === 'right') return 'end'
  return 'start'
}
</script>

<template>
  <svg
    :viewBox="`0 0 ${element.width} ${element.height}`"
    preserveAspectRatio="none"
    class="smartart-svg"
  >
    <rect
      v-for="(rect, index) in layout.rects"
      :key="`rect-${index}`"
      :x="rect.x"
      :y="rect.y"
      :width="rect.width"
      :height="rect.height"
      :rx="rect.radius"
      :fill="rect.fill"
      :stroke="rect.stroke"
      :stroke-width="rect.strokeWidth"
    />
    <polyline
      v-for="(line, index) in layout.lines"
      :key="`line-${index}`"
      :points="line.points.join(' ')"
      fill="none"
      :stroke="line.stroke"
      :stroke-width="line.strokeWidth"
      :stroke-dasharray="line.dash ? line.dash.join(' ') : undefined"
      stroke-linecap="round"
      stroke-linejoin="round"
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
.smartart-svg {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
