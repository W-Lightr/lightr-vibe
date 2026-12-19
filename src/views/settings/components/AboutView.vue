<script setup lang="ts">
// 关于分区：应用基本信息 + 版本 + 检查更新（仅 UI，暂未接真实更新源）。
// 版本号连点 5 次解锁隐藏的「调试」分区（见 utils/developerMode.ts）。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { NButton } from 'naive-ui'
import {
  Bug,
  CheckCircle2,
  Copy,
  Info,
  RefreshCw,
  Sparkles,
} from 'lucide-vue-next'
import type { AppDebugInfo } from '../../../types/builtinTools'
import { builtinToolsService } from '../../../services/builtinToolsService'
import { loadDeveloperMode, setDeveloperMode } from '../../../utils/developerMode'
import appIcon from '../../../../src-tauri/icons/128x128@2x.png'

type UpdateState = 'idle' | 'checking' | 'latest' | 'available' | 'error'

const info = ref<AppDebugInfo | null>(null)
const infoError = ref('')
const updateState = ref<UpdateState>('idle')
const checkedAt = ref('')
const copyHint = ref('')
const justUnlocked = ref(false)

const version = computed(() => info.value?.version ?? '…')

const updateText = computed(() => {
  switch (updateState.value) {
    case 'checking':
      return '正在检查更新…'
    case 'latest':
      return `已是最新版本${checkedAt.value ? `（${checkedAt.value} 检查）` : ''}`
    case 'available':
      return '发现新版本（更新功能即将接入）'
    case 'error':
      return '检查更新失败，请稍后重试'
    default:
      return '检查是否有新版本可用'
  }
})

onMounted(async () => {
  try {
    info.value = await builtinToolsService.debugInfo()
  } catch (err) {
    infoError.value = err instanceof Error ? err.message : '读取版本信息失败'
  }
})

async function checkUpdate(): Promise<void> {
  if (updateState.value === 'checking') return
  updateState.value = 'checking'
  try {
    // TODO: 接入真实更新检查（发布渠道 / Tauri updater）。当前只演示 UI 状态流转。
    await new Promise((resolve) => window.setTimeout(resolve, 900))
    updateState.value = 'latest'
    checkedAt.value = new Date().toLocaleTimeString()
  } catch {
    updateState.value = 'error'
  }
}

async function copyDataDir(): Promise<void> {
  if (!info.value?.dataDir) return
  try {
    await navigator.clipboard.writeText(info.value.dataDir)
    copyHint.value = '已复制'
  } catch {
    copyHint.value = '复制失败'
  }
  window.setTimeout(() => {
    copyHint.value = ''
  }, 1500)
}

// ---- 隐藏功能：版本号连点 5 次解锁「调试」分区 ----
const clicks = ref(0)
let resetTimer: number | undefined

function onVersionClick(): void {
  clicks.value += 1
  window.clearTimeout(resetTimer)
  resetTimer = window.setTimeout(() => {
    clicks.value = 0
  }, 1500)
  if (clicks.value < 5) return
  clicks.value = 0
  window.clearTimeout(resetTimer)
  void revealDebugSection()
}

/** 解锁隐藏分区：状态只存在本次运行内，关闭应用后需要重新连点。 */
async function revealDebugSection(): Promise<void> {
  if (!(await loadDeveloperMode())) await setDeveloperMode(true)
  justUnlocked.value = true
}

