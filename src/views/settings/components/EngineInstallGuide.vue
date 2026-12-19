<script setup lang="ts">
// 安装指引卡：只对「不能一键 npm 安装」或安装后仍有前置条件的引擎展示。
import { computed } from 'vue'
import { BookOpen } from 'lucide-vue-next'
import type { EngineWire } from '../../../types/engine'
import { installGuide } from '../../../utils/engineInstallGuide'

const props = defineProps<{ engineId: EngineWire }>()
const guide = computed(() => installGuide(props.engineId))
</script>

<template>
  <section v-if="guide" class="card-surface flex flex-col gap-2 p-4 text-body-sm text-neutral-700">
    <div class="flex items-center gap-2">
      <BookOpen class="h-4 w-4 shrink-0 text-neutral-500" />
      <h3 class="flex-1 text-body font-medium text-neutral-900">安装指引</h3>
    </div>
    <p class="text-caption text-neutral-600">{{ guide.summary }}</p>
    <ol class="list-decimal space-y-1 pl-5 text-caption text-neutral-600">
      <li v-for="(step, index) in guide.steps" :key="index">{{ step }}</li>
    </ol>
    <div class="flex items-center gap-2 text-caption">
      <span class="shrink-0 text-neutral-500">启动命令</span>
      <code class="min-w-0 break-all rounded bg-surface-hover px-1.5 py-0.5 font-mono text-neutral-800">
        {{ guide.command }}
      </code>
    </div>
    <p v-if="guide.note" class="text-caption text-amber-700">{{ guide.note }}</p>
    <a
      v-if="guide.link"
      class="w-fit text-caption text-blue-600 hover:underline"
      :href="guide.link.url"
      target="_blank"
      rel="noreferrer"
    >
      {{ guide.link.label }}
    </a>
  </section>
</template>
