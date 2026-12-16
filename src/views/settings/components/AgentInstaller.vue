<script setup lang="ts">
import { computed, watch } from 'vue'
import { Download, LoaderCircle, RefreshCw, Terminal } from 'lucide-vue-next'
import { useAgentStore } from '../../../stores/agent'
import type { EngineWire } from '../../../types/engine'

const props = defineProps<{ engineId: EngineWire }>()
const store = useAgentStore()
const state = computed(() => store.npmStates[props.engineId])
const checking = computed(() => store.npmChecking[props.engineId])
const running = computed(() => store.installing === props.engineId)
const feedback = computed(() => store.installFeedback[props.engineId])
const updating = computed(() => !!state.value?.packages.length && state.value.packages.every((p) => p.version))
const blocked = computed(() => !!(store.installing || checking.value || store.detecting || !state.value || state.value.problem))

watch(() => props.engineId, (id) => void store.checkNpm(id), { immediate: true })

</script>

<template>
  <section class="card-surface flex flex-col gap-3 p-4 text-body-sm text-neutral-700">
    <div class="flex flex-wrap items-center gap-2">
      <Terminal class="h-4 w-4 text-neutral-500" />
      <h3 class="flex-1 text-body font-medium text-neutral-900">安装与更新</h3>
      <button
        class="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1.5 hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="!!store.installing || checking || store.detecting || store.browserMode"
        @click="store.checkNpm(engineId, true)"
      >
        <RefreshCw class="h-3.5 w-3.5" :class="checking && 'animate-spin'" />
        {{ checking ? '检测中…' : '重新检测' }}
      </button>
      <button
        class="flex cursor-pointer items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="blocked" @click="store.installAgent(engineId)"
      >
        <LoaderCircle v-if="running" class="h-3.5 w-3.5 animate-spin" />
        <Download v-else class="h-3.5 w-3.5" />
        {{ running ? (updating ? '更新中…' : '安装中…') : updating ? '更新到最新版' : '一键安装' }}
      </button>
    </div>
    <div class="flex flex-wrap gap-x-4 gap-y-1 text-caption text-neutral-600">
      <span>Node.js <b class="font-mono font-medium">{{ state?.node ?? (checking ? '…' : '未检测到') }}</b></span>
      <span>npm <b class="font-mono font-medium">{{ state?.npm ?? (checking ? '…' : '未检测到') }}</b></span>
    </div>
    <div v-if="state?.packages.length" class="divide-y divide-neutral-100 rounded-lg border border-line px-3">
      <div v-for="pkg in state.packages" :key="pkg.name" class="flex items-center justify-between gap-2 py-2">
        <code class="min-w-0 break-all text-caption">{{ pkg.name }}</code>
        <span class="shrink-0 text-caption" :class="pkg.version ? 'text-emerald-700' : 'text-neutral-500'">
          {{ pkg.version ? 'v' + pkg.version : '未安装' }}
        </span>
      </div>
    </div>
    <p v-if="state?.problem" role="alert" class="text-amber-700">
      {{ state.problem }}
      <a v-if="!store.browserMode && (!state.node || !state.npm || state.problem.includes('Node.js'))"
        class="ml-1 text-blue-600 hover:underline" href="https://nodejs.org/zh-cn/download">下载 Node.js LTS</a>
    </p>
    <p v-else class="text-caption text-neutral-500">
      使用 npm 全局安装或更新上列组件，不修改 Agent 配置。
    </p>
    <p v-if="feedback" role="status" :class="feedback.ok ? 'text-emerald-700' : 'text-red-600'">{{ feedback.text }}</p>
  </section>
</template>
