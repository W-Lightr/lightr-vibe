<script setup lang="ts">
// 通用引擎详情（非 OpenCode 引擎）：头部（图标/名称/适配器徽章/描述）+ 预检面板。
import { computed } from 'vue'
import { Info } from 'lucide-vue-next'
import { useAgentStore } from '../../../stores/agent'
import { useEngineStore } from '../../../stores/engine'
import type { EngineWire } from '../../../types/engine'
import { isNpmInstallable } from '../../../utils/engineInstallGuide'
import AgentInstaller from './AgentInstaller.vue'
import EngineInstallGuide from './EngineInstallGuide.vue'
import PrecheckPanel from './PrecheckPanel.vue'

const props = defineProps<{
  /** 当前详情聚焦的引擎 wire */
  engineId: EngineWire
  /** 引擎图标内联 SVG（由父级映射，未知为空串） */
  iconSvg: string
}>()

const agentStore = useAgentStore()
const engineStore = useEngineStore()

const detect = computed(() => agentStore.detectResult)
const displayName = computed(() => engineStore.agentName(props.engineId))

/** 各引擎的首次登录方式；未知引擎不显示该提示，避免给出错误命令。 */
const loginHint = computed<string | null>(() => {
  switch (props.engineId) {
    case 'claude_code':
      return 'claude auth login'
    case 'codex':
      return 'codex login'
    case 'gemini':
      return 'gemini'
    default:
      return null
  }
})
</script>

<template>
  <div class="flex flex-col gap-3 p-4">
    <!-- 浏览器 dev 模式提示条（与 OpenCode 详情一致） -->
    <div
      v-if="agentStore.browserMode"
      class="flex items-center gap-1.5 rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-1.5 text-body-sm text-neutral-700"
    >
      <Info class="h-3.5 w-3.5 shrink-0 text-amber-400" />
      浏览器模式：数据为 mock，仅用于界面开发；真实检测与配置读写需在桌面端运行。
    </div>

    <!-- 详情头 -->
    <div class="flex items-center gap-3 card-surface p-4">
      <span
        class="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-neutral-800 [&>svg]:h-6 [&>svg]:w-6"
        v-html="props.iconSvg"
      />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <span class="text-title font-semibold text-neutral-900">{{ displayName }}</span>
          <span class="rounded-md bg-neutral-100 px-1.5 py-0.5 text-micro text-neutral-500">adapter</span>
          <span
            v-if="detect?.version"
            class="rounded-md bg-neutral-100 px-1.5 py-0.5 font-mono text-micro text-neutral-500"
          >
            v{{ detect.version }}
          </span>
        </div>
        <p class="mt-0.5 truncate text-body-sm text-neutral-500">
          通过 ACP 适配器启动，使用厂商 CLI 的登录凭据。
        </p>
      </div>
    </div>

    <EngineInstallGuide :engine-id="engineId" />
    <AgentInstaller v-if="isNpmInstallable(engineId)" :engine-id="engineId" />
    <PrecheckPanel />
    <div v-if="loginHint" class="card-surface p-3 text-caption text-neutral-500">
      首次使用请在终端运行 <code>{{ loginHint }}</code> 完成登录。
    </div>
    <div v-else class="card-surface p-3 text-caption text-neutral-500">
      首次使用请在终端按 {{ displayName }} 的官方说明完成登录。
    </div>
  </div>
</template>
