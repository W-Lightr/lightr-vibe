<script setup lang="ts">
import { onMounted } from 'vue'
import { codingDefault, officeDefault } from '../../../services/workspacePreferences'
import { useEngineStore } from '../../../stores/engine'

defineEmits<{ manage: [] }>()
const engines = useEngineStore()
const workspaces = [
  { label: '编码', preference: codingDefault },
  { label: '文档', preference: officeDefault },
]
onMounted(() => void engines.load())
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto p-6">
    <div class="mx-auto max-w-3xl">
      <h2 class="text-title font-semibold text-neutral-900">工作区偏好</h2>
      <p class="mt-1 text-body text-neutral-500">分别设置新会话的默认 Agent，不影响已有会话。</p>
      <div class="mt-5 divide-y divide-line rounded-xl border border-line bg-surface-panel px-4">
        <label
          v-for="workspace in workspaces"
          :key="workspace.label"
          class="flex flex-wrap items-center justify-between gap-3 py-4 text-body text-neutral-800"
        >
          <span class="font-medium">{{ workspace.label }} 默认 Agent</span>
          <select
            v-model="workspace.preference.value"
            class="w-60 max-w-full cursor-pointer rounded-lg border border-line bg-white px-2 py-1.5"
          >
            <option :value="null">跟随全局（{{ engines.agentName(engines.defaultEngineId) }}）</option>
            <option
              v-for="agent in engines.agents"
              :key="agent.agentType"
              :value="agent.agentType"
              :disabled="!agent.available"
            >
              {{ agent.name }}{{ agent.available ? '' : '（不可用）' }}
            </option>
          </select>
        </label>
      </div>
      <button class="mt-4 cursor-pointer text-body text-neutral-700 underline underline-offset-4" @click="$emit('manage')">
        管理 Agent 和全局默认值
      </button>
    </div>
  </div>
</template>
