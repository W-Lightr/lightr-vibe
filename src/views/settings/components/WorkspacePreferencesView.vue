<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { codingDefault, officeDefault } from '../../../services/workspacePreferences'
import { useEngineStore } from '../../../stores/engine'
import type { EngineWire } from '../../../types/engine'
import AppSelect from '../../../components/AppSelect.vue'
import type { AppSelectOption } from '../../../components/appSelect'

defineEmits<{ manage: [] }>()
const engines = useEngineStore()
const workspaces = [
  { label: '编码', preference: codingDefault },
  { label: '文档', preference: officeDefault },
]
const agentOptions = computed<AppSelectOption[]>(() => [
  {
    label: `跟随全局（${engines.agentName(engines.defaultEngineId)}）`,
    value: '',
  },
  ...engines.agents.map((agent) => ({
    label: agent.name,
    value: agent.agentType,
    disabled: !agent.available,
    hint: agent.available ? undefined : '不可用',
  })),
])

function pick(
  preference: typeof codingDefault,
  value: string | number,
): void {
  preference.value = value === '' ? null : (value as EngineWire)
}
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
          <div class="w-60 max-w-full">
            <AppSelect
              block
              :model-value="workspace.preference.value ?? ''"
              :options="agentOptions"
              :aria-label="`${workspace.label} 默认 Agent`"
              @update:model-value="(value: string | number) => pick(workspace.preference, value)"
            />
          </div>
        </label>
      </div>
      <button class="mt-4 cursor-pointer text-body text-neutral-700 underline underline-offset-4" @click="$emit('manage')">
        管理 Agent 和全局默认值
      </button>
    </div>
  </div>
</template>
