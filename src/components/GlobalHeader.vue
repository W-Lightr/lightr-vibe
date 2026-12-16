<script setup lang="ts">
import { House } from 'lucide-vue-next'
import { useWorkbenchNavigation } from '../utils/workbenchWindow'
import WorkbenchMenu from './WorkbenchMenu.vue'
import WindowControls from '../views/coding/components/WindowControls.vue'
defineProps<{ title: string }>()
const { go } = useWorkbenchNavigation()
</script>

<template>
  <header data-drag-region class="flex h-14 shrink-0 items-center gap-2 border-b border-line-subtle bg-white px-3">
    <WorkbenchMenu />
    <button data-no-drag class="flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-body-sm text-neutral-500 hover:bg-surface-hover" @click="go('home')"><House class="size-4" />首页</button>
    <span class="text-neutral-300">/</span>
    <h1 class="pl-1 text-title font-semibold text-neutral-900">{{ title }}</h1>
    <span class="flex-1" />
    <div data-no-drag class="flex gap-2"><slot /></div>
    <WindowControls />
  </header>
</template>
