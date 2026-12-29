<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { NModal, useMessage } from 'naive-ui'
import { PanelBottomClose, Power, X } from 'lucide-vue-next'
import { closeMain, closeSettings, listenForClose, type CloseChoice } from '../services/desktopClose'

const message = useMessage()
const shown = ref(false)
const busy = ref(false)
const remember = ref(false)
const trayAvailable = ref(false)
let stop: (() => void) | undefined
let disposed = false

async function apply(choice: CloseChoice, save: boolean) {
  await closeMain(choice, save)
  shown.value = false
}

async function choose(choice: CloseChoice) {
  if (busy.value) return
  busy.value = true
  try {
    await apply(choice, remember.value)
  } catch (error) {
    shown.value = false
    message.error(String(error))
  } finally {
    busy.value = false
  }
}

async function request(explicitExit: boolean) {
  if (busy.value || (shown.value && !explicitExit)) return
  busy.value = true
  remember.value = false
  try {
    if (explicitExit) {
      shown.value = false
      await apply('exit', false)
      return
    }
    const settings = await closeSettings()
    if (disposed) return
    trayAvailable.value = settings.trayAvailable
    if (settings.behavior === 'ask') shown.value = true
    else await apply(settings.behavior, false)
  } catch (error) {
    message.error(String(error))
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  try {
    stop = await listenForClose(request)
    if (disposed) stop()
  } catch {
    message.error('无法监听窗口关闭请求，请重新启动应用')
  }
})
onBeforeUnmount(() => { disposed = true; stop?.() })
</script>

<template>
  <NModal v-model:show="shown" :mask-closable="!busy" :close-on-esc="!busy">
    <section class="w-[min(420px,92vw)] rounded-2xl border border-line bg-surface-raised p-5 text-body text-neutral-800 shadow-xl"
      aria-labelledby="close-title" role="dialog">
      <div class="mb-4 flex items-center justify-between">
        <h2 id="close-title" class="text-title font-semibold">关闭 Lightr Vibe</h2>
        <button class="cursor-pointer rounded-md p-1 hover:bg-surface-hover" aria-label="取消关闭" :disabled="busy" @click="shown = false">
          <X class="size-4" />
        </button>
      </div>
      <button v-for="action in (['tray', 'exit'] as const)" :key="action"
        class="mt-2 flex w-full cursor-pointer items-center gap-3 rounded-xl border border-line p-3 text-left hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="busy || (action === 'tray' && !trayAvailable)" @click="choose(action)">
        <PanelBottomClose v-if="action === 'tray'" class="size-5 text-blue-600" />
        <Power v-else class="size-5 text-neutral-500" />
        <span>
          <span class="block font-medium">{{ action === 'tray' ? '最小化到托盘' : '退出软件' }}</span>
          <span class="mt-1 block text-caption text-neutral-500">{{ action === 'exit' ? '关闭所有窗口并停止后台运行' : trayAvailable ? '后台继续运行，可从托盘恢复窗口' : '当前系统托盘不可用' }}</span>
        </span>
      </button>
      <label class="mt-4 flex cursor-pointer items-center gap-2 text-body-sm">
        <input v-model="remember" type="checkbox" class="accent-blue-600" :disabled="busy" />
        记住我的选择
      </label>
      <p class="mt-1 pl-5 text-caption text-neutral-500">可在「设置 → 外观」中更改。</p>
    </section>
  </NModal>
</template>