onUnmounted(() => {
  window.clearTimeout(resetTimer)
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <header class="shrink-0 border-b border-line bg-white px-5 py-4">
      <h2 class="text-title-sm font-semibold text-neutral-900">关于</h2>
      <p class="mt-1 text-body-sm text-neutral-500">应用信息、版本与更新。</p>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <!-- 品牌卡片 -->
      <section class="rounded-xl border border-line bg-white px-5 py-5">
        <div class="flex items-center gap-4">
          <img
            :src="appIcon"
            alt="Lightr Vibe"
            class="h-12 w-12 shrink-0 rounded-xl shadow-sm"
            draggable="false"
          />
          <div class="min-w-0 flex-1">
            <h3 class="text-title-sm font-semibold text-neutral-900">Lightr Vibe</h3>
            <p class="mt-0.5 text-caption text-neutral-500">
              面向本地开发的 AI 编码工作台：对话、编辑器、终端与自动化在同一个桌面里。
            </p>
          </div>
          <button
            class="cursor-default select-all rounded-md px-2 py-1 text-caption text-neutral-400 transition-colors hover:bg-neutral-50"
            title="版本号"
            @click="onVersionClick"
          >
            v{{ version }}
          </button>
        </div>
        <p v-if="justUnlocked" class="mt-3 flex items-center gap-1.5 text-caption text-emerald-600">
          <Sparkles class="h-3.5 w-3.5 shrink-0" />
          已解锁隐藏分区「调试」，可在左侧菜单查看运行时信息。
        </p>
      </section>

      <!-- 更新检查：仅 UI，真实更新源尚未接入 -->
      <section class="mt-3 rounded-lg border border-line bg-white px-4 py-3.5">
        <div class="flex items-center gap-3">
          <RefreshCw
            class="h-4 w-4 shrink-0 text-neutral-500"
            :class="updateState === 'checking' ? 'animate-spin' : ''"
          />
          <div class="min-w-0 flex-1">
            <p class="text-body font-medium text-neutral-800">检查更新</p>
            <p class="mt-0.5 text-caption text-neutral-500">{{ updateText }}</p>
          </div>
          <NButton
            size="small"
            secondary
            :loading="updateState === 'checking'"
            :disabled="updateState === 'checking'"
            @click="checkUpdate"
          >
            {{ updateState === 'checking' ? '检查中' : '检查更新' }}
          </NButton>
        </div>
        <p
          v-if="updateState === 'latest'"
          class="mt-2 flex items-center gap-1.5 border-t border-neutral-100 pt-2 text-caption text-emerald-600"
        >
          <CheckCircle2 class="h-3.5 w-3.5 shrink-0" />
          当前版本 {{ version }} 已是最新。
        </p>
        <p
          v-else-if="updateState === 'error'"
          class="mt-2 border-t border-neutral-100 pt-2 text-caption text-red-600"
        >
          暂时无法连接更新服务。
        </p>
      </section>

      <!-- 基本信息 -->
      <section class="mt-3 rounded-lg border border-line bg-white">
        <div class="flex items-center gap-2 border-b border-neutral-100 px-4 py-3">
          <Info class="h-4 w-4 shrink-0 text-neutral-500" />
          <p class="text-body font-medium text-neutral-800">基本信息</p>
        </div>
        <dl class="divide-y divide-neutral-100">
          <div class="flex items-center gap-3 px-4 py-2.5">
            <dt class="w-24 shrink-0 text-caption text-neutral-500">版本</dt>
            <dd class="min-w-0 flex-1 font-mono text-caption text-neutral-800">{{ version }}</dd>
          </div>
          <div class="flex items-center gap-3 px-4 py-2.5">
            <dt class="w-24 shrink-0 text-caption text-neutral-500">应用标识</dt>
            <dd class="min-w-0 flex-1 font-mono text-caption text-neutral-800">
              {{ info?.identifier || infoError || '—' }}
            </dd>
          </div>
          <div class="flex items-center gap-3 px-4 py-2.5">
            <dt class="w-24 shrink-0 text-caption text-neutral-500">运行平台</dt>
            <dd class="min-w-0 flex-1 font-mono text-caption text-neutral-800">
              {{ info ? `${info.platform} / ${info.arch}` : '—' }}
            </dd>
          </div>
          <div class="flex items-center gap-3 px-4 py-2.5">
            <dt class="w-24 shrink-0 text-caption text-neutral-500">数据目录</dt>
            <dd class="min-w-0 flex-1 truncate font-mono text-caption text-neutral-800" :title="info?.dataDir">
              {{ info?.dataDir || '—' }}
            </dd>
            <button
              class="flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-caption text-neutral-500 hover:bg-surface-hover"
              :disabled="!info?.dataDir"
              @click="copyDataDir"
            >
              <Copy class="h-3.5 w-3.5" />
              {{ copyHint || '复制' }}
            </button>
          </div>
        </dl>
      </section>

      <p class="mt-3 flex items-center gap-1.5 text-caption text-neutral-400">
        <Bug class="h-3.5 w-3.5 shrink-0" />
        更新检查目前只演示状态流转，尚未接入下载与安装。
      </p>
    </div>
  </div>
</template>
