<script setup lang="ts">
import { ref } from 'vue'
import { ArrowLeft, CalendarDays } from 'lucide-vue-next'
import WindowControls from '../coding/components/WindowControls.vue'
import { useWorklogStore } from '../../stores/worklog'
import DailyPanel from './DailyPanel.vue'
import ReportPanel from './ReportPanel.vue'
import { dateKey } from './report'

const store = useWorklogStore()
const date = ref(dateKey(new Date()))
const tab = ref('每日记录')
</script>

<template>
  <div class="flex h-full flex-col bg-surface-app text-body-sm text-neutral-800">
    <header data-drag-region class="flex h-12 shrink-0 items-center gap-2 border-b border-line pr-2 pl-4">
      <button data-no-drag title="返回编码首页" class="cursor-pointer rounded-md p-1.5 hover:bg-surface-hover" @click="$router.push('/coding')">
        <ArrowLeft class="size-4" />
      </button>
      <CalendarDays class="size-4 text-neutral-500" />
      <h1 class="text-title font-semibold">工作日志</h1>
      <div data-no-drag class="ml-3 flex rounded-lg bg-surface-hover p-0.5">
        <button v-for="name in ['每日记录', '工作总结']" :key="name" :aria-pressed="tab === name"
          class="cursor-pointer rounded-md px-3 py-1 font-medium"
          :class="tab === name ? 'bg-surface-raised shadow-elev-1' : 'text-neutral-500 hover:text-neutral-800'"
          @click="tab = name">{{ name }}</button>
      </div>
      <span class="flex-1" />
      <WindowControls />
    </header>
    <div v-if="store.error" role="alert" class="px-5 py-2 text-red-600">{{ store.error }}</div>
    <main class="min-h-0 flex-1 overflow-auto">
      <div class="mx-auto max-w-[1200px] p-5">
        <DailyPanel v-show="tab === '每日记录'" v-model:date="date" />
        <ReportPanel v-show="tab === '工作总结'" :date="date" />
      </div>
    </main>
  </div>
</template>
