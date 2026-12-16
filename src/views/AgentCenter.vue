<script setup lang="ts">
import { ref } from 'vue'
import GlobalHeader from '../components/GlobalHeader.vue'
import AgentManageView from './settings/components/AgentManageView.vue'
import WorkspacePreferencesView from './settings/components/WorkspacePreferencesView.vue'
const preferences = ref(false)
</script>

<template>
  <div class="flex h-full flex-col bg-surface-app">
    <GlobalHeader title="Agent 管理">
      <button class="cursor-pointer rounded-lg border border-line px-3 py-1.5 text-body-sm hover:bg-surface-hover" @click="preferences = !preferences">{{ preferences ? '返回 Agent 列表' : '工作区默认 Agent' }}</button>
    </GlobalHeader>
    <WorkspacePreferencesView v-if="preferences" @manage="preferences = false" />
    <AgentManageView v-show="!preferences" />
  </div>
</template>
