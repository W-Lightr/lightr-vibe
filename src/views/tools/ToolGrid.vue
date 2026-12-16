<script setup lang="ts">
import { ArrowUpRight } from 'lucide-vue-next'
import { useWorkbenchNavigation } from '../../utils/workbenchWindow'
import type { WorkbenchTool } from './catalog'
defineProps<{ items: WorkbenchTool[] }>()
const { go } = useWorkbenchNavigation()
</script>

<template>
  <div class="tools">
    <button v-for="item in items" :key="item.id" :style="{ '--tone': item.color }" :disabled="!item.target"
      :class="{ illustrated: item.artwork }"
      :title="item.target ? item.summary : `${item.summary} · 规划中`" @click="item.target && go(item.target)">
      <img v-if="item.artwork" :src="item.artwork" alt="" class="artwork" width="224" height="182" />
      <span v-else class="graphic"><component :is="item.icon" class="size-5" /></span>
      <span class="min-w-0">
        <span class="flex items-center gap-2 font-medium text-neutral-900">{{ item.name }}
          <ArrowUpRight v-if="item.target" class="size-3.5 text-neutral-400" /><small v-else>规划中</small>
        </span>
        <span class="mt-1 block text-caption text-neutral-500">{{ item.summary }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.tools { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,215px),1fr)); gap:12px }
button { display:flex; align-items:center; gap:12px; text-align:left; padding:17px 14px; min-height:96px; border-radius:14px; border:1px solid var(--color-line-subtle); background:color-mix(in srgb,var(--tone) 3%,var(--color-surface-raised)); font-size:14px }
.graphic { display:grid; place-items:center; width:40px; height:40px; flex:none; color:var(--tone); background:color-mix(in srgb,var(--tone) 11%,var(--color-surface-raised)); border-radius:12px }
.illustrated { position:relative; isolation:isolate; gap:8px; padding:8px 12px 8px 4px; background:linear-gradient(115deg,color-mix(in srgb,var(--tone) 10%,var(--color-surface-raised)),color-mix(in srgb,var(--tone) 2%,var(--color-surface-raised)) 74%) }
.illustrated::before { content:''; position:absolute; left:4px; top:50%; width:106px; height:106px; transform:translateY(-50%); border-radius:50%; background:radial-gradient(circle,color-mix(in srgb,var(--tone) 17%,var(--color-surface-raised)),transparent 70%); z-index:-1 }
.artwork { width:clamp(78px,37%,96px); height:auto; flex:none; object-fit:contain }
small { padding:1px 5px; border:1px solid var(--color-line-subtle); background:var(--color-surface-raised); color:var(--color-neutral-500); border-radius:5px; font-size:10px; line-height:15px }
button:enabled { cursor:pointer }
button:enabled:hover { border-color:color-mix(in srgb,var(--tone) 35%,var(--color-surface-raised)); background:var(--color-surface-raised); box-shadow:var(--shadow-elev-1) }
@media(prefers-reduced-motion:no-preference) {
  button,.graphic,.artwork { transition:background-color 160ms,transform 180ms,border-color 160ms }
  @media(hover:hover) and (pointer:fine) {
    button:enabled:hover .graphic { transform:translateY(-2px) rotate(-5deg) }
    button:enabled:hover .artwork { transform:translateY(-2px) scale(1.05) }
  }
}
</style>
