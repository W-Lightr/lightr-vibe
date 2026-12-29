<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NModal } from 'naive-ui'
import { RefreshCw } from 'lucide-vue-next'
import {
  installAfterPreflight, onUpdateStatus, updateRequest, type UpdateAction, type UpdateStatus,
} from '../services/updateService'
import { isTauri } from '../utils/isTauri'

const props = defineProps<{ startup?: boolean }>()
const desktop = isTauri()
const releases = 'https://github.com/W-Lightr/lightr-vibe/releases/latest'
const status = ref<UpdateStatus>({ phase: 'idle', manual: false, downloaded: 0 })
const phase = computed(() => status.value.phase)
const show = ref(false)
const pending = ref(false)
const failure = ref('')
let disposed = false
let stop: (() => void) | undefined
let revision = 0
const announced = new Set<string>()

function receive(value: UpdateStatus) {
  revision++
  status.value = value
  failure.value = ''
  if (props.startup && value.phase === 'available' && value.version && !announced.has(value.version)) {
    announced.add(value.version)
    show.value = true
  }
  if (value.phase === 'idle' || value.phase === 'latest') show.value = false
}

async function request(action: UpdateAction) {
  if (pending.value) return
  pending.value = true
  failure.value = ''
  const before = revision
  try {
    const result = await (action === 'install' ? installAfterPreflight() : updateRequest(action))
    if (before === revision || (action !== 'status' && action !== 'check')) receive(result)
  } catch (error) {
    failure.value = String(error instanceof Error ? error.message : error)
  } finally {
    pending.value = false
  }
}

onMounted(async () => {
  if (!desktop) return
  try {
    stop = await onUpdateStatus(receive)
    if (disposed) return stop()
    await request(props.startup ? 'check' : 'status')
  } catch {
    failure.value = '无法订阅更新进度，请重新打开窗口'
  }
})
onBeforeUnmount(() => {
  disposed = true
  stop?.()
})

const progress = computed(() => {
  const { downloaded, total } = status.value
  return total ? Math.min(100, Math.floor(100 * downloaded / total)) : undefined
})
const title = computed(() => {
  if (!desktop) return '请在桌面应用中检查更新'
  const version = status.value.version ? ` v${status.value.version}` : ''
  switch (phase.value) {
    case 'checking': return '正在检查更新…'
    case 'latest': return '已是最新版本'
    case 'available': return '发现新版本' + version
    case 'downloading': return progress.value === 100 ? '正在验证签名…' :
      '正在下载 ' + (progress.value == null ? `${(status.value.downloaded / 1048576).toFixed(1)} MB` : `${progress.value}%`)
    case 'ready': return '更新已就绪' + version
    case 'installing': return '正在安装更新…'
    case 'error': return '更新失败'
    default: return '检查更新'
  }
})
const upgradeLabel = computed(() => {
  if (phase.value === 'available') return title.value + '，查看升级详情'
  if (phase.value === 'downloading' || phase.value === 'ready') return title.value
  return ''
})

function upgrade() {
  show.value = true
}
defineExpose({ upgradeLabel, phase, upgrade })
</script>

<template>
  <component
    :is="startup ? NModal : 'section'"
    v-bind="startup ? { show, maskClosable: false, closeOnEsc: false } : {}"
  >
    <div
      class="rounded-xl border border-line bg-surface-raised p-4 text-body text-neutral-800"
      :class="startup ? 'w-[min(440px,90vw)] shadow-xl' : 'mt-3'"
    >
      <div class="flex items-center gap-2" role="status">
        <RefreshCw class="h-4 w-4" :class="[phase === 'downloading' ? 'text-blue-600' : 'text-neutral-500', { 'animate-spin': phase === 'checking' }]" />
        <strong class="font-medium">{{ title }}</strong>
        <NButton
          v-if="['idle', 'latest', 'checking', 'error'].includes(phase)"
          class="ml-auto" secondary size="small" :disabled="!desktop || pending || phase === 'checking'"
          @click="request('check')"
        >{{ phase === 'error' ? '重试' : '检查更新' }}</NButton>
      </div>
      <template v-if="phase === 'available'">
        <p class="mt-3 max-h-48 select-text overflow-auto whitespace-pre-wrap break-words text-body-sm">{{ status.notes }}</p>
        <a v-if="!status.notes || status.manual" class="mt-2 inline-block underline" :href="releases">
          {{ status.manual ? '前往 GitHub 下载并手动安装' : '在 GitHub 查看发布说明' }}
        </a>
      </template>
      <progress v-if="phase === 'downloading'" class="update-progress" :value="progress" max="100" aria-label="下载进度" />
      <p v-if="phase === 'ready'" class="mt-3 text-body-sm">签名验证通过。安装会关闭所有窗口并重启应用，请先保存工作。</p>
      <p v-if="failure || status.error" class="mt-2 break-words text-body-sm text-red-600" role="alert">{{ failure || status.error }}</p>
      <div v-if="phase === 'available' || phase === 'ready' || (startup && phase !== 'installing')" class="mt-4 flex justify-end gap-2">
        <NButton v-if="startup" size="small" @click="show = false">
          {{ phase === 'downloading' ? '后台下载' : '稍后' }}
        </NButton>
        <NButton v-else-if="phase === 'available'" size="small" :disabled="pending" @click="request('check')">重新检查</NButton>
        <NButton v-if="phase === 'available' && !status.manual" size="small" type="primary" :disabled="pending" @click="request('download')">下载更新</NButton>
        <NButton v-if="phase === 'ready'" size="small" type="primary" :disabled="pending" @click="request('install')">安装并重启</NButton>
      </div>
    </div>
  </component>
</template>

<style scoped>
.update-progress {
  display: block;
  appearance: none;
  width: 100%;
  height: 7px;
  margin-top: 12px;
  border: 0;
  border-radius: 99px;
  overflow: hidden;
  background: light-dark(#e1ecfc, #233956);
  accent-color: #2563eb;
}
.update-progress::-webkit-progress-bar { background: transparent; }
.update-progress::-webkit-progress-value {
  background: linear-gradient(90deg, #1d4ed8, #3287f5);
  border-radius: inherit;
  transition: width 180ms ease;
}
.update-progress::-moz-progress-bar { background: #2563eb; border-radius: 99px; }
.update-progress:indeterminate {
  background-image: linear-gradient(90deg, #2563eb, #60a5fa);
  background-size: 35% 100%;
  background-repeat: no-repeat;
  animation: progress-sweep 1.3s ease-in-out infinite alternate;
}
@keyframes progress-sweep { to { background-position: 100% 0; } }
@media (prefers-reduced-motion: reduce) {
  .update-progress:indeterminate { animation: none; }
  .update-progress::-webkit-progress-value { transition: none; }
}
</style>
