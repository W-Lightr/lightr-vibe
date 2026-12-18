<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Bot, Image, Pencil, Plus, Star, Trash2 } from 'lucide-vue-next'
import { NPopconfirm, NSwitch, useMessage } from 'naive-ui'
import { imageStudio } from '../../../services/imageStudio'
import type { Channel, ImageSettings } from '../../../types/imageStudio'
import ImageChannelEditor from './ImageChannelEditor.vue'

const message = useMessage()
const list = ref<Channel[]>([])
const settings = ref<ImageSettings>({ agentToolsEnabled: false })
const loading = ref(true)
const busy = ref(false)
const settingsBusy = ref(false)
const error = ref('')
const editing = ref<Channel | null>()

async function refresh() {
  error.value = ''
  try {
    const [channels, savedSettings] = await Promise.all([
      imageStudio.channels(),
      imageStudio.settings(),
    ])
    list.value = channels
    settings.value = savedSettings
  } catch (e) {
    error.value = String(e)
  } finally {
    loading.value = false
  }
}
let disposed = false
let stopListening: (() => void) | undefined
onMounted(async () => {
  await refresh()
  try {
    const off = await imageStudio.listen(refresh)
    if (disposed) off()
    else stopListening = off
  } catch (e) {
    message.error(String(e))
  }
})
onBeforeUnmount(() => {
  disposed = true
  stopListening?.()
})

