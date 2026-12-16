<script setup lang="ts">
import { Moon, Sun } from 'lucide-vue-next'
import { useAppearance } from '../../../composables/useAppearance'

const { isDark, setAppearance } = useAppearance()
const options = [
  { mode: 'light', label: '浅色', icon: Sun },
  { mode: 'dark', label: '深色', icon: Moon },
] as const
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto p-6">
    <div class="mx-auto max-w-3xl">
      <h2 class="text-title font-semibold text-neutral-900">外观</h2>
      <fieldset class="mt-5">
        <legend class="text-body font-medium text-neutral-700">颜色模式</legend>
        <div class="mt-3 grid max-w-md grid-cols-2 gap-3">
          <label
            v-for="option in options"
            :key="option.mode"
            class="flex cursor-pointer items-center gap-3 rounded-xl border bg-surface-raised p-4 text-body text-neutral-800 hover:bg-surface-hover"
            :class="isDark === (option.mode === 'dark') ? 'border-neutral-800' : 'border-line'"
          >
            <component :is="option.icon" class="size-5" />
            {{ option.label }}
            <input
              type="radio"
              name="appearance"
              class="ml-auto accent-neutral-900"
              :checked="isDark === (option.mode === 'dark')"
              @change="setAppearance(option.mode)"
            />
          </label>
        </div>
      </fieldset>
    </div>
  </div>
</template>
