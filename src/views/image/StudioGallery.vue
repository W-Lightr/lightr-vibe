<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Heart, Images, Search } from 'lucide-vue-next'
import { useImageStudioStore } from '../../stores/imageStudio'
import type { Artwork } from '../../types/imageStudio'
import LocalPicture from './LocalPicture.vue'
import AppSelect from '../../components/AppSelect.vue'

defineEmits<{ open: [id: string]; favorite: [art: Artwork] }>()
const studio = useImageStudioStore()
const models = computed(() => Array.from(new Set(studio.jobs.map(job => job.model))))
const page = ref(1)
const list = ref<HTMLElement | null>(null)
const pageSize = 24
const pages = computed(() => Math.ceil(studio.filtered.length / pageSize))
const visible = computed(() => studio.filtered.slice((page.value - 1) * pageSize, page.value * pageSize))
watch(() => [studio.search, studio.source, studio.modelFilter, studio.favorites], () => { page.value = 1 })
watch(pages, total => { page.value = Math.min(page.value, total || 1) })
watch(page, () => list.value?.scrollTo(0, 0))
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex flex-wrap items-center gap-2 border-b border-line-subtle bg-surface-raised px-5 py-3">
      <label class="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-line px-3 py-1.5 focus-within:border-line-strong">
        <Search class="size-4 text-neutral-500" /><input v-model="studio.search" type="search" class="min-w-0 flex-1 outline-none" placeholder="搜索提示词、模型或渠道" />
      </label>
      <AppSelect
        :model-value="studio.source"
        :options="[{ label: '全部来源', value: '' }, { label: '工作台', value: 'studio' }, { label: 'Agent', value: 'agent' }]"
        aria-label="来源"
        @update:model-value="(value: string | number) => (studio.source = String(value) as typeof studio.source)"
      />
      <AppSelect
        :model-value="studio.modelFilter"
        :options="[{ label: '全部模型', value: '' }, ...models.map(item => ({ label: item, value: item }))]"
        aria-label="模型筛选"
        @update:model-value="(value: string | number) => (studio.modelFilter = String(value))"
      />
      <button class="action border border-line" :aria-pressed="studio.favorites" @click="studio.favorites = !studio.favorites">
        <Heart class="size-4" :class="{ 'fill-current': studio.favorites }" />收藏
      </button>
      <span class="tnum text-caption text-neutral-500">共 {{ studio.filtered.length }} 张</span>
    </div>
    <div v-if="visible.length" ref="list" class="min-h-0 flex-1 overflow-y-auto p-5">
      <div class="works">
        <article v-for="{job, art} in visible" :key="art.id" class="card-surface relative mb-4 break-inside-avoid overflow-hidden">
          <button class="block w-full text-left" @click="$emit('open', art.id)">
            <LocalPicture :id="art.id" thumbnail :alt="job.prompt" class="max-h-96 w-full bg-surface-panel object-contain" />
            <div class="p-3">
              <p class="truncate text-neutral-900">{{ job.prompt }}</p>
              <div class="mt-1 flex gap-2 text-caption text-neutral-500">
                <span class="min-w-0 flex-1 truncate">{{ job.source === 'agent' ? 'Agent' : '工作台' }} · {{ job.model }}</span>
                <time>{{ new Date(job.createdAt).toLocaleDateString() }}</time>
              </div>
            </div>
          </button>
          <button class="absolute top-2 right-2 grid size-8 place-items-center rounded-lg bg-surface-raised text-neutral-900 shadow-elev-1"
            :aria-pressed="art.favorite" :title="art.favorite ? '取消收藏' : '收藏'" @click="$emit('favorite', art)">
            <Heart class="size-4" :class="{ 'fill-current': art.favorite }" />
          </button>
        </article>
      </div>
    </div>
    <div v-else class="m-auto grid justify-items-center gap-4 text-neutral-500">
      <Images class="size-8" />{{ studio.artworks.length ? '没有符合条件的作品' : '工作台与 Agent 生成的图片会保存在这里' }}
      <button v-if="studio.artworks.length" class="action bg-surface-raised" @click="studio.search = studio.source = studio.modelFilter = ''; studio.favorites = false">重置筛选</button>
      <button v-else class="action bg-surface-raised" @click="studio.gallery = false">去创作</button>
    </div>
    <div v-if="pages > 1" class="tnum flex items-center justify-center gap-3 py-2">
      <button class="icon" title="上一页" :disabled="page === 1" @click="page--"><ChevronLeft class="size-4" /></button>
      {{ page }} / {{ pages }}
      <button class="icon" title="下一页" :disabled="page === pages" @click="page++"><ChevronRight class="size-4" /></button>
    </div>
  </div>
</template>

<style scoped>
select { max-width: 160px; padding: 7px; background: var(--color-surface-raised); border: 1px solid var(--color-line); border-radius: 8px; }
.works { columns: 260px; column-gap: 16px; }
</style>
