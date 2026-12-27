<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Globe, Image, PenTool, Sparkles } from 'lucide-vue-next'
import { mediaAvailability, type MediaOptions } from './slideMedia'

const props = defineProps<{ options: MediaOptions; busy: boolean; count?: number }>()
const emit = defineEmits<{ change: [options: MediaOptions] }>()
const availability = ref({ gallery: false, generate: false })
const checked = ref(false)
const sources = [
  { key: 'svg', label: 'SVG 插画', icon: PenTool },
  { key: 'gallery', label: '我的图库', icon: Image },
  { key: 'web', label: '联网配图', icon: Globe },
  { key: 'generate', label: 'AI 生图', icon: Sparkles },
] as const
const densities = [
  { key: 'low', label: '简约' }, { key: 'medium', label: '适中' }, { key: 'high', label: '丰富' },
] as const

function enabled(key: typeof sources[number]['key']) {
  return key === 'svg' || key === 'web' || props.options[key] || availability.value[key]
}

onMounted(async () => {
  try {
    availability.value = await mediaAvailability()
  } finally {
    checked.value = true
  }
})
</script>

<template>
  <fieldset class="min-w-0 space-y-2 border-t border-line pt-2" :disabled="busy">
    <div class="flex items-center justify-between text-caption">
      <span class="font-medium text-neutral-900">配图来源</span>
      <span class="text-neutral-500">可多选</span>
    </div>
    <div class="grid grid-cols-2 gap-1.5">
      <label v-for="source in sources" :key="source.key"
        class="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-2 text-caption"
        :class="[options[source.key] ? 'border-neutral-800 bg-surface-hover text-neutral-900' : 'border-line',
          !enabled(source.key) && 'cursor-not-allowed opacity-50']">
        <component :is="source.icon" class="size-3.5 shrink-0" />
        <span>{{ source.label }}</span>
        <input type="checkbox" class="ml-auto size-3.5 accent-neutral-900" :checked="options[source.key]"
          :disabled="!enabled(source.key)" :aria-label="source.label"
          @change="emit('change', { ...options, [source.key]: !options[source.key] })" />
      </label>
    </div>
    <div v-if="count !== undefined" class="flex items-center justify-between text-caption">
      <span>配图丰富度</span>
      <div class="flex rounded-lg bg-surface-panel p-0.5">
        <button v-for="item in densities" :key="item.key" type="button"
          class="cursor-pointer rounded-md px-2.5 py-1" :aria-pressed="options.density === item.key"
          :class="options.density === item.key ? 'bg-white font-medium text-neutral-900 shadow-sm' : 'text-neutral-500'"
          @click="emit('change', { ...options, density: item.key })">{{ item.label }}</button>
      </div>
    </div>
    <div class="space-y-1 text-caption leading-relaxed text-neutral-500" aria-live="polite">
      <p v-if="checked && !availability.generate">生图需在图片工作室配置渠道并启用 Agent 工具。</p>
      <p v-if="checked && !availability.gallery">图库暂无可用作品。</p>
      <p v-if="options.generate" class="text-amber-800">优先生图，最多 {{ count ?? 1 }} 张。{{ count !== undefined ? '样页也可能计费，成稿复用样图。' : '可能产生费用。' }}</p>
      <p v-if="options.web">将向公共图库发送检索关键词。</p>
      <p v-if="!options.generate && !options.web && !options.gallery && !options.svg">未选来源，将不添加图片。</p>
    </div>
  </fieldset>
</template>
