<script setup lang="ts">
import { Moon, Sun } from 'lucide-vue-next'
import { useAppearance } from '../../../composables/useAppearance'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { closeSettings, listenForPreference, setCloseBehavior, type CloseSettings, type CloseBehavior } from '../../../services/desktopClose'
import { isTauri } from '../../../utils/isTauri'

const message = useMessage()
const close = ref<CloseSettings>()
const saving = ref(false)
const choices = [
  { value: 'ask', label: '每次询问' },
  { value: 'tray', label: '最小化到托盘' },
  { value: 'exit', label: '退出软件' },
] as const
let stop: (() => void) | undefined
let disposed = false
onMounted(async () => {
  if (!isTauri()) return
  try {
    stop = await listenForPreference(behavior => {
      if (close.value) close.value.behavior = behavior
    })
    if (disposed) return stop()
    close.value = await closeSettings()
  } catch {
    message.error('无法读取关闭主窗口的设置')
  }
})
onBeforeUnmount(() => { disposed = true; stop?.() })

async function changeBehavior(value: CloseBehavior) {
  if (!close.value || saving.value) return
  saving.value = true
  try {
    await setCloseBehavior(value)
    close.value.behavior = value
  } catch (error) {
    message.error(String(error))
  } finally {
    saving.value = false
  }
}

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
      <fieldset v-if="close" class="mt-6" :disabled="saving">
        <legend class="text-body font-medium text-neutral-700">关闭主窗口时</legend>
        <div class="mt-3 flex flex-wrap gap-2">
          <button v-for="choice in choices" :key="choice.value" type="button"
            class="cursor-pointer rounded-lg border border-line bg-surface-raised px-4 py-2 text-body hover:bg-surface-hover disabled:opacity-50"
            :class="{ 'border-neutral-800 font-medium': close.behavior === choice.value }"
            :aria-pressed="close.behavior === choice.value"
            :disabled="choice.value === 'tray' && !close.trayAvailable" @click="changeBehavior(choice.value)">
            {{ choice.label }}
          </button>
        </div>
        <p v-if="!close.trayAvailable" class="mt-2 text-caption text-neutral-500">当前系统托盘不可用。</p>
      </fieldset>
    </div>
  </div>
</template>
