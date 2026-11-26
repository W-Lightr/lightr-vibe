<script setup lang="ts">
// 资产同步徽章：技能/MCP 共用的「正常/失效/冲突/不支持」小标签。
const props = defineProps<{
  state: 'ok' | 'missing' | 'conflict' | 'unsupported'
}>()

function badgeClass(state: 'ok' | 'missing' | 'conflict' | 'unsupported'): string {
  // 黑白基调：只用中性底色与明度区分；冲突用深底白字强调
  switch (state) {
    case 'ok':
      return 'bg-neutral-100 text-neutral-600'
    case 'missing':
      return 'bg-neutral-100 text-neutral-700'
    case 'conflict':
      return 'bg-neutral-900 text-white'
    case 'unsupported':
      return 'bg-neutral-100 text-neutral-400'
  }
}

function badgeText(state: 'ok' | 'missing' | 'conflict' | 'unsupported'): string {
  switch (state) {
    case 'ok':
      return '已同步'
    case 'missing':
      return '失效'
    case 'conflict':
      return '冲突'
    case 'unsupported':
      return '不支持'
  }
}
</script>

<template>
  <span
    class="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium"
    :class="badgeClass(props.state)"
  >
    {{ badgeText(props.state) }}
  </span>
</template>
