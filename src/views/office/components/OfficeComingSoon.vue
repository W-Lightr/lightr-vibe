<script setup lang="ts">
// 表格 / 演示模式的阶段占位：明确说明能力未接入，避免让用户误以为可编辑。
import { computed } from 'vue'
import { Presentation, Table2 } from 'lucide-vue-next'
import type { OfficeMode } from '../../../types/office'

const props = defineProps<{ mode: OfficeMode }>()

const content = computed(() =>
  props.mode === 'sheet'
    ? {
        title: '表格编辑器',
        description: '数据、公式与图表能力将在下一阶段接入。',
        bullets: ['从 JSON / CSV 生成工作簿', '公式与格式编辑', '图表与数据校验'],
      }
    : {
        title: '演示编辑器',
        description: '幻灯片画布与讲稿能力将在下一阶段接入。',
        bullets: ['从大纲生成演示稿', '画布与版式编辑', '导出真实 .pptx'],
      },
)

const icon = computed(() => (props.mode === 'sheet' ? Table2 : Presentation))
</script>

<template>
  <section class="flex min-h-0 flex-1 items-center justify-center bg-surface-app p-8">
    <div class="w-full max-w-lg rounded-card border border-line-subtle bg-surface-raised p-8 text-center shadow-elev-1">
      <span class="mx-auto flex h-12 w-12 items-center justify-center rounded-lg bg-surface-panel text-neutral-500">
        <component :is="icon" class="h-6 w-6" />
      </span>
      <h2 class="mt-4 text-title font-semibold text-neutral-900">{{ content.title }}</h2>
      <p class="mt-2 text-body text-neutral-500">{{ content.description }}</p>
      <div class="mt-5 flex flex-col gap-1.5 text-left">
        <div
          v-for="item in content.bullets"
          :key="item"
          class="rounded-lg bg-surface-panel px-3 py-2 text-body-sm text-neutral-600"
        >
          {{ item }}
        </div>
      </div>
      <p class="mt-5 text-caption text-neutral-500">下一阶段接入</p>
    </div>
  </section>
</template>
