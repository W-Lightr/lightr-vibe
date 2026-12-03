<script setup lang="ts">
// 浏览器工具栏：后退 / 前进 / 刷新 / 停止 + 地址栏。
// 地址栏在聚焦期间不被事件回写覆盖，失焦时同步为当前标签的最终 URL。
import { ArrowLeft, ArrowRight, Globe, LoaderCircle, RotateCw, Square } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useBrowserStore } from '../../../../stores/browser'
import BrowserAgentAccess from './BrowserAgentAccess.vue'

const store = useBrowserStore()
const active = computed(() => store.activeTab)

const input = ref('')
const inputEl = ref<HTMLInputElement | null>(null)
const focused = ref(false)

function syncFromState(): void {
  if (focused.value) return
  const url = store.activeTab?.url ?? ''
  input.value = url === 'about:blank' ? '' : url
}

watch(() => store.activeTab?.url, syncFromState, { immediate: true })

function submit(): void {
  const value = input.value.trim()
  if (!value) return
  void store.navigate(value)
  // 失焦后地址栏回到「最终 URL」：Rust 会补全并规范化地址（如 localhost:1420 →
  // http://localhost:1420/），事件随后回写。
  inputEl.value?.blur()
}

function onBlur(): void {
  focused.value = false
  syncFromState()
}

function navClass(enabled: boolean | undefined): string {
  return enabled
    ? 'cursor-pointer text-neutral-700 hover:bg-surface-hover'
    : 'cursor-not-allowed text-neutral-300'
}
</script>

<template>
  <div class="flex h-9 shrink-0 items-center gap-0.5 border-b border-line px-1.5">
    <button
      class="flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
      :class="navClass(active?.canGoBack)"
      :disabled="!active?.canGoBack"
      title="后退"
      @click="store.goBack()"
    >
      <ArrowLeft class="h-4 w-4" />
    </button>
    <button
      class="flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
      :class="navClass(active?.canGoForward)"
      :disabled="!active?.canGoForward"
      title="前进"
      @click="store.goForward()"
    >
      <ArrowRight class="h-4 w-4" />
    </button>

    <!-- 地址栏：聚焦期间保持用户输入，不被 browser://state 回写 -->
    <div
      class="mx-1 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line-strong bg-white px-2 focus-within:border-blue-400"
    >
      <Globe class="h-3.5 w-3.5 shrink-0 text-neutral-500" />
      <input
        ref="inputEl"
        v-model="input"
        class="h-full w-full min-w-0 bg-transparent text-body-sm text-neutral-800 outline-none placeholder:text-neutral-500"
        placeholder="输入地址，回车访问"
        spellcheck="false"
        @focus="focused = true"
        @blur="onBlur"
        @keydown.enter.prevent="submit"
      />
      <LoaderCircle v-if="active?.loading" class="h-3 w-3 shrink-0 animate-spin text-blue-500" />
    </div>

    <button
      v-if="active?.loading"
      class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-700 hover:bg-surface-hover"
      title="停止加载"
      @click="store.stop()"
    >
      <Square class="h-3.5 w-3.5" />
    </button>
    <button
      v-else
      class="flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
      :class="navClass(!!active)"
      :disabled="!active"
      title="刷新"
      @click="store.reload()"
    >
      <RotateCw class="h-3.5 w-3.5" />
    </button>

    <!-- Agent 共享入口：放行尾，地址栏保持 flex-1 min-w-0 不被挤压 -->
    <BrowserAgentAccess v-if="active" :tab="active" />
  </div>
</template>
