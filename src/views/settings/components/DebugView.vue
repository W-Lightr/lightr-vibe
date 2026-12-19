<script setup lang="ts">
// 隐藏分区「调试」：版本号连点 5 次解锁后出现在设置菜单里。
// 内容只保留内置技能的开关（运行时信息在「关于」页，避免重复）。
import { Bug, Lock } from 'lucide-vue-next'
import BuiltinToolsList from './BuiltinToolsList.vue'
import { setDeveloperMode } from '../../../utils/developerMode'

function lock(): void {
  void setDeveloperMode(false)
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <header class="shrink-0 border-b border-line bg-white px-5 py-4">
      <div class="flex items-center gap-2">
        <h2 class="text-title-sm font-semibold text-neutral-900">调试</h2>
        <span class="rounded-full bg-amber-50 px-1.5 py-0.5 text-caption text-amber-700">
          隐藏分区
        </span>
      </div>
      <p class="mt-1 text-body-sm text-neutral-500">
        管理随应用发布的内置工具；版本号连点 5 次可解锁或隐藏本分区。
      </p>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <div class="mb-2 flex items-center gap-2">
        <Bug class="h-4 w-4 shrink-0 text-neutral-500" />
        <p class="text-body font-medium text-neutral-800">内置技能</p>
      </div>

      <BuiltinToolsList />

      <button
        class="mt-4 flex cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-2 text-caption text-neutral-600 transition-colors hover:bg-surface-hover"
        @click="lock"
      >
        <Lock class="h-3.5 w-3.5" />
        退出开发者模式（隐藏「调试」分区）
      </button>
    </div>
  </div>
</template>