async function applyChange(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  try {
    await action()
    await refresh()
  } catch (e) {
    message.error(String(e))
  } finally {
    busy.value = false
  }
}
function setDefault(channel: Channel) {
  return applyChange(() => imageStudio.save({ ...channel, isDefault: true }))
}
function toggle(channel: Channel, enabled: boolean) {
  return applyChange(() => imageStudio.save({ ...channel, enabled, isDefault: enabled && channel.isDefault }))
}
function remove(id: string) {
  return applyChange(() => imageStudio.deleteChannel(id))
}
async function toggleAgentTools(enabled: boolean) {
  if (settingsBusy.value) return
  settingsBusy.value = true
  const next = { ...settings.value, agentToolsEnabled: enabled }
  try {
    await imageStudio.saveSettings(next)
    settings.value = next
    message.success(enabled
      ? 'Agent 生图工具已开启，新会话可调用'
      : 'Agent 生图工具已关闭，已有授权已撤销')
  } catch (e) {
    message.error(String(e))
  } finally {
    settingsBusy.value = false
  }
}
function saved() {
  editing.value = undefined
  message.success('生图渠道已保存')
  void refresh()
}
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto px-7 py-6">
    <div class="mx-auto max-w-[900px]">
      <header class="mb-5 flex items-center justify-between gap-3">
        <div>
          <h2 class="text-display font-semibold text-neutral-900">生图渠道</h2>
          <p class="mt-1 text-body-sm text-neutral-500">工作台与 Agent 共用这些渠道。Agent 使用默认渠道和模型。</p>
        </div>
        <button class="primary" :disabled="busy || loading || !!error" @click="editing = null">
          <Plus class="size-4" />添加渠道
        </button>
      </header>
      <p v-if="imageStudio.isMock" class="mb-4 text-caption text-neutral-500">
        浏览器演示模式 · 仅展示示例图片，真实渠道请在桌面应用中配置。
      </p>
      <section class="mb-5 overflow-hidden rounded-2xl border border-line bg-surface-raised shadow-elev-1">
        <div class="flex items-start gap-4 px-5 py-5">
          <span class="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-panel">
            <Bot class="size-5" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="font-semibold text-neutral-900">Agent 生图工具</h3>
              <span class="rounded-full bg-surface-panel px-2 py-0.5 text-caption text-neutral-600">
                {{ settings.agentToolsEnabled ? '已开启' : '已关闭' }}
              </span>
            </div>
            <p class="mt-1 text-body-sm text-neutral-500">允许 Agent 使用默认渠道生图，并按当前会话权限审批。</p>
            <p class="mt-2 text-caption leading-5 text-neutral-500">
              自动模式可直接生成，确认模式会显示提示词、模型和张数后请求审批，计划模式禁用。
              新会话生效，关闭时会立即撤销已有生图调用授权。生成可能产生渠道费用。
            </p>
          </div>
          <NSwitch
            :value="settings.agentToolsEnabled"
            :loading="settingsBusy"
            :disabled="loading || !!error"
            aria-label="开启 Agent 生图工具"
            @update:value="toggleAgentTools"
          />
        </div>
      </section>
      <p v-if="loading" role="status">正在读取渠道…</p>
      <div v-else-if="error" role="alert">{{ error }} <button class="underline" @click="refresh">重试</button></div>
      <div v-else-if="!list.length" class="flex flex-col items-center rounded-2xl border border-dashed border-line-strong bg-surface-raised px-6 py-16 text-center">
        <Image class="mb-4 size-8 text-neutral-400" />
        <h3 class="font-medium text-neutral-900">添加第一个生图渠道</h3>
        <p class="mt-2 text-body-sm text-neutral-500">支持 OpenAI Images 和兼容接口，可为每个渠道指定模型和可用功能。</p>
        <button class="mt-5 cursor-pointer rounded-lg border border-line px-4 py-2 text-body-sm hover:bg-surface-hover" @click="editing = null">开始配置</button>
      </div>
      <template v-else>
        <p v-if="!list.some(c => c.enabled && c.isDefault)" class="mb-4 text-body-sm text-amber-700">
          暂无默认渠道，请在已启用的渠道上点击星标供 Agent 使用。
        </p>
        <ul class="space-y-3">
          <li v-for="c in list" :key="c.id" class="rounded-xl border border-line bg-surface-raised px-5 py-4 shadow-elev-1">
            <div class="flex items-center gap-3">
              <span class="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-panel"><Image class="size-5" /></span>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <strong class="truncate text-title-sm text-neutral-900">{{ c.name }}</strong>
                  <span v-if="c.isDefault" class="rounded bg-surface-active px-1.5 text-caption">默认</span>
                  <span v-if="!c.enabled" class="text-caption text-neutral-500">已停用</span>
                </div>
                <p class="mt-0.5 truncate text-caption text-neutral-500" :title="c.baseUrl">{{ c.baseUrl }}</p>
              </div>
              <button class="action" :title="c.isDefault ? '当前默认渠道' : '设为默认渠道'" :disabled="busy || c.isDefault || !c.enabled"
                @click="setDefault(c)">
                <Star class="size-4" :class="c.isDefault && 'fill-current text-neutral-900'" />
              </button>
              <button class="action" title="编辑渠道" :disabled="busy" @click="editing = c"><Pencil class="size-4" /></button>
              <NPopconfirm positive-text="删除" negative-text="取消" @positive-click="remove(c.id)">
                <template #trigger><button class="action" title="删除渠道" :disabled="busy"><Trash2 class="size-4" /></button></template>
                删除「{{ c.name }}」及其密钥？已生成的作品将保留。
              </NPopconfirm>
              <NSwitch :value="c.enabled" :disabled="busy" :aria-label="'启用 ' + c.name" size="small"
                @update:value="toggle(c, $event)" />
            </div>
            <div class="mt-4 flex items-center gap-2 border-t border-line-subtle pt-3 text-caption text-neutral-500">
              <span class="min-w-0 truncate font-mono text-neutral-700">{{ c.model }}</span>
              <span v-if="c.models.length > 1" class="shrink-0">共 {{ c.models.length }} 个模型</span>
              <span class="ml-auto shrink-0">{{ c.capabilities.includes('edit') ? '文生图 · 参考图编辑' : '文生图' }}</span>
            </div>
          </li>
        </ul>
        <p v-if="list.filter(c => c.enabled).length > 1" class="mt-4 text-caption text-neutral-500">
          停用或删除默认渠道后，Agent 会使用列表中第一个仍启用的渠道，费用由新渠道收取。
        </p>
      </template>
      <ImageChannelEditor v-if="editing !== undefined" :channel="editing" :needs-default="!list.some(c => c.isDefault)"
        @close="editing = undefined" @saved="saved" />
    </div>
  </div>
</template>

<style scoped>
.primary { display:flex; align-items:center; flex:none; gap:6px; padding:8px 14px; border-radius:9px; background:var(--color-neutral-900); color:var(--color-surface-raised); font-size:14px; cursor:pointer }
.primary:hover { opacity:.86 }
.action { display:grid; place-items:center; width:30px; height:30px; border-radius:7px; color:var(--color-neutral-500) }
.action:enabled:hover { background:var(--color-surface-hover); color:var(--color-neutral-900); cursor:pointer }
button:disabled { cursor:default }
</style>
