<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, Check, ChevronRight, LoaderCircle, Pause, Play, Presentation, RefreshCw } from 'lucide-vue-next'
import type { SlideFallbackRecord, SlidePage } from '../../../types/office'
import type { DeckDesignState, DeckReviewReport } from '../../../types/slideDesign'
import type { DeckSpec, SlideSpec } from './deckTemplates'
import { batchCount, buildDesignedDeck, recommendedDesign, templateChoices } from './slideDesign'
import { PPT_MASTER_INFO, getLayoutAsset, pptMasterProvenance } from './pptMaster.ts'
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
  design?: DeckDesignState | null
  reviewReport?: DeckReviewReport | null
  fallbacks?: { pageId: string; pageNumber: number; record: SlideFallbackRecord }[]
}>()
const emit = defineEmits<{
  action: [name: string, theme?: SlideTheme]
  batch: [batch: number]
  media: [options: MediaOptions]
  revertFallback: [pageId: string, fallbackId: string]
}>()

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

const provenance = computed(() => {
  const styleId = props.spec?.styleId ?? props.spec?.theme.styleId ?? props.design?.style.styleId ?? 'consulting-decision'
  return props.design && !props.design.inferred && props.design.provenance.styleId === styleId
    ? props.design.provenance
    : pptMasterProvenance(styleId)
})

function assetSummary(page: SlidePage): string {
  const ref = page.design?.layoutRef
  const asset = ref ? getLayoutAsset(ref) : null
  if (!asset) return page.design?.layoutRef ?? 'ppt-master'
  return `${asset.sourcePath} · sha256:${asset.sha256.slice(0, 12)}`
}

function toggleVisionReview(event: Event) {
  if (!props.media) return
  const checked = (event.target as HTMLInputElement).checked
  emit('media', { ...props.media, visionReview: checked })
}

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
    <p v-if="note" class="whitespace-pre-wrap leading-relaxed" data-creation-note>{{ note }}</p>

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
          :data-layout-ref="page.design?.layoutRef"
          :data-template-sha256="page.design?.templateSha256"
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
      <p class="text-[11px] leading-relaxed text-neutral-500" data-provenance-caption>
        版式与规范来源：ppt-master v{{ PPT_MASTER_INFO.version }}（{{ PPT_MASTER_INFO.shortCommit }}）· MIT · 按所选主题配色实时编译
      </p>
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
      <label v-if="media" class="flex items-start gap-1.5 text-[11px] leading-relaxed text-neutral-600">
        <input type="checkbox" class="mt-0.5 accent-neutral-900" aria-label="视觉模型审查截图" :checked="Boolean(media.visionReview)" @change="toggleVisionReview" />
        <span>允许把本地截图发给视觉模型复核（默认关闭；仍需当前模型在设置中开启「支持图片」，否则只做本地规则检查）</span>
      </label>
      <div class="max-h-[44vh] space-y-2 overflow-y-auto">
        <div v-for="sample in samplesToShow" :key="sample.id" class="space-y-1">
          <svg viewBox="0 0 960 540"
            class="block w-full rounded-lg border border-line" role="img" :aria-label="sample.title"
            :data-layout-ref="sample.design?.layoutRef" :data-template-sha256="sample.design?.templateSha256">
            <foreignObject width="960" height="540">
              <SlidePreview :slide="sample" :width="960" />
            </foreignObject>
          </svg>
          <p class="text-[11px] leading-snug text-neutral-500" data-sample-source>{{ assetSummary(sample) }} · ppt-master {{ provenance.version }} ({{ provenance.shortCommit }})</p>
        </div>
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

    <template v-if="stage === 'done'">
      <div class="flex flex-wrap items-center gap-2 text-caption" data-review-scope :data-vision-used="reviewReport?.visualModelUsed ? '1' : '0'">
        <span class="rounded-md px-1.5 py-0.5" :class="reviewReport?.visualModelUsed ? 'bg-emerald-50 text-emerald-800' : 'bg-surface-panel text-neutral-600'">
          {{ reviewReport?.visualModelUsed ? '视觉模型已审查截图并复查' : '本地规则检查 · 未做视觉模型截图审查' }}
        </span>
        <button :class="button" class="border border-line" :disabled="busy" @click="emit('action', 'review')">重新规则审查</button>
        <button :class="button" class="border border-line" :disabled="busy" @click="emit('action', 'vision-review')">视觉模型复核</button>
      </div>
      <p class="text-[11px] text-neutral-500" data-done-provenance>
        模板规范：ppt-master v{{ provenance.version }} ({{ provenance.shortCommit }}) · {{ provenance.styleId }} · {{ provenance.license }}
      </p>
    </template>

    <div v-if="fallbacks?.length" class="space-y-1.5 rounded-lg border border-amber-200 bg-amber-50/60 p-2 text-caption" data-fallback-list>
      <p class="font-medium text-amber-900">局部降级记录（{{ fallbacks.length }}）· 可单独回退移除</p>
      <div v-for="item in fallbacks" :key="item.record.id" class="flex items-start justify-between gap-2 text-[11px] text-amber-900/90" :data-fallback-id="item.record.id">
        <span>第 {{ item.pageNumber }} 页：{{ item.record.reason }}</span>
        <button class="shrink-0 cursor-pointer rounded border border-amber-300 px-1.5 py-0.5 hover:bg-amber-100 disabled:opacity-40" :disabled="busy"
          @click="emit('revertFallback', item.pageId, item.record.id)">回退</button>
      </div>
    </div>

    <p v-if="error" role="alert" class="rounded-lg bg-amber-50 p-2 text-caption text-amber-900">{{ error }}</p>
    <div v-if="error || stage === 'done'" class="flex flex-wrap gap-2">
      <button v-if="error" :class="primary" :disabled="busy" @click="emit('action', 'retry')">重试</button>
      <button v-if="stage === 'done'" :class="secondary" :disabled="busy" @click="emit('action', 'restart')">重新开始</button>
    </div>
  </section>
</template>
