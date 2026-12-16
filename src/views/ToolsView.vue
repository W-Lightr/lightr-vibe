<script setup lang="ts">
import { computed, ref } from 'vue'
import { Search } from 'lucide-vue-next'
import GlobalHeader from '../components/GlobalHeader.vue'
import ToolGrid from './tools/ToolGrid.vue'
import { tools } from './tools/catalog'

const categories = ['全部', ...new Set(tools.map(item => item.category))]
const category = ref('全部')
const search = ref('')
const matches = computed(() => tools.filter(item =>
  (category.value === '全部' || item.category === category.value) &&
  `${item.name} ${item.summary}`.toLowerCase().includes(search.value.trim().toLowerCase()),
))
const available = computed(() => matches.value.filter(item => item.target))
const planned = computed(() => matches.value.filter(item => !item.target))
</script>

<template>
  <div class="flex h-full flex-col bg-white">
    <GlobalHeader title="AI 工具箱" />
    <div class="min-h-0 flex-1 overflow-y-auto">
      <main class="mx-auto max-w-[1120px] px-[5%] py-10">
        <div class="mb-10 flex flex-wrap items-center justify-between gap-4">
          <nav class="flex flex-wrap gap-1">
            <button v-for="key in categories" :key="key" class="cursor-pointer rounded-lg px-4 py-2 text-body" :aria-pressed="category === key" :class="category === key ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-surface-hover'" @click="category = key">{{ key }}</button>
          </nav>
          <label class="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-neutral-500 focus-within:border-neutral-500"><Search class="size-4" /><input v-model="search" type="search" placeholder="搜索工具，如 TTS" class="outline-none" /></label>
        </div>
        <section v-if="available.length"><h2 class="mb-4 text-display font-semibold">可用工具</h2><ToolGrid :items="available" /></section>
        <section v-if="planned.length" class="mt-9"><h2 class="mb-4 text-display font-semibold">开发计划</h2><ToolGrid :items="planned" /></section>
        <p v-if="!matches.length" class="py-8 text-neutral-500">未找到匹配的工具，请尝试其他分类或关键词。</p>
      </main>
    </div>
  </div>
</template>
