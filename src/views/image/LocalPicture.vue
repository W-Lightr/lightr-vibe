<script setup lang="ts">
import { ref, watch } from 'vue'
import { ImageOff, LoaderCircle } from 'lucide-vue-next'
import { imageStudio } from '../../services/imageStudio'

const props = defineProps<{ id: string; thumbnail?: boolean; alt: string }>()
const src = ref('')
const failed = ref(false)
watch(() => [props.id, props.thumbnail], async (_, __, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  src.value = ''
  failed.value = false
  try {
    const url = await imageStudio.read(props.id, !!props.thumbnail)
    if (!stale) src.value = url
  } catch {
    if (!stale) failed.value = true
  }
}, { immediate: true })
</script>

<template>
  <img v-if="src && !failed" :src="src" :alt="alt" draggable="false" @error="failed = true" />
  <span v-else class="grid min-h-8 place-items-center text-neutral-500">
    <ImageOff v-if="failed" class="size-5" aria-label="图片无法读取" />
    <LoaderCircle v-else class="size-4 motion-safe:animate-spin" aria-label="正在载入" />
  </span>
</template>
