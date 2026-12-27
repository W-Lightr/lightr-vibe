<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, Check, ChevronRight, LoaderCircle, Pause, Play, Presentation, RefreshCw } from 'lucide-vue-next'
import type { SlidePage } from '../../../types/office'
import type { DeckSpec, SlideSpec } from './deckTemplates'
import { batchCount, buildDesignedDeck, recommendedDesign, templateChoices } from './slideDesign'
import { illustrationSvg } from './slideIllustration'
import SlideMediaPicker from './SlideMediaPicker.vue'
import type { MediaOptions } from './slideMedia'
import { visualPages } from './slideVisualPlan'
import SlidePreview from './SlidePreview.vue'
import type { SlideTheme } from './slideTheme'

const props = defineProps<{
  spec: DeckSpec | null
  stage: 'conversation' | 'outlining' | 'outline' | 'template' | 'preview' | 'generating' | 'paused' | 'review' | 'done'
  busy: boolean
  progress: number
  note: string
  samples: SlidePage[]
  error: string
  batch?: number
  media?: MediaOptions
}>()
const emit = defineEmits<{ action: [name: string, theme?: SlideTheme], batch: [batch: number], media: [options: MediaOptions] }>()

const titles = {
  conversation: '演示需求', outlining: '正在编写大纲', outline: '确认大纲',
  template: '选择模板', preview: '预览设计', generating: '正在生成',
  paused: '已暂停', review: '正在检查排版', done: '演示已生成',
}
const localBatch = ref(0)
const batch = computed(() => props.batch ?? localBatch.value)
const count = computed(() => props.spec?.pages.length ?? 0)
const recommendation = computed(() => props.spec && recommendedDesign(props.spec))
// 缩略图只用本机插画，不触发联网和计费请求。
function coverPreview(spec: DeckSpec, theme: SlideTheme) {
  const item = { ...spec.pages[0] }
  const preview = { ...spec, theme, pages: [item] }
  if (props.media?.svg && visualPages(spec, props.media).includes(0)) {
    item.imageSrc = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(illustrationSvg(preview, 0))
  }
  return buildDesignedDeck(preview)[0]
}

const previews = computed(() => {
  const spec = props.spec
  if (!spec?.pages.length || props.stage !== 'template') return []
  return templateChoices(spec, batch.value)
    .map((theme) => ({
      theme,
      page: coverPreview(spec, theme),
    }))
})
const samplesToShow = computed(() => {
  if (props.stage !== 'preview' || !props.spec?.pages.length) return []
  if (props.samples.length) return props.samples
  return [coverPreview(props.spec, props.spec.theme)]
})
const progressVisible = computed(() => ['generating', 'paused', 'review', 'done'].includes(props.stage))
const button = 'inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-caption font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40'
const primary = button + ' bg-neutral-900 text-white hover:bg-neutral-700'
const secondary = button + ' border border-line hover:bg-surface-hover'

function changeBatch() {
  localBatch.value = (batch.value + 1) % batchCount
  emit('batch', localBatch.value)
}

function details(page: SlideSpec): string[] {
  return [
    page.subtitle, ...(page.points ?? []), page.quote,
    ...page.cards?.map((card) => [card.label, card.value, card.note].filter(Boolean).join(' · ')) ?? [],
    ...page.columns?.map((column) => [column.title, ...column.points].join(' · ')) ?? [],
    ...page.milestones?.map((item) => [item.time, item.title].join(' · ')) ?? [],
    page.chart?.title, page.chart?.categories.join(' · '),
    ...page.chart?.series.map(series => series.name + ' · ' + series.values.join(' / ')) ?? [],
    ...page.table?.rows.map(row => row.join(' · ')) ?? [],
    page.table?.headers.join(' · '), page.smartart?.nodes.map((node) => node.title).join(' → '),
    page.source && '来源 · ' + page.source,
  ].filter((line): line is string => !!line && line !== page.title)
}
</script>

