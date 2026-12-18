<script setup lang="ts">
import { computed, ref } from 'vue'
import { Copy, Download, Heart, ImagePlus, Minus, Plus, RefreshCw, Trash2 } from 'lucide-vue-next'
import { NModal, useDialog, useMessage } from 'naive-ui'
import { imageStudio } from '../../services/imageStudio'
import { useImageStudioStore } from '../../stores/imageStudio'
import type { Artwork, Job } from '../../types/imageStudio'
import LocalPicture from './LocalPicture.vue'

const props = defineProps<{ id: string }>()
const emit = defineEmits<{
  close: []
  favorite: [art: Artwork]
  download: [art: Artwork]
  reuse: [job: Job]
  reference: [art: Artwork]
}>()
const studio = useImageStudioStore()
const item = computed(() => studio.artworks.find(x => x.art.id === props.id))
const zoom = ref(100)
const dialog = useDialog()
const toast = useMessage()
const quality: Record<string, string> = { auto: '自动', low: '低', medium: '中', high: '高' }

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success('已复制提示词')
  } catch {
    toast.error('无法访问剪贴板，请手动复制。')
  }
}

function remove() {
  const id = props.id
  dialog.warning({
    title: '删除这张作品？',
    content: '将同时删除本地原图和缩略图。此操作无法撤销。',
    positiveText: '删除', negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await imageStudio.remove(id)
        emit('close')
        await studio.refresh()
      } catch (e) {
        toast.error(String(e))
      }
    },
  })
}
</script>

<template>
  <NModal :show="!!item" preset="card" title="作品详情" style="width:min(94vw,1280px)" @update:show="emit('close')">
    <div v-if="item" class="image-studio flex h-[74vh] flex-col gap-4 text-body md:flex-row">
      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <div class="min-h-0 flex-1 overflow-auto rounded-lg bg-surface-panel">
          <div class="grid grid-cols-1 grid-rows-1 place-items-center" :style="{ width: zoom + '%', height: zoom + '%', margin: 'auto' }">
            <LocalPicture :id="id" :alt="item.job.prompt" class="h-full max-h-full min-h-0 w-full object-contain" />
          </div>
        </div>
        <div class="mt-2 flex items-center justify-center gap-1">
          <button title="缩小" class="icon" :disabled="zoom <= 50" @click="zoom -= 25"><Minus class="size-4" /></button>
          <button title="还原" class="action tnum" @click="zoom = 100">{{ zoom }}%</button>
          <button title="放大" class="icon" :disabled="zoom >= 300" @click="zoom += 25"><Plus class="size-4" /></button>
        </div>
      </div>
      <aside class="flex max-h-[45%] flex-col gap-3 overflow-y-auto md:max-h-full md:w-72">
        <div class="flex items-center justify-between font-medium text-neutral-900">提示词
          <button class="icon" title="复制提示词" @click="copy(item.job.prompt)"><Copy class="size-4" /></button>
        </div>
        <p class="select-text whitespace-pre-wrap wrap-anywhere">{{ item.job.prompt }}</p>
        <div class="grid gap-2 border-y border-line-subtle py-4 text-body-sm wrap-anywhere text-neutral-600">
          <span>{{ item.job.source === 'agent' ? 'Agent' : '工作台' }} · {{ new Date(item.job.createdAt).toLocaleString() }}</span>
          <span>{{ item.job.channelName }} · {{ item.job.model }}</span>
          <span v-if="item.job.size">尺寸 · {{ item.job.size === 'auto' ? '自动' : item.job.size }}</span>
          <span v-if="item.job.quality">画质 · {{ quality[item.job.quality] ?? item.job.quality }}</span>
          <span v-if="item.job.outputFormat">格式 · {{ item.job.outputFormat.toUpperCase() }}{{ item.job.background === 'transparent' ? ' · 透明背景' : '' }}</span>
        </div>
        <button class="action bg-surface-panel" @click="emit('reuse', item.job)"><RefreshCw class="size-4" />复用参数</button>
        <button class="action bg-surface-panel" @click="emit('reference', item.art)"><ImagePlus class="size-4" />用作参考图</button>
        <div class="flex items-center gap-2">
          <button class="action flex-1 border border-line" @click="emit('download', item.art)"><Download class="size-4" />另存为</button>
          <button class="icon" :title="item.art.favorite ? '取消收藏' : '收藏'" @click="emit('favorite', item.art)">
            <Heart class="size-4" :class="{ 'fill-current': item.art.favorite }" />
          </button>
          <button title="删除作品" class="icon text-red-500" @click="remove"><Trash2 class="size-4" /></button>
        </div>
      </aside>
    </div>
  </NModal>
</template>
