<script setup lang="ts">
// 浏览器操作分区：总开关 + Agent 工具组 + 默认授权 + 脚本执行占位。
// 所有开关与选择共用一个完整 `browser.json` 对象：每次修改都提交全量设置，
// 避免只写一个字段时 Rust 侧把其余字段回落默认值。失败时 UI 以 store.settings
// 为准（不做乐观更新），只弹一条中文错误。
import { computed, onMounted, ref } from 'vue'
import { NSelect, NSwitch, useMessage } from 'naive-ui'
import type { SelectOption } from 'naive-ui'
import { Bot, Globe, Route, ShieldAlert, SquareTerminal } from 'lucide-vue-next'
import type { GrantLevel } from '../../../types/browser'
import { DEFAULT_BROWSER_SETTINGS, type BrowserSettings } from '../../../types/settings'
import { useBrowserStore } from '../../../stores/browser'
import { isTauri } from '../../../utils/isTauri'

const store = useBrowserStore()
const message = useMessage()
const saving = ref(false)
/** 浏览器 dev 没有原生表面，开关只影响 mock 标签。 */
const browserMode = computed(() => !isTauri())

/** 初始化完成前禁用全部控件，避免用默认值覆盖磁盘上的真实设置。 */
const controlsDisabled = computed(() => !store.initialized || saving.value)

const defaultGrantOptions: SelectOption[] = [
  { label: '不共享', value: 'none' },
  { label: '可读', value: 'read' },
  { label: '允许操作', value: 'control' },
]

onMounted(() => {
  void store.initialize()
})

async function save(patch: Partial<BrowserSettings>, successText: string): Promise<void> {
  saving.value = true
  try {
    await store.updateSettings(patch)
    message.success(successText)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存设置失败')
  } finally {
    saving.value = false
  }
}

function onToggleEnabled(value: boolean): Promise<void> {
  return save({ enabled: value }, value ? '已开启内置浏览器' : '已关闭内置浏览器')
}

function onToggleTools(value: boolean): Promise<void> {
  return save({ toolsEnabled: value }, value ? '已开启浏览器工具组' : '已关闭浏览器工具组')
}

function onDefaultGrant(value: string): Promise<void> {
  const level = (value || DEFAULT_BROWSER_SETTINGS.defaultAgentGrant) as GrantLevel
  return save({ defaultAgentGrant: level }, '已更新默认授权')
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <header class="shrink-0 border-b border-neutral-200 bg-white px-5 py-4">
      <div class="flex items-center gap-2">
        <h2 class="text-[15px] font-semibold text-neutral-900">浏览器操作</h2>
        <span
          class="rounded-full px-1.5 py-0.5 text-[11px]"
          :class="store.enabled ? 'bg-blue-50 text-blue-600' : 'bg-neutral-100 text-neutral-500'"
        >
          {{ store.enabled ? '已开启' : '已关闭' }}
        </span>
      </div>
      <p class="mt-1 text-[12px] text-neutral-500">
        在工作区右栏内嵌浏览器，用于查看文档、预览本地页面。
      </p>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <!-- 总开关 -->
      <section class="rounded-lg border border-neutral-200 bg-white">
        <div class="flex items-center gap-3 px-4 py-3.5">
          <Globe class="h-4 w-4 shrink-0 text-neutral-500" />
          <div class="min-w-0 flex-1">
            <p class="text-[13px] font-medium text-neutral-800">启用内置浏览器</p>
            <p class="mt-0.5 text-[11px] text-neutral-500">
              开启后右栏出现「浏览器」页签；关闭时隐藏页签与全部页面，已打开的标签会保留。
            </p>
          </div>
          <NSwitch
            :value="store.settings.enabled"
            :loading="saving"
            :disabled="controlsDisabled"
            @update:value="onToggleEnabled"
          />
        </div>
      </section>

      <!-- Agent 工具组 -->
      <section class="mt-3 rounded-lg border border-neutral-200 bg-white">
        <div class="flex items-center gap-3 px-4 py-3.5">
          <Bot class="h-4 w-4 shrink-0 text-neutral-500" />
          <div class="min-w-0 flex-1">
            <p class="text-[13px] font-medium text-neutral-800">工具组</p>
            <p class="mt-0.5 text-[11px] text-neutral-500">
              允许 Agent 通过 MCP 读取共享标签；需同时开启内置浏览器，默认关闭。
            </p>
          </div>
          <NSwitch
            :value="store.settings.toolsEnabled"
            :loading="saving"
            :disabled="controlsDisabled"
            @update:value="onToggleTools"
          />
        </div>
      </section>

      <!-- 默认授权 -->
      <section class="mt-3 rounded-lg border border-neutral-200 bg-white">
        <div class="flex items-center gap-3 px-4 py-3.5">
          <Route class="h-4 w-4 shrink-0 text-neutral-500" />
          <div class="min-w-0 flex-1">
            <p class="text-[13px] font-medium text-neutral-800">默认授权</p>
            <p class="mt-0.5 text-[11px] text-neutral-500">
              作用于你或 Agent 新开标签首次加载的网站；Agent 打开的标签会立即共享，弹窗不自动授权。
            </p>
          </div>
          <div class="w-32 shrink-0">
            <NSelect
              :value="store.settings.defaultAgentGrant"
              :options="defaultGrantOptions"
              :disabled="controlsDisabled"
              size="small"
              @update:value="onDefaultGrant"
            />
          </div>
        </div>
      </section>

      <!-- 脚本执行：下一子任务启用，本版本不产生任何调用 -->
      <section class="mt-3 rounded-lg border border-neutral-200 bg-white">
        <div class="flex items-center gap-3 px-4 py-3.5">
          <SquareTerminal class="h-4 w-4 shrink-0 text-neutral-500" />
          <div class="min-w-0 flex-1">
            <p class="text-[13px] font-medium text-neutral-800">脚本执行</p>
            <p class="mt-0.5 text-[11px] text-neutral-500">
              下一子任务启用；当前版本不执行脚本。
            </p>
          </div>
          <NSwitch :value="store.settings.evalEnabled" disabled />
        </div>
      </section>

      <section class="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
        <div class="flex items-start gap-2.5">
          <ShieldAlert class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div class="min-w-0 text-[11px] leading-relaxed text-amber-800">
            <p class="font-medium">Agent 读取页面需要按站点逐个授权</p>
            <p class="mt-1">
              共享后可读取页面快照、控制台日志与截图；写入/点击能力尚未开放。
            </p>
          </div>
        </div>
      </section>

      <p v-if="browserMode" class="mt-3 text-[11px] text-neutral-400">
        当前是浏览器开发模式：没有原生页面，开关只控制演示用的模拟标签。
      </p>
    </div>
  </div>
</template>