<template>
  <section class="card-surface w-full min-w-0 shrink-0 space-y-3 p-3 text-body-sm text-neutral-700 [overflow-wrap:anywhere]" :data-slide-stage="stage">
    <header class="flex items-center gap-2 font-medium text-neutral-900" aria-live="polite">
      <LoaderCircle v-if="busy" class="size-4 motion-safe:animate-spin" />
      <Check v-else-if="stage === 'done'" class="size-4" />
      <Presentation v-else class="size-4" />
      {{ titles[stage] }}
      <span v-if="count" class="tnum ml-auto text-caption font-normal text-neutral-500">
        <template v-if="progressVisible">{{ progress }} / </template>{{ count }} 页
      </span>
      <button v-if="!busy && stage !== 'done'" class="ml-auto cursor-pointer rounded-md px-1.5 py-1 text-caption font-normal text-neutral-500 hover:bg-surface-hover" @click="emit('action', 'restart')">退出创作</button>
    </header>
    <p v-if="note && stage !== 'done'" class="whitespace-pre-wrap leading-relaxed">{{ note }}</p>

    <template v-if="spec && (stage === 'outlining' || stage === 'outline')">
      <ol class="max-h-[46vh] divide-y divide-line-subtle overflow-y-auto">
        <li v-for="(page, index) in spec.pages" :key="page.pageId || index + page.title" class="py-2">
          <details open>
            <summary class="group flex cursor-pointer list-none items-start gap-2 font-medium text-neutral-900">
              <span class="tnum text-caption text-neutral-500">{{ String(index + 1).padStart(2, '0') }}</span>
              <span class="min-w-0 flex-1">{{ page.title }}</span>
              <ChevronRight class="mt-0.5 size-3.5 shrink-0 text-neutral-500 group-open:rotate-90" />
            </summary>
            <ul class="ml-6 space-y-1 pt-1 text-caption leading-relaxed text-neutral-600">
              <li v-for="(line, i) in details(page)" :key="i">{{ line }}</li>
            </ul>
          </details>
        </li>
      </ol>
      <template v-if="stage === 'outline'">
        <p class="text-caption text-neutral-500">例如“合并第 2、3 页”。如需检索公开图片，请回复“联网配图”。</p>
        <button :class="primary" :disabled="busy || !count" @click="emit('action', 'confirm')">
          确认大纲 <ArrowRight class="size-3.5" />
        </button>
      </template>
    </template>

    <template v-if="stage === 'template'">
      <p v-if="batch === 0" class="text-caption">{{ recommendation?.reason }}</p>
      <div class="grid grid-cols-2 gap-2">
        <button v-for="{ theme, page } in previews" :key="theme.key" :disabled="busy"
          class="min-w-0 cursor-pointer overflow-hidden rounded-lg border border-line text-left hover:border-neutral-800 disabled:opacity-40"
          @click="emit('action', 'choose', theme)">
          <svg viewBox="0 0 960 540" class="pointer-events-none block w-full" aria-hidden="true">
            <foreignObject width="960" height="540">
              <SlidePreview :slide="page" :width="960" />
            </foreignObject>
          </svg>
          <span class="flex flex-wrap items-center justify-between gap-1 border-t border-line-subtle px-2 py-1.5 text-caption">
            {{ theme.name }}
            <span v-if="theme.key === recommendation?.key" class="rounded-md bg-surface-panel px-1 text-neutral-600">推荐</span>
          </span>
        </button>
      </div>
      <p class="text-caption text-neutral-500">点选模板，或在对话中指定配色与字体，如“米色背景，标题用宋体”。</p>
      <div class="flex flex-wrap justify-between gap-2">
        <button :class="button" :disabled="busy" @click="emit('action', 'back')">修改大纲</button>
        <button :class="secondary" :disabled="busy" @click="changeBatch">
          <RefreshCw class="size-3.5" /> 换一批
        </button>
      </div>
    </template>

    <template v-if="stage === 'preview' && spec">
      <div class="flex items-center justify-between gap-2">
        <span class="text-caption">{{ spec.theme.name }}</span>
        <button :disabled="busy" :class="button" @click="emit('action', 'back')">更换模板</button>
      </div>
      <SlideMediaPicker v-if="media" :options="media" :busy="busy" :count="visualPages(spec, media).length"
        @change="emit('media', $event)" />
      <div class="max-h-[44vh] space-y-2 overflow-y-auto">
        <svg v-for="sample in samplesToShow" :key="sample.id" viewBox="0 0 960 540"
          class="block w-full rounded-lg border border-line" role="img" :aria-label="sample.title">
          <foreignObject width="960" height="540">
            <SlidePreview :slide="sample" :width="960" />
          </foreignObject>
        </svg>
      </div>
      <div class="flex flex-wrap gap-2">
        <button v-if="!samples.length" :disabled="busy" :class="secondary" @click="emit('action', 'preview')">先看样页</button>
        <button :disabled="busy" :class="primary" @click="emit('action', 'generate')">开始生成 <ArrowRight class="size-3.5" /></button>
      </div>
    </template>

    <template v-if="progressVisible">
      <div v-if="count" class="h-1 overflow-hidden rounded-full bg-surface-panel" role="progressbar"
        aria-label="已生成页数" :aria-valuenow="progress" :aria-valuemax="count">
        <div class="h-full rounded-full bg-neutral-900 motion-safe:transition-[width]" :style="{ width: progress / count * 100 + '%' }" />
      </div>
      <p v-if="!note && stage === 'generating' && spec?.pages[progress]" class="text-caption">
        第 {{ progress + 1 }} 页 · {{ spec.pages[progress].title }}
      </p>
      <button v-if="stage === 'generating'" :class="secondary" @click="emit('action', 'pause')"><Pause class="size-3.5" /> 暂停</button>
      <button v-if="stage === 'paused' && !error" :class="primary" :disabled="busy" @click="emit('action', 'resume')"><Play class="size-3.5" /> 继续生成</button>
    </template>
    <p v-if="error" role="alert" class="rounded-lg bg-amber-50 p-2 text-caption text-amber-900">{{ error }}</p>
    <div v-if="error || stage === 'done'" class="flex flex-wrap gap-2">
      <button v-if="error" :class="primary" :disabled="busy" @click="emit('action', 'retry')">重试</button>
      <button v-if="stage === 'done'" :class="secondary" :disabled="busy" @click="emit('action', 'restart')">重新开始</button>
    </div>
  </section>
</template>
